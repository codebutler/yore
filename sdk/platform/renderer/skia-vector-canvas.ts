// VectorCanvas realized in Skia: the scene's shapes drawn straight onto a
// Skia canvas — the same scene the DOM renderer realizes as SVG through
// vector-canvas-svg.ts, with SVG's semantics (objectBoundingBox gradients,
// stroke alignment, filter order, "xMidYMid meet" viewBoxes and images).
//
// Nothing here throws while painting: a scene that cannot be drawn (a
// degenerate path, an undecodable image) draws nothing for that shape.

import type {
  SkiaApi as CanvasKit,
  SkiaCanvas as Canvas,
  SkiaImage as Image,
  SkiaPaint as Paint,
  SkiaPath as Path,
} from "./skia-api.ts";
import type { SkiaText } from "./skia-text.ts";
import type { StyledParagraph } from "./skia-paragraph.ts";
import type { ThemeColor, TypographyState } from "./types.ts";
import type {
  VectorCanvasBounds,
  VectorCanvasEffect,
  VectorCanvasNode,
  VectorCanvasPaint,
  VectorCanvasScene,
  VectorCanvasStroke,
  VectorCanvasText,
} from "./vector-canvas-contract.ts";
import { colorThemeValue } from "./color-value.ts";
import {
  isSafeVectorCanvasImageSource,
  vectorGeometryBounds,
  vectorLinearGradientVector,
  vectorPathData,
  vectorTextLines,
} from "./vector-canvas-svg.ts";
import {
  VECTOR_CANVAS_CHECKER,
  vectorShapeBounds,
  vectorViewTransform,
} from "./vector-canvas-geometry.ts";
import { vectorFontRole } from "./vector-canvas-fonts.ts";
import { Color } from "../../std/color.ts";

const CHECKER_SQUARE = VECTOR_CANVAS_CHECKER.square;
const IMAGE_CACHE_LIMIT = 64;

type Shape = Extract<VectorCanvasNode, { kind: "rectangle" | "ellipse" | "path" }>;

/** A scene's text as Skia draws it: per line, where its baseline is. */
interface TextLayout {
  readonly style: TypographyState;
  readonly lines: readonly {
    readonly text: string;
    readonly styled: StyledParagraph | null;
    readonly left: number;
    readonly top: number;
    readonly width: number;
  }[];
  readonly bounds: VectorCanvasBounds;
}

/** Owns decoded images; everything else is made and freed per draw. */
export class SkiaVectorCanvasPainter {
  readonly #images = new Map<string, Image | null>();
  #disposed = false;

  /** The current draw's report of a text it could not lay out. */
  #textFailed: (error: unknown) => void = () => {};

  constructor(
    readonly kit: CanvasKit,
    readonly text: SkiaText,
    /** A retained paint as the colour it paints now (accent, mode). */
    readonly color: (value: ThemeColor) => Float32Array,
  ) {}

  /**
   * Draw a scene with its origin at (left, top): the checkerboard (unless
   * `plain`), the artwork, then the overlay, clipped to the scene's size and
   * to `clip` (the widget's box).
   */
  paint(
    canvas: Canvas,
    scene: VectorCanvasScene,
    left: number,
    top: number,
    clip: {
      readonly left: number;
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
    },
    /** A text shape the shaper refused; it is left out, the rest drawn. */
    textFailed: (error: unknown) => void,
  ): void {
    this.#live();
    this.#textFailed = textFailed;
    const width = Math.max(1, scene.width);
    const height = Math.max(1, scene.height);
    canvas.save();
    try {
      canvas.clipRect(
        this.kit.LTRBRect(clip.left, clip.top, clip.right, clip.bottom),
        this.kit.ClipOp.Intersect,
        false,
      );
      canvas.translate(left, top);
      canvas.clipRect(this.kit.XYWHRect(0, 0, width, height), this.kit.ClipOp.Intersect, false);
      if ((scene.appearance ?? "checker") === "checker") this.#checker(canvas, width, height);
      this.#layer(canvas, scene, scene.content);
      this.#layer(canvas, scene, scene.overlay);
    } finally {
      canvas.restore();
    }
  }

  /** The artwork alone (never the overlay or checkerboard) as PNG bytes,
   *  at `scale` pixels per scene pixel, optionally one region of it. */
  rasterize(
    scene: VectorCanvasScene,
    scale: number,
    region: VectorCanvasBounds | undefined,
    textFailed: (error: unknown) => void,
  ): Uint8Array {
    this.#live();
    this.#textFailed = textFailed;
    const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
    const crop = region ?? { x: 0, y: 0, width: scene.width, height: scene.height };
    const surface = this.kit.MakeSurface(
      Math.max(1, Math.round(crop.width * factor)),
      Math.max(1, Math.round(crop.height * factor)),
    );
    if (!surface) throw new Error("VectorCanvas PNG export could not make a raster surface");
    try {
      const canvas = surface.getCanvas();
      canvas.clear(this.kit.TRANSPARENT);
      canvas.scale(
        surface.width() / Math.max(1e-9, crop.width),
        surface.height() / Math.max(1e-9, crop.height),
      );
      canvas.translate(-crop.x, -crop.y);
      canvas.clipRect(
        this.kit.XYWHRect(0, 0, scene.width, scene.height),
        this.kit.ClipOp.Intersect,
        true,
      );
      this.#layer(canvas, scene, scene.content);
      surface.flush();
      const image = surface.makeImageSnapshot();
      try {
        const bytes = image.encodeToBytes(this.kit.ImageFormat.PNG);
        if (!bytes) throw new Error("VectorCanvas PNG export could not encode the image");
        return bytes;
      } finally {
        image.delete();
      }
    } finally {
      surface.dispose();
    }
  }

  /** Where the artwork shape with this key is drawn, in scene units, as
   *  SVG's getBBox reports it: its own geometry before its transform (a
   *  group: its children's union through their transforms). */
  measure(scene: VectorCanvasScene, key: string): VectorCanvasBounds | null {
    this.#live();
    const find = (nodes: readonly VectorCanvasNode[]): VectorCanvasNode | null => {
      for (const node of nodes) {
        if (node.key === key) return node;
        if (node.kind === "group") {
          const found = find(node.children);
          if (found) return found;
        }
      }
      return null;
    };
    const node = find(scene.content);
    if (!node) return null;
    try {
      return this.#bounds(node);
    } catch {
      // A text the shaper refuses is left out of the drawing (and reported
      // when painted): it is not shown, so it has no box.
      return null;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const image of this.#images.values()) image?.delete();
    this.#images.clear();
  }

  #live(): void {
    if (this.#disposed) throw new Error("Vector canvas painter is disposed");
  }

  #checker(canvas: Canvas, width: number, height: number): void {
    const paint = new this.kit.Paint();
    try {
      paint.setColor(this.kit.Color(...VECTOR_CANVAS_CHECKER.light, 1));
      canvas.drawRect(this.kit.XYWHRect(0, 0, width, height), paint);
      paint.setColor(this.kit.Color(...VECTOR_CANVAS_CHECKER.dark, 1));
      for (let y = 0; y * CHECKER_SQUARE < height; y++)
        for (let x = (y + 1) % 2; x * CHECKER_SQUARE < width; x += 2)
          canvas.drawRect(
            this.kit.XYWHRect(
              x * CHECKER_SQUARE,
              y * CHECKER_SQUARE,
              CHECKER_SQUARE,
              CHECKER_SQUARE,
            ),
            paint,
          );
    } finally {
      paint.delete();
    }
  }

  /** One layer in scene units: the viewBox fitted into the scene's size. */
  #layer(canvas: Canvas, scene: VectorCanvasScene, nodes: readonly VectorCanvasNode[]): void {
    const view = vectorViewTransform(scene);
    canvas.save();
    try {
      canvas.translate(view.dx, view.dy);
      canvas.scale(view.scale, view.scale);
      for (const node of nodes) this.#node(canvas, node);
    } finally {
      canvas.restore();
    }
  }

  /** A node, under its transform, opacity and effects. */
  #node(canvas: Canvas, node: VectorCanvasNode): void {
    const effects = node.effects ?? [];
    canvas.save();
    let saves = 1;
    const layers: Owned[] = [];
    try {
      if (node.transform?.type === "rotate")
        canvas.rotate(node.transform.degrees, node.transform.cx, node.transform.cy);
      else if (node.transform?.type === "scale") {
        canvas.translate(node.transform.x, node.transform.y);
        canvas.scale(node.transform.sx, node.transform.sy);
      }
      // SVG applies a filter to the element, then its opacity to the result:
      // opacity is the outermost layer, and the first effect the innermost.
      if (node.opacity !== undefined && node.opacity < 1) {
        const paint = new this.kit.Paint();
        layers.push(paint);
        paint.setAlphaf(Math.max(0, node.opacity));
        canvas.saveLayer(paint);
        saves++;
      }
      this.#drawWithEffects(canvas, effects, effects.length - 1, () => {
        this.#draw(canvas, node);
      });
    } finally {
      while (saves--) canvas.restore();
      release(layers);
    }
  }

  /** Apply `effects[0..index]` in order (0 innermost, `index` outermost). */
  #drawWithEffects(
    canvas: Canvas,
    effects: readonly VectorCanvasEffect[],
    index: number,
    drawInner: () => void,
  ): void {
    if (index < 0) {
      drawInner();
      return;
    }
    const effect = effects[index];
    if (!effect) {
      drawInner();
      return;
    }
    const inner = () => {
      this.#drawWithEffects(canvas, effects, index - 1, drawInner);
    };
    if (effect.type === "shadow" && effect.inner) {
      this.#drawInnerShadow(canvas, effect, inner);
      return;
    }
    if (effect.type === "bevel") {
      this.#drawBevel(canvas, effect, inner);
      return;
    }
    const owned: Owned[] = [];
    const paint = new this.kit.Paint();
    owned.push(paint);
    try {
      this.#effect(paint, effect, owned);
      canvas.saveLayer(paint);
      try {
        inner();
      } finally {
        canvas.restore();
      }
    } finally {
      release(owned);
    }
  }

  /** Paint one inner-rim mask (`out(inner, blur(offset(inner, dx, dy)))`)
   *  tinted with `tint` and composited `SrcATop` onto the current layer. */
  #drawInnerRim(
    canvas: Canvas,
    dx: number,
    dy: number,
    blur: number,
    tint: Float32Array,
    drawInner: () => void,
  ): void {
    const owned: Owned[] = [];
    try {
      const atop = new this.kit.Paint();
      atop.setBlendMode(this.kit.BlendMode.SrcATop);
      owned.push(atop);
      canvas.saveLayer(atop);
      try {
        const tintFilter = this.kit.ColorFilter.MakeBlend(tint, this.kit.BlendMode.SrcIn);
        const tintPaint = new this.kit.Paint();
        tintPaint.setColorFilter(tintFilter);
        owned.push(tintFilter, tintPaint);
        canvas.saveLayer(tintPaint);
        try {
          drawInner();
        } finally {
          canvas.restore();
        }

        const sigma = Math.max(0, blur);
        const cutoutFilter = this.kit.ImageFilter.MakeDropShadowOnly(
          dx,
          dy,
          sigma,
          sigma,
          this.kit.BLACK,
          null,
        );
        const cutoutPaint = new this.kit.Paint();
        cutoutPaint.setBlendMode(this.kit.BlendMode.DstOut);
        cutoutPaint.setImageFilter(cutoutFilter);
        owned.push(cutoutFilter, cutoutPaint);
        canvas.saveLayer(cutoutPaint);
        try {
          drawInner();
        } finally {
          canvas.restore();
        }
      } finally {
        canvas.restore();
      }
    } finally {
      release(owned);
    }
  }

  #drawInnerShadow(
    canvas: Canvas,
    effect: Extract<VectorCanvasEffect, { type: "shadow" }>,
    drawInner: () => void,
  ): void {
    canvas.saveLayer();
    try {
      drawInner();
      this.#drawInnerRim(
        canvas,
        effect.dx,
        effect.dy,
        effect.blur,
        this.#color(effect.color),
        drawInner,
      );
    } finally {
      canvas.restore();
    }
  }

  #drawBevel(
    canvas: Canvas,
    effect: Extract<VectorCanvasEffect, { type: "bevel" }>,
    drawInner: () => void,
  ): void {
    const depth = Math.max(0, effect.depth);
    const soft = Math.max(0, effect.soft);
    const rad = ((effect.angle ?? 135) * Math.PI) / 180;
    const dx = -Math.cos(rad) * depth;
    const dy = Math.sin(rad) * depth;
    const mode = effect.mode ?? "inner";
    const hiColor = this.kit.Color(255, 255, 255, 0.7);
    const shColor = this.kit.Color(0, 0, 0, 0.55);

    if (mode === "outer") {
      const owned: Owned[] = [];
      canvas.saveLayer();
      try {
        for (const [ox, oy, tint] of [
          [dx, dy, shColor],
          [-dx, -dy, hiColor],
        ] as const) {
          const filter = this.kit.ImageFilter.MakeDropShadowOnly(ox, oy, soft, soft, tint, null);
          const paint = new this.kit.Paint();
          paint.setImageFilter(filter);
          owned.push(filter, paint);
          canvas.saveLayer(paint);
          try {
            drawInner();
          } finally {
            canvas.restore();
          }
        }
        drawInner();
      } finally {
        canvas.restore();
        release(owned);
      }
      return;
    }

    const inset = mode === "inset";
    const hiDx = inset ? -dx : dx;
    const hiDy = inset ? -dy : dy;
    canvas.saveLayer();
    try {
      drawInner();
      this.#drawInnerRim(canvas, hiDx, hiDy, soft, hiColor, drawInner);
      this.#drawInnerRim(canvas, -hiDx, -hiDy, soft, shColor, drawInner);
    } finally {
      canvas.restore();
    }
  }

  #effect(paint: Paint, effect: VectorCanvasEffect, owned: Owned[]): void {
    if (effect.type === "blur") {
      // feGaussianBlur: transparent beyond the edge (decal).
      const sigma = Math.max(0, effect.amount);
      const filter = this.kit.ImageFilter.MakeBlur(sigma, sigma, this.kit.TileMode.Decal, null);
      owned.push(filter);
      paint.setImageFilter(filter);
      return;
    }
    if (effect.type === "shadow" || effect.type === "glow") {
      const filter = this.kit.ImageFilter.MakeDropShadow(
        effect.type === "glow" ? 0 : effect.dx,
        effect.type === "glow" ? 0 : effect.dy,
        Math.max(0, effect.blur),
        Math.max(0, effect.blur),
        this.#color(effect.color),
        null,
      );
      owned.push(filter);
      paint.setImageFilter(filter);
      return;
    }
    if (effect.type !== "adjust") return;
    // feColorMatrix saturate, then linear brightness + contrast on R, G and B.
    const s = effect.saturation;
    const c = effect.contrast ?? 1;
    const slope = effect.brightness * c;
    const intercept = 0.5 * (1 - c);
    const row = (r: number, g: number, bl: number) => [
      r * slope,
      g * slope,
      bl * slope,
      0,
      intercept,
    ];
    const filter = this.kit.ColorFilter.MakeMatrix([
      ...row(0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s),
      ...row(0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s),
      ...row(0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s),
      0,
      0,
      0,
      1,
      0,
    ]);
    paint.setColorFilter(filter);
    owned.push(filter);
  }

  #draw(canvas: Canvas, node: VectorCanvasNode): void {
    if (node.kind === "group") {
      for (const child of node.children) this.#node(canvas, child);
      return;
    }
    if (node.kind === "image") {
      this.#image(canvas, node);
      return;
    }
    if (node.kind === "text") {
      this.#text(canvas, node);
      return;
    }
    if (node.kind === "line") {
      const path =
        node.stroke &&
        this.#svgPath(
          `M ${String(node.x1)} ${String(node.y1)} L ${String(node.x2)} ${String(node.y2)}`,
        );
      if (!path) return;
      try {
        this.#stroke(canvas, path, node.stroke, node.stroke.width);
      } finally {
        path.delete();
      }
      return;
    }
    const path = this.#geometry(node);
    if (!path) return;
    try {
      // A shape with no paint is filled black, as SVG fills it.
      this.#fill(
        canvas,
        path,
        node.paint ?? { type: "solid", color: BLACK },
        vectorGeometryBounds(node),
      );
      const stroke = node.stroke;
      if (!stroke) return;
      if (!stroke.alignment || stroke.alignment === "center") {
        this.#stroke(canvas, path, stroke, stroke.width);
        return;
      }
      // Twice the width, clipped to the shape (inside) or out of it (outside).
      canvas.save();
      try {
        canvas.clipPath(
          path,
          stroke.alignment === "inside" ? this.kit.ClipOp.Intersect : this.kit.ClipOp.Difference,
          true,
        );
        this.#stroke(canvas, path, stroke, stroke.width * 2);
      } finally {
        canvas.restore();
      }
    } finally {
      path.delete();
    }
  }

  /** A path from SVG path data; null when the data has no drawable shape
   *  (a non-finite coordinate). */
  #svgPath(data: string): Path | null {
    return this.kit.Path.MakeFromSVGString(data || "M 0 0");
  }

  /** A rectangle, ellipse or path's outline, as SVG would fill it. */
  #geometry(node: Shape): Path | null {
    if (node.kind === "path") {
      const path = this.#svgPath(vectorPathData(node));
      path?.setFillType(node.evenOdd ? this.kit.FillType.EvenOdd : this.kit.FillType.Winding);
      return path;
    }
    if (node.kind === "ellipse") {
      const { cx, cy, radiusX: rx, radiusY: ry } = node;
      if (!(rx > 0 && ry > 0)) return this.#svgPath("");
      return this.#svgPath(
        `M ${String(cx - rx)} ${String(cy)} A ${String(rx)} ${String(ry)} 0 1 0 ${String(cx + rx)} ${String(cy)} A ${String(rx)} ${String(ry)} 0 1 0 ${String(cx - rx)} ${String(cy)} Z`,
      );
    }
    const { x, y, width: w, height: h } = node;
    if (!(w > 0 && h > 0)) return this.#svgPath("");
    const r = Math.max(0, Math.min(node.radius ?? 0, w / 2, h / 2));
    if (!r)
      return this.#svgPath(
        `M ${String(x)} ${String(y)} H ${String(x + w)} V ${String(y + h)} H ${String(x)} Z`,
      );
    return this.#svgPath(
      `M ${String(x + r)} ${String(y)} H ${String(x + w - r)} A ${String(r)} ${String(r)} 0 0 1 ${String(x + w)} ${String(y + r)} V ${String(y + h - r)} ` +
        `A ${String(r)} ${String(r)} 0 0 1 ${String(x + w - r)} ${String(y + h)} H ${String(x + r)} A ${String(r)} ${String(r)} 0 0 1 ${String(x)} ${String(y + h - r)} ` +
        `V ${String(y + r)} A ${String(r)} ${String(r)} 0 0 1 ${String(x + r)} ${String(y)} Z`,
    );
  }

  /** An antialiased paint and what it holds; delete them together once the
   *  draw is done. */
  #paint(): { readonly paint: Paint; readonly owned: Owned[] } {
    const paint = new this.kit.Paint();
    paint.setAntiAlias(true);
    return { paint, owned: [paint] };
  }

  #fill(canvas: Canvas, path: Path, fill: VectorCanvasPaint, bounds: VectorCanvasBounds): void {
    if (fill.type === "none") return;
    const { paint, owned } = this.#paint();
    try {
      if (!this.#applyPaint(paint, fill, bounds, owned)) return;
      canvas.drawPath(path, paint);
    } finally {
      release(owned);
    }
  }

  /** Put a fill on `paint`: a colour, or a gradient over `bounds` (SVG's
   *  objectBoundingBox). False when it paints nothing. */
  #applyPaint(
    paint: Paint,
    fill: VectorCanvasPaint,
    bounds: VectorCanvasBounds,
    owned: Owned[],
  ): boolean {
    if (fill.type === "none") return false;
    if (fill.type === "solid") {
      paint.setColor(this.#color(fill.color));
      return true;
    }
    const stops = fill.stops;
    if (!stops.length) return false;
    if (stops.length === 1) {
      const stop = stops[0];
      if (!stop) throw new Error("Single gradient stop is missing");
      paint.setColor(this.#color(stop.color));
      return true;
    }
    if (!(bounds.width > 0 && bounds.height > 0)) return false;
    const colors = stops.map((stop) => this.#color(stop.color));
    let previous = 0;
    const positions = stops.map(
      (stop) => (previous = Math.max(previous, Math.min(1, Math.max(0, stop.offset)))),
    );
    const local = [bounds.width, 0, bounds.x, 0, bounds.height, bounds.y, 0, 0, 1];
    const shader =
      fill.type === "linear-gradient"
        ? (() => {
            const v = vectorLinearGradientVector(fill.angle);
            return this.kit.Shader.MakeLinearGradient(
              [v.x1, v.y1],
              [v.x2, v.y2],
              colors,
              positions,
              this.kit.TileMode.Clamp,
              local,
            );
          })()
        : this.kit.Shader.MakeRadialGradient(
            [0.5, 0.5],
            0.5,
            colors,
            positions,
            this.kit.TileMode.Clamp,
            local,
          );
    owned.push(shader);
    paint.setColor(this.kit.WHITE);
    paint.setShader(shader);
    return true;
  }

  #stroke(canvas: Canvas, path: Path, stroke: VectorCanvasStroke, width: number): void {
    if (!(width > 0)) return;
    const { paint, owned } = this.#paint();
    try {
      this.#strokePaint(paint, stroke, width, owned);
      canvas.drawPath(path, paint);
    } finally {
      release(owned);
    }
  }

  /** Set a paint up as an outline: SVG's caps, joins, miter limit and dash. */
  #strokePaint(paint: Paint, stroke: VectorCanvasStroke, width: number, owned: Owned[]): void {
    paint.setStyle(this.kit.PaintStyle.Stroke);
    paint.setStrokeWidth(width);
    paint.setColor(this.#color(stroke.color));
    paint.setStrokeCap(
      stroke.cap === "round"
        ? this.kit.StrokeCap.Round
        : stroke.cap === "square"
          ? this.kit.StrokeCap.Square
          : this.kit.StrokeCap.Butt,
    );
    paint.setStrokeJoin(
      stroke.join === "round"
        ? this.kit.StrokeJoin.Round
        : stroke.join === "bevel"
          ? this.kit.StrokeJoin.Bevel
          : this.kit.StrokeJoin.Miter,
    );
    paint.setStrokeMiter(4);
    const dash = dashIntervals(stroke.dash);
    if (dash) {
      const effect = this.kit.PathEffect.MakeDash(dash, 0);
      owned.push(effect);
      paint.setPathEffect(effect);
    }
  }

  #image(canvas: Canvas, node: Extract<VectorCanvasNode, { kind: "image" }>): void {
    const image = this.#decoded(node.source);
    if (!image || !(node.width > 0 && node.height > 0)) return;
    // SVG's default preserveAspectRatio: contain-fit, centred.
    const scale = Math.min(node.width / image.width(), node.height / image.height());
    const width = image.width() * scale;
    const height = image.height() * scale;
    const left = node.x + (node.width - width) / 2;
    const top = node.y + (node.height - height) / 2;
    const { paint, owned } = this.#paint();
    try {
      canvas.drawImageRectOptions(
        image,
        this.kit.XYWHRect(0, 0, image.width(), image.height()),
        this.kit.XYWHRect(left, top, width, height),
        this.kit.FilterMode.Linear,
        this.kit.MipmapMode.None,
        paint,
      );
    } finally {
      release(owned);
    }
  }

  #decoded(source: string): Image | null {
    if (!isSafeVectorCanvasImageSource(source)) return null;
    if (this.#images.has(source)) {
      const image = this.#images.get(source);
      if (image === undefined) throw new Error("Vector image cache lost its retained entry");
      this.#images.delete(source);
      this.#images.set(source, image);
      return image;
    }
    const binary = atob(source.slice(source.indexOf(",") + 1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    const image = this.kit.MakeImageFromEncoded(bytes);
    if (this.#images.size >= IMAGE_CACHE_LIMIT) {
      const entry = this.#images.entries().next().value;
      if (!entry) throw new Error("Vector image cache has no eviction candidate");
      const [oldest, evicted] = entry;
      this.#images.delete(oldest);
      evicted?.delete();
    }
    this.#images.set(source, image);
    return image;
  }

  #textLayout(node: VectorCanvasText): TextLayout {
    const role = vectorFontRole(node.fontFamily, (family) => this.text.hasFontFamily(family));
    const weight = node.fontWeight ?? 400;
    const style: TypographyState = { family: role, size: node.fontSize, weight };
    const gap = node.fontSize * (node.lineHeight ?? 1.2);
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    const lines = vectorTextLines(node).map((line, index) => {
      const styled: StyledParagraph | null = line.ranges.length
        ? { state: { text: line.text, links: [], ranges: line.ranges } }
        : null;
      const metrics = this.text.measure(line.text, style, undefined, styled);
      const x =
        node.alignment === "center"
          ? node.x - metrics.width / 2
          : node.alignment === "right"
            ? node.x - metrics.width
            : node.x;
      // SVG's y is the first line's baseline, a font size below the anchor,
      // or ("line-top") the first line's top, its ascent above the baseline.
      const lineTop =
        node.verticalOrigin === "line-top"
          ? node.y + index * gap
          : node.y + node.fontSize + index * gap - metrics.baseline;
      left = Math.min(left, x);
      right = Math.max(right, x + metrics.width);
      top = Math.min(top, lineTop);
      bottom = Math.max(bottom, lineTop + metrics.height);
      return { text: line.text, styled, left: x, top: lineTop, width: metrics.width };
    });
    return { style, lines, bounds: { x: left, y: top, width: right - left, height: bottom - top } };
  }

  /** Text as SVG paints it: the fill (a colour, or a gradient over the
   *  text's box), then the outline on top. */
  #text(canvas: Canvas, node: VectorCanvasText): void {
    const fill = node.paint ?? { type: "solid" as const, color: BLACK };
    if (fill.type === "none" && !node.stroke) return;
    // Like SVG, text with no size draws nothing.
    if (!(node.fontSize > 0)) return;
    let layout: TextLayout;
    try {
      layout = this.#textLayout(node);
    } catch (error) {
      // The shaper refused it: leave this shape out, report it (the
      // renderer's degradation sink, once), and draw the rest.
      this.#textFailed(error);
      return;
    }
    const styledPaint = {
      color: (value: ThemeColor) => this.color(value),
      // VectorCanvas refuses inline icons; a scene that slips one past draws
      // nothing in its place.
      icon: () => {},
    };
    const lines = (draw: (line: TextLayout["lines"][number]) => void) => {
      for (const line of layout.lines) draw(line);
    };
    if (fill.type === "solid") {
      const paint = new this.kit.Paint();
      try {
        paint.setColor(this.#color(fill.color));
        lines((line) =>
          this.text.draw(
            canvas,
            line.text,
            layout.style,
            line.left,
            line.top,
            // A hair over the measured width, so shaping never wraps the line.
            line.width + 1,
            paint,
            line.styled,
            line.styled ? styledPaint : null,
          ),
        );
      } finally {
        paint.delete();
      }
    } else if (fill.type !== "none") {
      const { paint, owned } = this.#paint();
      try {
        if (this.#applyPaint(paint, fill, layout.bounds, owned))
          lines((line) =>
            this.text.drawPainted(
              canvas,
              line.text,
              layout.style,
              line.left,
              line.top,
              line.width + 1,
              { paint, everyRun: false },
              line.styled,
              line.styled ? styledPaint : null,
            ),
          );
      } finally {
        release(owned);
      }
    }
    const stroke = node.stroke;
    if (!stroke || !(stroke.width > 0)) return;
    const { paint, owned } = this.#paint();
    try {
      paint.setStyle(this.kit.PaintStyle.Stroke);
      this.#strokePaint(paint, stroke, stroke.width, owned);
      lines((line) =>
        this.text.drawPainted(
          canvas,
          line.text,
          layout.style,
          line.left,
          line.top,
          line.width + 1,
          { paint, everyRun: true },
          line.styled,
          line.styled ? styledPaint : null,
        ),
      );
    } finally {
      release(owned);
    }
  }

  #bounds(node: VectorCanvasNode): VectorCanvasBounds | null {
    if (node.kind === "text") return this.#textLayout(node).bounds;
    if (node.kind !== "group") return vectorShapeBounds(node);
    let box: VectorCanvasBounds | null = null;
    for (const child of node.children) {
      const inner = this.#bounds(child);
      if (!inner) continue;
      const corners = transformedCorners(child, inner);
      const xs = corners.map((corner) => corner[0]);
      const ys = corners.map((corner) => corner[1]);
      const next = {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      };
      box = box ? union(box, next) : next;
    }
    return box;
  }

  #color(color: Color): Float32Array {
    return this.color(colorThemeValue(color));
  }
}

const BLACK = Color.hex("#000000");

/** A Skia resource this painter made and must free. */
interface Owned {
  delete(): void;
}

function release(owned: readonly Owned[]): void {
  for (const resource of owned) resource.delete();
}

function union(a: VectorCanvasBounds, b: VectorCanvasBounds): VectorCanvasBounds {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

function transformedCorners(node: VectorCanvasNode, box: VectorCanvasBounds): [number, number][] {
  const corners: [number, number][] = [
    [box.x, box.y],
    [box.x + box.width, box.y],
    [box.x, box.y + box.height],
    [box.x + box.width, box.y + box.height],
  ];
  const transform = node.transform;
  if (!transform) return corners;
  if (transform.type === "scale")
    return corners.map(([x, y]) => [
      transform.x + x * transform.sx,
      transform.y + y * transform.sy,
    ]);
  const radians = (transform.degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return corners.map(([x, y]) => [
    transform.cx + (x - transform.cx) * cos - (y - transform.cy) * sin,
    transform.cy + (x - transform.cx) * sin + (y - transform.cy) * cos,
  ]);
}

/** SVG's dash array: an odd list repeats once; an invalid one (a negative
 *  length, or nothing but zeros) is no dash at all. */
export function dashIntervals(dash: readonly number[] | undefined): number[] | null {
  if (!dash?.length) return null;
  if (dash.some((length) => !Number.isFinite(length) || length < 0)) return null;
  if (!dash.some((length) => length > 0)) return null;
  return dash.length % 2 ? [...dash, ...dash] : [...dash];
}
