import type {
  SkiaApi,
  SkiaCanvas,
  SkiaSurface,
  SkiaImage,
  SkiaPaint,
  SkiaPath,
  SkiaPathBuilder,
  SkiaShader,
} from "./skia-api.ts";
import type {
  CanvasSceneState,
  CanvasPrimitive,
  CanvasFill,
  CanvasPathCommand,
  CanvasShadow,
  ThemeColor,
  WidgetId,
  RgbColor,
} from "./types.ts";
import type { CanvasImage } from "./canvas-values-contract.ts";
import type { ThemePalette } from "../theme-palette.ts";
import { SkiaImages } from "./skia-images.ts";
import type { SkiaText } from "./skia-text.ts";

type ResolveColor = (color: ThemeColor) => Float32Array;
interface Backing {
  surface: SkiaSurface;
  image: SkiaImage;
  scene: CanvasSceneState;
  scale: number;
  palette: ThemePalette;
  foreground: string;
  scheme: string;
  imageRevision: number;
  letterSpacing: number;
}
const DITHER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];
const TURN = Math.PI * 2;
const degrees = (radians: number) => (radians * 180) / Math.PI;

/** Per-Canvas scene realization on a compatible raster or GPU backing. A scene
 * bitmap has its own resolution and putImageData coordinates, independently
 * of the widget's layout, transforms, and the desktop's frame surface. */
export class SkiaCanvasScenes {
  readonly #backings = new Map<WidgetId, Backing>();
  readonly #images: SkiaImages<CanvasImage>;
  readonly #imageJobs = new Map<CanvasImage, Promise<unknown>>();
  readonly #imageErrors = new Map<CanvasImage, unknown>();
  #imageRevision = 0;
  #disposed = false;

  constructor(
    readonly kit: SkiaApi,
    readonly text: SkiaText,
    read: (source: string, signal: AbortSignal) => Promise<Uint8Array>,
    readonly invalidate: () => void,
  ) {
    this.#images = new SkiaImages(kit, read);
  }

  reconcile(scenes: ReadonlyMap<WidgetId, CanvasSceneState>): void {
    for (const [id, backing] of this.#backings)
      if (!scenes.has(id)) {
        this.#backings.delete(id);
        try {
          backing.image.delete();
        } finally {
          backing.surface.dispose();
        }
      }
    const images = new Set<CanvasImage>();
    const visit = (primitives: readonly CanvasPrimitive[]) => {
      for (const primitive of primitives) {
        if (primitive.type === "image") images.add(primitive.image);
        else if (primitive.type === "group") visit(primitive.children);
      }
    };
    for (const scene of scenes.values()) visit(scene.primitives);
    for (const image of this.#imageJobs.keys())
      if (!images.has(image)) {
        this.#imageJobs.delete(image);
        this.#imageErrors.delete(image);
        this.#images.delete(image);
      }
  }

  image(
    id: WidgetId,
    scene: CanvasSceneState,
    frame: SkiaCanvas,
    deviceScale: number,
    palette: ThemePalette,
    foreground: RgbColor,
    scheme: string,
    resolve: ResolveColor,
    letterSpacing = 0,
  ): SkiaImage {
    if (this.#disposed) throw new Error("Skia canvas scenes are disposed");
    const scale = scene.resolution === "device" ? Math.max(1, deviceScale) : 1;
    const width = Math.max(1, Math.round(scene.width * scale));
    const height = Math.max(1, Math.round(scene.height * scale));
    const colorKey = `${foreground.rgb.join(",")}/${foreground.opacity}`;
    const old = this.#backings.get(id);
    if (
      old?.scene === scene &&
      old.scale === scale &&
      old.palette === palette &&
      old.foreground === colorKey &&
      old.scheme === scheme &&
      old.imageRevision === this.#imageRevision &&
      old.letterSpacing === letterSpacing
    )
      return old.image;
    const sameSize = old?.surface.width() === width && old.surface.height() === height;
    const surface = sameSize
      ? old.surface
      : frame.makeSurface({
          width,
          height,
          colorType: this.kit.ColorType.RGBA_8888,
          alphaType: this.kit.AlphaType.Premul,
          colorSpace: this.kit.ColorSpace.SRGB,
        });
    if (!surface) throw new Error(`Could not allocate compatible scene backing ${width}x${height}`);
    let image: SkiaImage;
    try {
      const canvas = surface.getCanvas();
      canvas.clear(this.kit.TRANSPARENT);
      canvas.save();
      try {
        canvas.scale(scale, scale);
        for (const primitive of scene.primitives)
          this.#draw(canvas, primitive, 1, resolve, letterSpacing);
      } finally {
        canvas.restore();
      }
      surface.flush();
      image = surface.makeImageSnapshot();
    } catch (error) {
      if (!sameSize) surface.dispose();
      throw error;
    }
    this.#backings.set(id, {
      surface,
      image,
      scene,
      scale,
      palette,
      foreground: colorKey,
      scheme,
      imageRevision: this.#imageRevision,
      letterSpacing,
    });
    try {
      old?.image.delete();
    } finally {
      if (old && !sameSize) old.surface.dispose();
    }
    return image;
  }

  #image(value: CanvasImage): SkiaImage | null {
    if (this.#imageErrors.has(value)) throw this.#imageErrors.get(value);
    if (!this.#imageJobs.has(value)) {
      const job = this.#images.set(value, value.encoded ? { encoded: value.encoded } : value.src);
      this.#imageJobs.set(value, job);
      void job.then((result) => {
        if (this.#disposed || this.#imageJobs.get(value) !== job || result.state === "cancelled")
          return;
        if (result.state === "error") this.#imageErrors.set(value, result.error);
        this.#imageRevision++;
        this.invalidate();
      });
    }
    return this.#images.get(value);
  }

  #shader(fill: CanvasFill, resolve: ResolveColor): SkiaShader | null {
    if (!("type" in fill)) return null;
    const stops = [...fill.stops].sort((a, b) => a.offset - b.offset);
    if (stops.some(({ offset }) => !Number.isFinite(offset) || offset < 0 || offset > 1))
      throw new RangeError("Canvas gradient stop must be between 0 and 1");
    const colors = stops.map((stop) => resolve(stop.color));
    const positions = stops.map((stop) => stop.offset);
    if (colors.length === 0) {
      colors.push(this.kit.TRANSPARENT, this.kit.TRANSPARENT);
      positions.push(0, 1);
    }
    if (colors.length === 1) {
      colors.push(colors[0]);
      positions.push(1);
    }
    if (fill.type === "linear-gradient")
      return this.kit.Shader.MakeLinearGradient(
        [...fill.from],
        [...fill.to],
        colors,
        positions,
        this.kit.TileMode.Clamp,
      );
    if (fill.type === "radial-gradient")
      return this.kit.Shader.MakeRadialGradient(
        [...fill.center],
        Math.max(...fill.radius),
        colors,
        positions,
        this.kit.TileMode.Clamp,
      );
    const [x, y] = fill.center,
      cosine = Math.cos(fill.angle),
      sine = Math.sin(fill.angle);
    return this.kit.Shader.MakeSweepGradient(x, y, colors, positions, this.kit.TileMode.Clamp, [
      cosine,
      -sine,
      x - cosine * x + sine * y,
      sine,
      cosine,
      y - sine * x - cosine * y,
      0,
      0,
      1,
    ]);
  }

  #paint(
    fill: CanvasFill,
    alpha: number,
    resolve: ResolveColor,
    draw: (paint: SkiaPaint) => void,
    options: {
      stroke?: number;
      shadow?: CanvasShadow;
      cap?: "butt" | "round" | "square";
      join?: "miter" | "round" | "bevel";
      dither?: { density: number; surface: ThemeColor };
    } = {},
  ): void {
    const kit = this.kit,
      paint = new kit.Paint();
    let shader: SkiaShader | null = null;
    let tile: SkiaImage | null = null;
    let shadow: ReturnType<SkiaApi["ImageFilter"]["MakeDropShadow"]> | null = null;
    try {
      paint.setAntiAlias(true);
      paint.setStrokeMiter(10); // Canvas2D default; SkPaint defaults to 4.
      paint.setStyle(options.stroke === undefined ? kit.PaintStyle.Fill : kit.PaintStyle.Stroke);
      if (options.stroke !== undefined) paint.setStrokeWidth(options.stroke);
      paint.setStrokeCap(
        options.cap === "round"
          ? kit.StrokeCap.Round
          : options.cap === "square"
            ? kit.StrokeCap.Square
            : kit.StrokeCap.Butt,
      );
      paint.setStrokeJoin(
        options.join === "round"
          ? kit.StrokeJoin.Round
          : options.join === "bevel"
            ? kit.StrokeJoin.Bevel
            : kit.StrokeJoin.Miter,
      );
      if (options.dither && !("type" in fill)) {
        const colors = [resolve(options.dither.surface), resolve(fill)];
        const bytes = new Uint8Array(64);
        for (let y = 0; y < 4; y++)
          for (let x = 0; x < 4; x++) {
            const color =
              colors[DITHER[y][x] / 16 < Math.max(0, Math.min(1, options.dither.density)) ? 1 : 0];
            for (let component = 0; component < 4; component++)
              bytes[(y * 4 + x) * 4 + component] = Math.round(color[component] * 255);
          }
        tile = kit.MakeImage(
          {
            width: 4,
            height: 4,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          },
          bytes,
          16,
        );
        if (!tile) throw new Error("Could not allocate scene dither tile");
        shader = tile.makeShaderOptions(
          kit.TileMode.Repeat,
          kit.TileMode.Repeat,
          kit.FilterMode.Nearest,
          kit.MipmapMode.None,
        );
      } else shader = this.#shader(fill, resolve);
      if (shader) {
        paint.setShader(shader);
        paint.setAlphaf(alpha);
      } else {
        if ("type" in fill) throw new Error("Could not create Canvas gradient shader");
        const color = resolve(fill);
        paint.setColor(kit.Color4f(color[0], color[1], color[2], color[3] * alpha));
      }
      if (options.shadow) {
        const value = options.shadow;
        shadow = kit.ImageFilter.MakeDropShadow(
          value.offset?.[0] ?? 0,
          value.offset?.[1] ?? 0,
          value.blur / 2,
          value.blur / 2,
          resolve(value.color),
          null,
        );
        paint.setImageFilter(shadow);
      }
      draw(paint);
    } finally {
      paint.delete();
      shadow?.delete();
      shader?.delete();
      tile?.delete();
    }
  }

  #arc(
    builder: SkiaPathBuilder,
    center: readonly [number, number],
    radius: number,
    start: number,
    end: number,
    anticlockwise: boolean,
    move: boolean,
  ): void {
    let sweep = end - start;
    if (!anticlockwise) sweep = sweep >= TURN ? TURN : ((sweep % TURN) + TURN) % TURN;
    else sweep = sweep <= -TURN ? -TURN : -(((-sweep % TURN) + TURN) % TURN);
    const [x, y] = center;
    if (radius < 0) throw new RangeError("Canvas arc radius must be non-negative");
    if (radius === 0) {
      if (move) builder.moveTo(x, y);
      else builder.lineTo(x, y);
      return;
    }
    const oval = this.kit.LTRBRect(x - radius, y - radius, x + radius, y + radius);
    // SkPath arcTo treats full turns modulo 360. Two half-arcs retain the
    // Canvas arc full-circle semantics without flattening the curve.
    if (Math.abs(sweep) === TURN) {
      builder.arcToOval(oval, degrees(start), degrees(sweep / 2), move);
      builder.arcToOval(oval, degrees(start + sweep / 2), degrees(sweep / 2), false);
    } else builder.arcToOval(oval, degrees(start), degrees(sweep), move);
  }

  #path(commands: readonly CanvasPathCommand[]): SkiaPath {
    const builder = new this.kit.PathBuilder();
    let detached = false,
      empty = true;
    try {
      for (const command of commands) {
        switch (command.type) {
          case "move":
            builder.moveTo(...command.to);
            empty = false;
            break;
          case "line":
            if (empty) builder.moveTo(...command.to);
            else builder.lineTo(...command.to);
            empty = false;
            break;
          case "quadratic":
            if (empty) builder.moveTo(...command.control);
            builder.quadTo(...command.control, ...command.to);
            empty = false;
            break;
          case "cubic":
            if (empty) builder.moveTo(...command.control1);
            builder.cubicTo(...command.control1, ...command.control2, ...command.to);
            empty = false;
            break;
          case "arc":
            this.#arc(
              builder,
              command.center,
              command.radius,
              command.startAngle,
              command.endAngle,
              command.anticlockwise ?? false,
              empty,
            );
            empty = false;
            break;
          case "close":
            builder.close();
            break;
        }
      }
      const path = builder.detachAndDelete();
      detached = true;
      return path;
    } finally {
      if (!detached) builder.delete();
    }
  }

  #draw(
    canvas: SkiaCanvas,
    primitive: CanvasPrimitive,
    alpha: number,
    resolve: ResolveColor,
    letterSpacing: number,
  ): void {
    const kit = this.kit;
    canvas.save();
    try {
      if (primitive.type === "group") {
        if (primitive.transform?.translate) canvas.translate(...primitive.transform.translate);
        if (primitive.transform?.scale) canvas.scale(...primitive.transform.scale);
        if (primitive.transform?.rotate !== undefined)
          canvas.rotate(degrees(primitive.transform.rotate), 0, 0);
        if (primitive.clip)
          canvas.clipRect(
            kit.XYWHRect(...primitive.clip.origin, ...primitive.clip.size),
            kit.ClipOp.Intersect,
            false,
          );
        for (const child of primitive.children)
          this.#draw(canvas, child, alpha * (primitive.opacity ?? 1), resolve, letterSpacing);
        return;
      }
      if (primitive.type === "pixels") {
        const { pixels } = primitive;
        if (
          !canvas.writePixels(
            new Uint8Array(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength),
            pixels.width,
            pixels.height,
            ...primitive.origin,
          )
        )
          throw new Error("Could not write scene pixels");
        return;
      }
      if (primitive.type === "image") {
        const image = this.#image(primitive.image);
        if (!image) return; // The selected host's real asset read invalidates when complete.
        const source =
          primitive.source && primitive.size
            ? kit.XYWHRect(...primitive.source)
            : kit.XYWHRect(0, 0, image.width(), image.height());
        const dest = kit.XYWHRect(
          ...primitive.origin,
          ...(primitive.size ?? ([image.width(), image.height()] as const)),
        );
        const paint = new kit.Paint();
        try {
          paint.setAlphaf(primitive.opacity ?? alpha);
          canvas.drawImageRectOptions(
            image,
            source,
            dest,
            primitive.pixelated ? kit.FilterMode.Nearest : kit.FilterMode.Linear,
            kit.MipmapMode.None,
            paint,
          );
        } finally {
          paint.delete();
        }
        return;
      }
      if (primitive.type === "text") {
        const style = {
          family: primitive.family ?? "ui",
          size: primitive.size,
          weight: primitive.weight ?? "normal",
          nowrap: true,
          letterSpacing: letterSpacing / primitive.size,
        } as const;
        const metrics = this.text.measureCanvas(primitive.text, style);
        const left =
          primitive.at[0] -
          (primitive.align === "center"
            ? metrics.width / 2
            : primitive.align === "right"
              ? metrics.width
              : 0);
        const top =
          primitive.at[1] -
          (primitive.baseline === "top"
            ? 0
            : primitive.baseline === "middle"
              ? metrics.height / 2
              : primitive.baseline === "bottom"
                ? metrics.height
                : metrics.baseline);
        this.#paint(
          primitive.color,
          alpha,
          resolve,
          (paint) => {
            if (!primitive.shadow) {
              this.text.drawCanvas(canvas, primitive.text, style, left, top, metrics.width, paint);
              return;
            }
            const textPaint = new kit.Paint();
            try {
              textPaint.setColor(paint.getColor());
              paint.setColor(kit.WHITE);
              canvas.saveLayer(paint);
              try {
                this.text.drawCanvas(
                  canvas,
                  primitive.text,
                  style,
                  left,
                  top,
                  metrics.width,
                  textPaint,
                );
              } finally {
                canvas.restore();
              }
            } finally {
              textPaint.delete();
            }
          },
          { shadow: primitive.shadow },
        );
        return;
      }
      if (primitive.type === "line") {
        this.#paint(
          primitive.color,
          alpha,
          resolve,
          (paint) => canvas.drawLine(...primitive.from, ...primitive.to, paint),
          { stroke: primitive.width ?? 1, cap: primitive.cap, shadow: primitive.shadow },
        );
        return;
      }
      if (primitive.type === "rectangle") {
        this.#paint(
          primitive.fill,
          alpha,
          resolve,
          (paint) => canvas.drawRect(kit.XYWHRect(...primitive.origin, ...primitive.size), paint),
          { dither: primitive.dither, shadow: primitive.shadow },
        );
        if (primitive.stroke) {
          const width = primitive.strokeWidth ?? 1;
          this.#paint(
            primitive.stroke,
            alpha,
            resolve,
            (paint) =>
              canvas.drawRect(
                kit.XYWHRect(
                  primitive.origin[0] + width / 2,
                  primitive.origin[1] + width / 2,
                  ...primitive.size,
                ),
                paint,
              ),
            { stroke: width, shadow: primitive.shadow },
          );
        }
        return;
      }
      if (primitive.type === "circle" || primitive.type === "ellipse") {
        const draw = (paint: SkiaPaint) => {
          if (primitive.type === "circle")
            canvas.drawCircle(...primitive.center, primitive.radius, paint);
          else
            canvas.drawOval(
              kit.XYWHRect(
                -primitive.radius[0],
                -primitive.radius[1],
                primitive.radius[0] * 2,
                primitive.radius[1] * 2,
              ),
              paint,
            );
        };
        if (primitive.type === "ellipse") {
          canvas.translate(...primitive.center);
          canvas.rotate(degrees(primitive.rotation ?? 0), 0, 0);
        }
        if (primitive.fill)
          this.#paint(primitive.fill, alpha, resolve, draw, { shadow: primitive.shadow });
        if (primitive.stroke)
          this.#paint(primitive.stroke, alpha, resolve, draw, {
            stroke: primitive.strokeWidth ?? 1,
            shadow: primitive.shadow,
          });
        return;
      }
      let path: SkiaPath;
      if (primitive.type === "path") path = this.#path(primitive.commands);
      else if (primitive.type === "sector") {
        path = this.#path([
          {
            type: "arc",
            center: primitive.center,
            radius: primitive.outerRadius,
            startAngle: primitive.startAngle - Math.PI / 2,
            endAngle: primitive.endAngle - Math.PI / 2,
          },
          {
            type: "arc",
            center: primitive.center,
            radius: primitive.innerRadius,
            startAngle: primitive.endAngle - Math.PI / 2,
            endAngle: primitive.startAngle - Math.PI / 2,
            anticlockwise: true,
          },
          { type: "close" },
        ]);
      } else {
        const exhaustive: never = primitive;
        throw new Error(`Unknown scene primitive ${String(exhaustive)}`);
      }
      try {
        path.setFillType(
          primitive.type === "path" && primitive.fillRule === "evenodd"
            ? kit.FillType.EvenOdd
            : kit.FillType.Winding,
        );
        if (primitive.fill)
          this.#paint(
            primitive.fill,
            primitive.type === "sector" ? (primitive.fillOpacity ?? 1) : alpha,
            resolve,
            (paint) => canvas.drawPath(path, paint),
            primitive.type === "sector"
              ? { dither: primitive.dither }
              : { shadow: primitive.shadow },
          );
        if (primitive.stroke)
          this.#paint(
            primitive.stroke,
            primitive.type === "sector" ? 1 : alpha,
            resolve,
            (paint) => canvas.drawPath(path, paint),
            {
              stroke: primitive.strokeWidth ?? 1,
              ...(primitive.type === "path"
                ? { cap: primitive.cap, join: primitive.join, shadow: primitive.shadow }
                : {}),
            },
          );
      } finally {
        path.delete();
      }
    } finally {
      canvas.restore();
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#imageJobs.clear();
    this.#imageErrors.clear();
    this.#images.dispose();
    for (const backing of this.#backings.values()) {
      try {
        backing.image.delete();
      } finally {
        backing.surface.dispose();
      }
    }
    this.#backings.clear();
  }
}
