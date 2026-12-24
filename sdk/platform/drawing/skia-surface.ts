import { requiredValue as checkedInvariant } from "../required-value.ts";
// Renderer-owned realization of the closed Painter vocabulary, shared by
// transferred worker surfaces and command-stream presentation surfaces.
import type {
  SkiaApi as CanvasKit,
  SkiaCanvas as KitCanvas,
  SkiaImage as KitImage,
  SkiaImageFilter as ImageFilter,
  SkiaPaint as KitPaint,
  SkiaPath as KitPath,
  SkiaPathBuilder,
  SkiaPathEffect as KitPathEffect,
  SkiaShader as KitShader,
  SkiaSurface as KitSurfaceHandle,
} from "../renderer/skia-api.ts";
import { halftoneInk } from "../../std/pixel.ts";
import {
  invert,
  layerGeometry,
  layerPlacement,
  layerScaledPlacement,
  multiply,
  sameLayer,
  TransformStack,
  type Affine,
  type LayerGeometry,
} from "./layers.ts";
import type { ChangedBox } from "./picture-change.ts";
import type { DrawingAppearance, DrawingSurfaceSize } from "./thread.ts";
import {
  PATH_VERBS,
  type BlendModeName,
  type CornerRadii,
  type DrawingBackend,
  type DrawingSurface,
  type FilterSpec,
  type FontSpec,
  type PaintSpec,
  type PathEffectSpec,
  type PathSpec,
  type PixelsSpec,
  type ShaderSpec,
  type TileModeName,
} from "./surfaces.ts";
export type SurfaceMaker = (width: number, height: number) => KitSurfaceHandle | null;
export interface DrawingText {
  draw(
    canvas: KitCanvas,
    text: string,
    x: number,
    y: number,
    paint: KitPaint,
    font: FontSpec | null,
  ): void;
  measure(text: string, font: FontSpec | null): number;
  ascent(font: FontSpec | null): number;
}
/** An offscreen layer: its pixels, and a snapshot of them for drawing. */
interface KitLayer {
  readonly geometry: LayerGeometry;
  readonly surface: KitSurfaceHandle;
  /** A snapshot of the pixels, taken when the layer is next drawn after it
   *  changed (a snapshot taken while drawing continues would be copied). */
  image: KitImage | null;
}
/** A CanvasKit matrix from an affine one. */
const kitMatrix = ([a, b, c, d, e, f]: Affine): number[] => [a, c, e, b, d, f, 0, 0, 1];
function channel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value))) / 255;
}
/** The pixels that are drawn anew for `within`. Whole ones: a clip through one
 *  would leave some of the last frame. */
export function pixelsWithin(within: ChangedBox, density: number): ChangedBox {
  return {
    left: Math.floor(within.left * density) - 1,
    top: Math.floor(within.top * density) - 1,
    right: Math.ceil(within.right * density) + 1,
    bottom: Math.ceil(within.bottom * density) + 1,
  };
}

export class SkiaDrawingSurface implements DrawingSurface, DrawingBackend {
  readonly #kit: CanvasKit;
  readonly #makeSurface: SurfaceMaker;

  /** CanvasKit paints by their spec's text (most recently used last), and
   *  each spec object's text, so a reused Paint skips the encoding. */
  readonly #paints = new Map<string, KitPaint>();
  readonly #paintKeys = new WeakMap<PaintSpec, string>();
  /** Direct drawing keeps object identity; streams supply producer-scoped keys. */
  readonly #paths = new Map<PathSpec | string, { path: KitPath; cost: number }>();
  // The numbers in every cached path's recipe (PATH_CACHE_NUMBERS bounds it).
  #pathNumbers = 0;
  // Paths drawn in this frame and high-water budget while layers remain
  // active (PATH_CACHE_MIN … PATH_CACHE_MAX).
  #pathsThisFrame = 0;
  #pathsBudget = 256;
  #usedLayerThisFrame = false;
  readonly #images = new Map<Uint8Array | string, KitImage | null>();
  #surface: KitSurfaceHandle;
  #size: DrawingSurfaceSize;
  #appearance: DrawingAppearance;
  #appearanceKey: string;
  #frame = 0;
  #presented = 0;
  #dirty = false;
  #depth = 0;
  /** The transform the canvas has now, mirrored (layers place by it). */
  readonly #transform = new TransformStack();
  readonly #layers = new Map<string, KitLayer>();
  /** The layer drawing goes into, and the canvas's save depth outside it. */
  #active: { readonly name: string; readonly layer: KitLayer; readonly depth: number } | null =
    null;

  constructor(
    kit: CanvasKit,
    makeSurface: SurfaceMaker,
    size: DrawingSurfaceSize,
    appearance: DrawingAppearance,
    readonly text: DrawingText,
  ) {
    this.#kit = kit;
    this.#makeSurface = makeSurface;
    this.#size = size;
    this.#appearance = appearance;
    this.#appearanceKey = JSON.stringify(appearance);
    this.#surface = this.#make();
  }

  #make(): KitSurfaceHandle {
    const surface = this.#makeSurface(
      Math.max(1, Math.round(this.#size.width * this.#size.density)),
      Math.max(1, Math.round(this.#size.height * this.#size.density)),
    );
    if (!surface) throw new Error("Painter: this canvas cannot be drawn on here.");
    return surface;
  }

  /** The surface's current pixels as straight RGBA at its pixel size. */
  pixels(): PixelsSpec | null {
    const data = this.snapshot();
    return data && { width: this.#surface.width(), height: this.#surface.height(), data };
  }

  /** The surface's current pixels (tests). */
  snapshot(): Uint8Array | null {
    return this.#c.readPixels(0, 0, {
      width: this.#surface.width(),
      height: this.#surface.height(),
      colorType: this.#kit.ColorType.RGBA_8888,
      alphaType: this.#kit.AlphaType.Unpremul,
      colorSpace: this.#kit.ColorSpace.SRGB,
    }) as Uint8Array | null;
  }

  image(): KitImage {
    return this.#surface.makeImageSnapshot();
  }

  get #c(): KitCanvas {
    return (this.#active?.layer.surface ?? this.#surface).getCanvas();
  }

  // ── DrawingSurface ─────────────────────────────────────────────────────

  /** `within`, in the canvas's own units: only that part of the last frame is
   *  drawn anew, and the rest of it stays. */
  begin(frame: number, within: ChangedBox | null = null): DrawingBackend {
    if (frame <= this.#presented)
      throw new Error(
        "Painter: this painter's frame has ended; draw in the Paint event it came with.",
      );
    if (frame !== this.#frame) {
      // A layer left open by the last frame ends with it.
      if (this.#active) this.endLayer();
      this.#frame = frame;
      if (this.#usedLayerThisFrame || this.#layers.size > 0)
        this.#pathsBudget = Math.min(
          PATH_CACHE_MAX,
          Math.max(this.#pathsBudget, this.#pathsThisFrame + PATH_CACHE_MIN),
        );
      else
        this.#pathsBudget = Math.max(
          PATH_CACHE_MIN,
          Math.max(this.#pathsThisFrame, Math.floor(this.#pathsBudget * 0.9)),
        );
      this.#pathsThisFrame = 0;
      this.#usedLayerThisFrame = false;
      this.#transform.reset([this.#size.density, 0, 0, this.#size.density, 0, 0]);
      const c = this.#c;
      c.restoreToCount(1);
      if (within) {
        const { left, top, right, bottom } = pixelsWithin(within, this.#size.density);
        c.save();
        c.clipRect(this.#kit.LTRBRect(left, top, right, bottom), this.#kit.ClipOp.Intersect, false);
      }
      c.clear(this.#kit.TRANSPARENT);
      c.save();
      c.scale(this.#size.density, this.#size.density);
      this.#depth = 0;
      this.#dirty = true;
    }
    return this;
  }

  /** Show the frame drawn since the last flush. True when there was one. */
  flush(): boolean {
    if (!this.#dirty) return false;
    this.#dirty = false;
    this.#presented = this.#frame;
    this.#surface.flush();
    return true;
  }

  resize(size: DrawingSurfaceSize): void {
    if (
      size.width === this.#size.width &&
      size.height === this.#size.height &&
      size.density === this.#size.density
    )
      return;
    this.#size = size;
    this.#dropLayers();
    this.#surface.dispose();
    this.#surface = this.#make();
    // The next frame starts from nothing on the new surface.
    this.#frame = this.#presented;
  }

  appearance(appearance: DrawingAppearance): void {
    const key = JSON.stringify(appearance);
    if (key === this.#appearanceKey) return;
    this.#appearanceKey = key;
    this.#appearance = appearance;
    this.#dropPaints();
    // A layer's theme colours were resolved when it was drawn.
    this.#dropLayers();
  }

  dispose(): void {
    this.#dropLayers();
    this.#dropPaints();
    for (const p of this.#paths.values()) p.path.delete();
    this.#paths.clear();
    this.#pathNumbers = 0;
    for (const i of this.#images.values()) i?.delete();
    this.#images.clear();
    this.#surface.dispose();
  }

  // ── Colours and paints ─────────────────────────────────────────────────

  /** A `Color` text form as RGB now: a theme colour in the desktop's current
   *  palette, a pair by the current mode. */
  #rgb(text: string): readonly [number, number, number] {
    const palette = this.#appearance.palette as Readonly<
      Record<string, { readonly rgb: readonly [number, number, number] } | undefined>
    >;
    const token = palette[text];
    if (token) return token.rgb;
    const halves = text.split("/");
    const hex =
      halves.length === 2 && this.#appearance.colorScheme === "dark" ? halves[1] : halves[0];
    if (hex === undefined) throw new Error("Color text has no component");
    const body = hex.replace(/^#/, "");
    const n = Number.parseInt(
      body.length === 3
        ? Array.from(body)
            .map((d) => d + d)
            .join("")
        : body,
      16,
    );
    if (!Number.isFinite(n)) return palette["foreground"]?.rgb ?? [0, 0, 0];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  #color(text: string, alpha = 1): Float32Array {
    // A translucent colour's text carries its opacity: "accent@0.5".
    const at = text.lastIndexOf("@");
    const opacity = at < 0 ? 1 : Number(text.slice(at + 1));
    const [r, g, b] = this.#rgb(at < 0 ? text : text.slice(0, at));
    const a = alpha * (Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1);
    return this.#kit.Color4f(channel(r), channel(g), channel(b), a);
  }

  #paint(spec: PaintSpec): KitPaint {
    let key = this.#paintKeys.get(spec);
    if (key === undefined) {
      key = JSON.stringify(spec);
      this.#paintKeys.set(spec, key);
    }
    const had = this.#paints.get(key);
    if (had) {
      this.#paints.delete(key);
      this.#paints.set(key, had);
      return had;
    }
    const kit = this.#kit;
    const p = new kit.Paint();
    p.setColor(this.#color(spec.color, spec.alpha));
    p.setAntiAlias(spec.antialias);
    p.setStyle(spec.mode === "stroke" ? kit.PaintStyle.Stroke : kit.PaintStyle.Fill);
    p.setStrokeWidth(spec.strokeWidth);
    p.setStrokeMiter(spec.miter);
    p.setStrokeCap(
      spec.cap === "round"
        ? kit.StrokeCap.Round
        : spec.cap === "square"
          ? kit.StrokeCap.Square
          : kit.StrokeCap.Butt,
    );
    p.setStrokeJoin(
      spec.join === "round"
        ? kit.StrokeJoin.Round
        : spec.join === "bevel"
          ? kit.StrokeJoin.Bevel
          : kit.StrokeJoin.Miter,
    );
    p.setBlendMode(kit.BlendMode[BLEND[spec.blend]]);
    // The paint keeps its own reference to each; ours is dropped at once.
    // Skia modulates a shader by the paint's own alpha (set with its colour
    // above), so the shader's colours stay at their own strength.
    if (spec.shader) owned(p.setShader.bind(p), this.#shader(spec.shader));
    if (spec.pathEffect) owned(p.setPathEffect.bind(p), this.#effect(spec.pathEffect));
    if (spec.maskFilter?.kind === "blur")
      owned(
        p.setMaskFilter.bind(p),
        kit.MaskFilter.MakeBlur(kit.BlurStyle.Normal, spec.maskFilter.sigma, true),
      );
    if (spec.imageFilter) owned(p.setImageFilter.bind(p), this.#filter(spec.imageFilter));
    this.#paints.set(key, p);
    if (this.#paints.size > PAINT_CACHE) {
      const first = this.#paints.entries().next();
      if (first.done) throw new Error("Nonempty paints cache lost its oldest entry");
      const [oldest, paint] = first.value;
      this.#paints.delete(oldest);
      paint.delete();
    }
    return p;
  }

  #shader(spec: ShaderSpec): KitShader {
    const kit = this.#kit;
    if (spec.kind === "halftone") return this.#halftone(spec);
    const colors = spec.colors.map((c) => this.#color(c));
    const stops = spec.stops ? [...spec.stops] : null;
    const tile = kit.TileMode[TILE[spec.tile]];
    switch (spec.kind) {
      case "linear":
        return kit.Shader.MakeLinearGradient(
          [spec.x0, spec.y0],
          [spec.x1, spec.y1],
          colors,
          stops,
          tile,
        );
      case "radial":
        return kit.Shader.MakeRadialGradient([spec.cx, spec.cy], spec.radius, colors, stops, tile);
      case "sweep":
        return kit.Shader.MakeSweepGradient(
          spec.cx,
          spec.cy,
          colors,
          stops,
          tile,
          null,
          0,
          spec.start,
          spec.end,
        );
      case "conical":
        return kit.Shader.MakeTwoPointConicalGradient(
          [spec.x0, spec.y0],
          spec.r0,
          [spec.x1, spec.y1],
          spec.r1,
          colors,
          stops,
          tile,
        );
    }
  }

  /** A halftone: a 4×4 tile of the two colours, repeated with nearest
   *  sampling so each cell is one painter pixel, crisp at any density. */
  #halftone(spec: Extract<ShaderSpec, { kind: "halftone" }>): KitShader {
    const kit = this.#kit;
    const ink = this.#color(spec.color);
    const surface = spec.surface === null ? null : this.#color(spec.surface);
    const bytes = new Uint8Array(4 * 4 * 4);
    for (let y = 0; y < 4; y++)
      for (let x = 0; x < 4; x++) {
        const c = halftoneInk(x, y, spec.density) ? ink : surface;
        if (!c) continue;
        const i = (y * 4 + x) * 4;
        for (let k = 0; k < 4; k++)
          bytes[i + k] = Math.round(checkedInvariant(c[k], "required c[k]") * 255);
      }
    const image = kit.MakeImage(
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
    if (!image) throw new Error("Painter: could not make a halftone.");
    try {
      return image.makeShaderOptions(
        kit.TileMode.Repeat,
        kit.TileMode.Repeat,
        kit.FilterMode.Nearest,
        kit.MipmapMode.None,
      );
    } finally {
      image.delete();
    }
  }

  #effect(spec: PathEffectSpec): KitPathEffect | null {
    const kit = this.#kit;
    switch (spec.kind) {
      case "dash":
        return kit.PathEffect.MakeDash([...spec.intervals], spec.phase);
      case "corner":
        return kit.PathEffect.MakeCorner(spec.radius);
    }
  }

  #filter(spec: FilterSpec): ImageFilter {
    const kit = this.#kit;
    if (spec.kind === "blur")
      return kit.ImageFilter.MakeBlur(spec.sigma, spec.sigma, kit.TileMode.Decal, null);
    const make = spec.only
      ? kit.ImageFilter.MakeDropShadowOnly.bind(kit.ImageFilter)
      : kit.ImageFilter.MakeDropShadow.bind(kit.ImageFilter);
    return make(spec.dx, spec.dy, spec.sigma, spec.sigma, this.#color(spec.color), null);
  }

  #path(spec: PathSpec, key: PathSpec | string = spec): KitPath {
    this.#pathsThisFrame++;
    const had = this.#paths.get(key);
    if (had) {
      this.#paths.delete(key);
      this.#paths.set(key, had);
      return had.path;
    }
    const path = this.#buildPath(spec);
    const cost = pathNumbers(spec);
    this.#paths.set(key, { path, cost });
    this.#pathNumbers += cost;
    // Oldest first, until both bounds hold; the path just built always stays.
    // Count-only eviction is bounded per draw so transitioning to a blit
    // frame never deletes thousands of Skia paths in a single paint.
    const count = Math.min(
      PATH_CACHE_MAX,
      Math.max(PATH_CACHE_MIN, this.#pathsBudget, this.#pathsThisFrame),
    );
    let evicted = 0;
    while (this.#paths.size > 1) {
      const overMemory = this.#pathNumbers > PATH_CACHE_NUMBERS;
      const overCount = this.#paths.size > count;
      if (!overMemory && (!overCount || evicted >= 64)) break;
      const first = this.#paths.entries().next();
      if (first.done) throw new Error("Nonempty paths cache lost its oldest entry");
      const [oldest, gone] = first.value;
      this.#paths.delete(oldest);
      this.#pathNumbers -= gone.cost;
      gone.path.delete();
      evicted++;
    }
    return path;
  }

  #buildPath(spec: PathSpec): KitPath {
    return buildKitPath(this.#kit, spec);
  }

  #dropPaints(): void {
    for (const p of this.#paints.values()) p.delete();
    this.#paints.clear();
  }

  // ── DrawingBackend ─────────────────────────────────────────────────────

  clear(color: string | null): void {
    if (this.#active) throw new Error("Painter: clear is refused inside a layer");
    this.#c.clear(color === null ? this.#kit.TRANSPARENT : this.#color(color));
  }

  drawRect(x: number, y: number, width: number, height: number, paint: PaintSpec): void {
    this.#c.drawRect(this.#kit.XYWHRect(x, y, width, height), this.#paint(paint));
  }

  drawCircle(x: number, y: number, radius: number, paint: PaintSpec): void {
    this.#c.drawCircle(x, y, radius, this.#paint(paint));
  }

  drawLine(x0: number, y0: number, x1: number, y1: number, paint: PaintSpec): void {
    this.#c.drawLine(x0, y0, x1, y1, this.#paint(paint));
  }

  drawPaint(paint: PaintSpec): void {
    this.#c.drawPaint(this.#paint(paint));
  }

  drawRRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radii: CornerRadii,
    paint: PaintSpec,
  ): void {
    this.#c.drawRRect(rrect(x, y, w, h, radii), this.#paint(paint));
  }

  drawOval(x: number, y: number, width: number, height: number, paint: PaintSpec): void {
    this.#c.drawOval(this.#kit.XYWHRect(x, y, width, height), this.#paint(paint));
  }

  drawArc(
    x: number,
    y: number,
    width: number,
    height: number,
    start: number,
    sweep: number,
    center: boolean,
    paint: PaintSpec,
  ): void {
    this.#c.drawArc(
      this.#kit.XYWHRect(x, y, width, height),
      start,
      sweep,
      center,
      this.#paint(paint),
    );
  }

  drawPoints(mode: "points" | "lines" | "polygon", xy: readonly number[], paint: PaintSpec): void {
    const kit = this.#kit;
    const m =
      mode === "lines"
        ? kit.PointMode.Lines
        : mode === "polygon"
          ? kit.PointMode.Polygon
          : kit.PointMode.Points;
    this.#c.drawPoints(m, Float32Array.from(xy), this.#paint(paint));
  }

  drawPath(path: PathSpec, paint: PaintSpec, resourceKey?: string): void {
    this.#c.drawPath(this.#path(path, resourceKey), this.#paint(paint));
  }

  drawQuad(
    x: number,
    y: number,
    w: number,
    h: number,
    radii: CornerRadii,
    fill: PaintSpec | null,
    border: { readonly width: number; readonly paint: PaintSpec } | null,
  ): void {
    if (fill) this.#c.drawRRect(rrect(x, y, w, h, radii), this.#paint(fill));
    if (border) {
      // Inside the edge: the stroke's centre line is half its width in.
      const d = border.width / 2;
      const less = (r: number) => Math.max(0, r - d);
      const inner: CornerRadii = [less(radii[0]), less(radii[1]), less(radii[2]), less(radii[3])];
      this.#c.drawRRect(
        rrect(x + d, y + d, w - 2 * d, h - 2 * d, inner),
        this.#paint(border.paint),
      );
    }
  }

  drawImage(
    bytes: Uint8Array,
    x: number,
    y: number,
    width: number | null,
    height: number | null,
    paint: PaintSpec | null,
    resourceKey?: string,
  ): void {
    const image = this.#image(bytes, resourceKey);
    if (!image) return;
    const kit = this.#kit;
    const p = paint ? this.#paint(paint) : null;
    const sampling =
      paint && !paint.antialias
        ? { filter: kit.FilterMode.Nearest, mipmap: kit.MipmapMode.None }
        : { filter: kit.FilterMode.Linear, mipmap: kit.MipmapMode.None };
    const src = kit.XYWHRect(0, 0, image.width(), image.height());
    const dst = kit.XYWHRect(x, y, width ?? image.width(), height ?? image.height());
    this.#c.drawImageRectOptions(image, src, dst, sampling.filter, sampling.mipmap, p);
  }

  drawPixels(
    pixels: PixelsSpec,
    x: number,
    y: number,
    width: number | null,
    height: number | null,
    paint: PaintSpec | null,
  ): void {
    const { width: w, height: h, data } = pixels;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 0 || h < 0)
      throw new Error("Painter: pixels need a whole-number width and height");
    if (data.length !== w * h * 4)
      throw new Error(
        `Painter: ${String(w)}×${String(h)} pixels need ${String(w * h * 4)} bytes, not ${String(data.length)}`,
      );
    if (!w || !h) return;
    const kit = this.#kit;
    const image = kit.MakeImage(
      {
        width: w,
        height: h,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      },
      data,
      w * 4,
    );
    if (!image) throw new Error("Painter: pixels could not be made into an image");
    try {
      const p = paint ? this.#paint(paint) : null;
      const sampling =
        paint && !paint.antialias
          ? { filter: kit.FilterMode.Nearest, mipmap: kit.MipmapMode.None }
          : { filter: kit.FilterMode.Linear, mipmap: kit.MipmapMode.None };
      this.#c.drawImageRectOptions(
        image,
        kit.XYWHRect(0, 0, w, h),
        kit.XYWHRect(x, y, width ?? w, height ?? h),
        sampling.filter,
        sampling.mipmap,
        p,
      );
    } finally {
      image.delete();
    }
  }

  #image(bytes: Uint8Array, key: Uint8Array | string = bytes): KitImage | null {
    const had = this.#images.get(key);
    if (had) {
      this.#images.delete(key);
      this.#images.set(key, had);
      return had;
    }
    const image = this.#kit.MakeImageFromEncoded(bytes);
    this.#images.set(key, image);
    if (this.#images.size > IMAGE_CACHE) {
      const first = this.#images.entries().next();
      if (first.done) throw new Error("Nonempty images cache lost its oldest entry");
      const [oldest, gone] = first.value;
      this.#images.delete(oldest);
      gone?.delete();
    }
    return image;
  }

  drawText(text: string, x: number, y: number, paint: PaintSpec, font: FontSpec | null): void {
    this.text.draw(this.#c, text, x, y, this.#paint(paint), font);
  }

  textAscent(font: FontSpec | null): number {
    return this.text.ascent(font);
  }

  measureText(text: string, font: FontSpec | null): number {
    return this.text.measure(text, font);
  }

  save(): void {
    this.#c.save();
    this.#transform.save();
    this.#depth++;
  }

  saveLayer(paint: PaintSpec | null): void {
    if (paint) this.#c.saveLayer(this.#paint(paint));
    else this.#c.saveLayer();
    this.#transform.save();
    this.#depth++;
  }

  skew(sx: number, sy: number): void {
    this.#c.skew(sx, sy);
    this.#transform.skew(sx, sy);
  }

  concat(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.#c.concat([a, c, e, b, d, f, 0, 0, 1]);
    this.#transform.concat(a, b, c, d, e, f);
  }

  clipRect(x: number, y: number, width: number, height: number, subtract: boolean): void {
    const kit = this.#kit;
    this.#c.clipRect(
      kit.XYWHRect(x, y, width, height),
      subtract ? kit.ClipOp.Difference : kit.ClipOp.Intersect,
      true,
    );
  }

  clipRRect(x: number, y: number, w: number, h: number, radii: CornerRadii): void {
    this.#c.clipRRect(rrect(x, y, w, h, radii), this.#kit.ClipOp.Intersect, true);
  }

  clipPath(path: PathSpec, subtract: boolean, resourceKey?: string): void {
    const kit = this.#kit;
    this.#c.clipPath(
      this.#path(path, resourceKey),
      subtract ? kit.ClipOp.Difference : kit.ClipOp.Intersect,
      true,
    );
  }

  restore(): void {
    // Never below the frame's own device-scale save.
    if (this.#depth === 0) return;
    this.#c.restore();
    this.#transform.restore();
    this.#depth--;
  }

  translate(dx: number, dy: number): void {
    this.#c.translate(dx, dy);
    this.#transform.translate(dx, dy);
  }

  rotate(degrees: number): void {
    this.#c.rotate(degrees, 0, 0);
    this.#transform.rotate(degrees);
  }

  scale(sx: number, sy: number): void {
    this.#c.scale(sx, sy);
    this.#transform.scale(sx, sy);
  }

  // ── Layers ─────────────────────────────────────────────────────────────

  beginLayer(name: string, x: number, y: number, width: number, height: number): boolean {
    if (this.#active) throw new Error("Painter: layers do not nest; end the open layer first");
    this.#usedLayerThisFrame = true;
    const geometry = layerGeometry(this.#transform.current, x, y, width, height);
    let layer = this.#layers.get(name);
    const continued = !!layer && sameLayer(layer.geometry, geometry);
    if (!layer || !continued) {
      this.dropLayer(name);
      const kit = this.#kit;
      // The canvas's own pixel format, so blending in the layer rounds as
      // blending on the canvas does (an unpremultiplied canvas differs by a
      // level from a premultiplied layer).
      const info = this.#surface.imageInfo?.();
      const surface = this.#surface.getCanvas().makeSurface({
        width: geometry.width,
        height: geometry.height,
        colorType: info?.colorType ?? kit.ColorType.RGBA_8888,
        alphaType: info?.alphaType ?? kit.AlphaType.Premul,
        colorSpace: info?.colorSpace ?? kit.ColorSpace.SRGB,
      });
      if (!surface) throw new Error("Painter: this canvas cannot make a layer here");
      surface.getCanvas().clear(kit.TRANSPARENT);
      layer = { geometry, surface, image: null };
      this.#layers.set(name, layer);
    }
    const c = layer.surface.getCanvas();
    c.save();
    // The layer's pixel (0, 0) is its rectangle's top-left device pixel;
    // drawing carries on with the transform the canvas has now.
    c.concat(kitMatrix(multiply([1, 0, 0, 1, -geometry.x, -geometry.y], this.#transform.current)));
    layer.image?.delete();
    layer.image = null;
    this.#active = { name, layer, depth: this.#depth };
    this.#depth = 0;
    this.#transform.save();
    return continued;
  }

  endLayer(): void {
    const active = this.#active;
    if (!active) throw new Error("Painter: endLayer without a beginLayer");
    while (this.#depth > 0) this.restore();
    active.layer.surface.getCanvas().restore();
    this.#transform.restore();
    this.#depth = active.depth;
    this.#active = null;
  }

  drawLayer(name: string, dx: number, dy: number): boolean {
    if (this.#active?.name === name)
      throw new Error("Painter: a layer cannot be drawn into itself");
    this.#usedLayerThisFrame = true;
    const layer = this.#layers.get(name);
    if (!layer) return false;
    const matrix = this.#transform.current;
    const at = layerPlacement(layer.geometry, matrix, dx, dy);
    layer.image ??= layer.surface.makeImageSnapshot();
    const kit = this.#kit;
    const c = this.#c;
    c.save();
    // Back to device pixels, where the layer's pixels land one for one;
    // nearest sampling keeps them copies whatever rounding the inverse has.
    c.concat(kitMatrix(invert(matrix)));
    c.drawImageRectOptions(
      layer.image,
      kit.XYWHRect(0, 0, layer.geometry.width, layer.geometry.height),
      kit.XYWHRect(at.x, at.y, layer.geometry.width, layer.geometry.height),
      kit.FilterMode.Nearest,
      kit.MipmapMode.None,
      null,
    );
    c.restore();
    return true;
  }

  drawLayerScaled(name: string, dx: number, dy: number): boolean {
    if (this.#active?.name === name)
      throw new Error("Painter: a layer cannot be drawn into itself");
    this.#usedLayerThisFrame = true;
    const layer = this.#layers.get(name);
    if (!layer) return false;
    const matrix = this.#transform.current;
    const dst = layerScaledPlacement(layer.geometry, matrix, dx, dy);
    layer.image ??= layer.surface.makeImageSnapshot();
    const kit = this.#kit;
    const c = this.#c;
    c.save();
    c.concat(kitMatrix(invert(matrix)));
    c.drawImageRectOptions(
      layer.image,
      kit.XYWHRect(0, 0, layer.geometry.width, layer.geometry.height),
      kit.XYWHRect(dst.x, dst.y, dst.width, dst.height),
      kit.FilterMode.Linear,
      kit.MipmapMode.None,
      null,
    );
    c.restore();
    return true;
  }

  dropLayer(name: string): void {
    if (this.#active?.name === name) throw new Error("Painter: end a layer before dropping it");
    const layer = this.#layers.get(name);
    if (!layer) return;
    this.#layers.delete(name);
    layer.image?.delete();
    layer.surface.dispose();
  }

  #dropLayers(): void {
    if (this.#active) this.endLayer();
    // Deleting the entry being visited is safe in a Map's iteration.
    for (const name of this.#layers.keys()) this.dropLayer(name);
  }
}

const PAINT_CACHE = 256;
// Built paths are kept while a frame still draws them: at least
// PATH_CACHE_MIN, and as many as the last frame drew, up to PATH_CACHE_MAX
// and about 16 MB of path points (PATH_CACHE_NUMBERS). A count of 256
// alone made a picture that redraws more paths than that every frame (a
// map panned by moving what it built: Atlas at road zoom 10, about 640
// paths, 10,000 with terrain and water on) rebuild every path on every
// paint; a fixed large count would keep thousands of stale paths for a
// canvas that draws new ones each frame.
const PATH_CACHE_MIN = 256;
const PATH_CACHE_MAX = 32768;
const PATH_CACHE_NUMBERS = 4_000_000;

/** The numbers in a path's recipe: its cost in the paths cache. */
function pathNumbers(spec: PathSpec): number {
  return spec.kind === "op"
    ? pathNumbers(spec.a) + pathNumbers(spec.b) + 16
    : spec.verbs.length + 16;
}
const IMAGE_CACHE = 32;

/** Our blend mode names as CanvasKit's. */
const BLEND = {
  clear: "Clear",
  source: "Src",
  destination: "Dst",
  sourceOver: "SrcOver",
  destinationOver: "DstOver",
  sourceIn: "SrcIn",
  destinationIn: "DstIn",
  sourceOut: "SrcOut",
  destinationOut: "DstOut",
  sourceAtop: "SrcATop",
  destinationAtop: "DstATop",
  xor: "Xor",
  plus: "Plus",
  modulate: "Modulate",
  screen: "Screen",
  overlay: "Overlay",
  darken: "Darken",
  lighten: "Lighten",
  colorDodge: "ColorDodge",
  colorBurn: "ColorBurn",
  hardLight: "HardLight",
  softLight: "SoftLight",
  difference: "Difference",
  exclusion: "Exclusion",
  multiply: "Multiply",
  hue: "Hue",
  saturation: "Saturation",
  color: "Color",
  luminosity: "Luminosity",
} as const satisfies Record<BlendModeName, string>;

const TILE = {
  clamp: "Clamp",
  repeat: "Repeat",
  mirror: "Mirror",
  decal: "Decal",
} as const satisfies Record<TileModeName, string>;

const OPS = {
  union: "Union",
  intersect: "Intersect",
  difference: "Difference",
  xor: "XOR",
} as const;

/** How many numbers follow each verb code in a PathSpec's `verbs`. */
const VERB_ARGS: Partial<Record<number, number>> = {
  [PATH_VERBS.moveTo]: 2,
  [PATH_VERBS.lineTo]: 2,
  [PATH_VERBS.quadTo]: 4,
  [PATH_VERBS.cubicTo]: 6,
  [PATH_VERBS.conicTo]: 5,
  [PATH_VERBS.close]: 0,
  [PATH_VERBS.arcTo]: 5,
  [PATH_VERBS.addRect]: 4,
  [PATH_VERBS.addOval]: 4,
  [PATH_VERBS.addCircle]: 3,
  [PATH_VERBS.addRRect]: 8,
  [PATH_VERBS.arc]: 6,
};

/** A path's recipe as a Skia path.
 *
 *  A run of moves, lines, curves and closes that begins with a move goes to
 *  the builder in one call (`addVerbsPointsWeights`) where the kit has it:
 *  a waveform is one path of a thousand points, and one call per point
 *  across the JS/wasm boundary cost more than stroking it (#1959). Anything
 *  else, and a run that continues from an earlier verb's end point, takes one
 *  builder call per verb, so both build the same path. */
export function buildKitPath(kit: CanvasKit, spec: PathSpec): KitPath {
  const fill = spec.fill === "evenOdd" ? kit.FillType.EvenOdd : kit.FillType.Winding;
  if (spec.kind === "op") {
    const a = buildKitPath(kit, spec.a);
    const b = buildKitPath(kit, spec.b);
    try {
      const out = kit.Path.MakeFromOp(a, b, kit.PathOp[OPS[spec.op]]);
      if (out) {
        out.setFillType(fill);
        return out;
      }
      return buildKitPath(kit, { kind: "verbs", verbs: [], fill: spec.fill });
    } finally {
      a.delete();
      b.delete();
    }
  }
  const b = new kit.PathBuilder();
  try {
    const v = spec.verbs;
    for (let i = 0; i < v.length; ) {
      const op = checkedInvariant(v[i], "required v[i]");
      if (op === PATH_VERBS.moveTo) {
        i = addRun(kit, b, v, i);
        continue;
      }
      i++;
      const count = VERB_ARGS[op];
      if (count === undefined) throw new Error(`Path: unknown verb ${String(op)}`);
      const a = (k: number) => checkedInvariant(v[i + k], "required v[i + k]");
      switch (op) {
        case PATH_VERBS.lineTo:
          b.lineTo(a(0), a(1));
          break;
        case PATH_VERBS.quadTo:
          b.quadTo(a(0), a(1), a(2), a(3));
          break;
        case PATH_VERBS.cubicTo:
          b.cubicTo(a(0), a(1), a(2), a(3), a(4), a(5));
          break;
        case PATH_VERBS.conicTo:
          b.conicTo(a(0), a(1), a(2), a(3), a(4));
          break;
        case PATH_VERBS.close:
          b.close();
          break;
        case PATH_VERBS.arcTo:
          b.arcToTangent(a(0), a(1), a(2), a(3), a(4));
          break;
        case PATH_VERBS.addRect:
          b.addRect(kit.XYWHRect(a(0), a(1), a(2), a(3)));
          break;
        case PATH_VERBS.addOval:
          b.addOval(kit.XYWHRect(a(0), a(1), a(2), a(3)));
          break;
        case PATH_VERBS.addCircle:
          b.addCircle(a(0), a(1), a(2));
          break;
        case PATH_VERBS.addRRect:
          b.addRRect(rrect(a(0), a(1), a(2), a(3), [a(4), a(5), a(6), a(7)]));
          break;
        case PATH_VERBS.arc:
          b.addArc(kit.XYWHRect(a(0), a(1), a(2), a(3)), a(4), a(5));
          break;
      }
      i += count;
    }
    const path = b.detach();
    path.setFillType(fill);
    return path;
  } finally {
    b.delete();
  }
}

/** Per PathSpec verb code: the numbers that follow it in a run of point
 *  verbs (moves, lines, curves, closes), or -1 for a verb that ends a run. */
function runArguments(): Int8Array {
  const out = new Int8Array(16).fill(-1);
  out[PATH_VERBS.moveTo] = 2;
  out[PATH_VERBS.lineTo] = 2;
  out[PATH_VERBS.quadTo] = 4;
  out[PATH_VERBS.cubicTo] = 6;
  out[PATH_VERBS.conicTo] = 5;
  out[PATH_VERBS.close] = 0;
  return out;
}
const RUN_ARGS = runArguments();

/** The run of point verbs starting at `start` (a move), added in one call:
 *  where the run ends. */
function addRun(kit: CanvasKit, b: SkiaPathBuilder, v: readonly number[], start: number): number {
  // The kit's code for each PathSpec point verb.
  const codes = new Uint8Array(6);
  codes[PATH_VERBS.moveTo] = kit.MOVE_VERB;
  codes[PATH_VERBS.lineTo] = kit.LINE_VERB;
  codes[PATH_VERBS.quadTo] = kit.QUAD_VERB;
  codes[PATH_VERBS.cubicTo] = kit.CUBIC_VERB;
  codes[PATH_VERBS.conicTo] = kit.CONIC_VERB;
  codes[PATH_VERBS.close] = kit.CLOSE_VERB;
  let i = start,
    verbs = 0,
    numbers = 0,
    weights = 0;
  // Count first, so the arrays are made once at their size.
  for (; i < v.length; ) {
    const count = RUN_ARGS[checkedInvariant(v[i], "required v[i]")] ?? -1;
    if (count < 0) break;
    if (count === 5) weights++;
    verbs++;
    numbers += count;
    i += 1 + count;
  }
  const end = i;
  const verbList = new Uint8Array(verbs);
  const pointList = new Float32Array(numbers - weights);
  const weightList = weights ? new Float32Array(weights) : undefined;
  let vi = 0,
    pi = 0,
    wi = 0;
  for (i = start; i < end; ) {
    const op = checkedInvariant(v[i++], "required v[i++]");
    const count = RUN_ARGS[op];
    const code = codes[op];
    if (count === undefined || code === undefined) throw new Error("Path run verb is missing");
    verbList[vi++] = code;
    if (count === 5) {
      pointList[pi++] = checkedInvariant(v[i], "required v[i]");
      pointList[pi++] = checkedInvariant(v[i + 1], "required v[i + 1]");
      pointList[pi++] = checkedInvariant(v[i + 2], "required v[i + 2]");
      pointList[pi++] = checkedInvariant(v[i + 3], "required v[i + 3]");
      if (!weightList) throw new Error("Path conic weight storage is missing");
      weightList[wi++] = checkedInvariant(v[i + 4], "required v[i + 4]");
    } else
      for (let k = 0; k < count; k++)
        pointList[pi++] = checkedInvariant(v[i + k], "required v[i + k]");
    i += count;
  }
  b.addVerbsPointsWeights(verbList, pointList, weightList);
  return end;
}

/** A CanvasKit rounded rect: the box, then each corner's x and y radius. */
function rrect(x: number, y: number, w: number, h: number, radii: CornerRadii): Float32Array {
  const [tl, tr, br, bl] = radii;
  return Float32Array.of(x, y, x + w, y + h, tl, tl, tr, tr, br, br, bl, bl);
}

/** Hand a CanvasKit object to a paint (which keeps its own reference) and
 *  drop ours. */
function owned<T extends { delete(): void }>(set: (value: T) => void, value: T | null): void {
  if (!value) return;
  set(value);
  value.delete();
}
