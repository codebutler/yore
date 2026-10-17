// Renderer-owned realization of the closed Painter vocabulary, shared by
// transferred worker surfaces and command-stream presentation surfaces.
import type {
  SkiaApi as CanvasKit,
  SkiaCanvas as KitCanvas,
  SkiaImage as KitImage,
  SkiaImageFilter as ImageFilter,
  SkiaPaint as KitPaint,
  SkiaPath as KitPath,
  SkiaPathEffect as KitPathEffect,
  SkiaShader as KitShader,
  SkiaSurface as KitSurfaceHandle,
} from "../renderer/skia-api.ts";
import { halftoneInk } from "../../std/pixel.ts";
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
function channel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value))) / 255;
}
export class SkiaDrawingSurface implements DrawingSurface, DrawingBackend {
  readonly #kit: CanvasKit;
  readonly #makeSurface: SurfaceMaker;

  /** CanvasKit paints by their spec's text (most recently used last), and
   *  each spec object's text, so a reused Paint skips the encoding. */
  readonly #paints = new Map<string, KitPaint>();
  readonly #paintKeys = new WeakMap<PaintSpec, string>();
  /** Direct drawing keeps object identity; streams supply producer-scoped keys. */
  readonly #paths = new Map<PathSpec | string, KitPath>();
  readonly #images = new Map<Uint8Array | string, KitImage | null>();
  #surface: KitSurfaceHandle;
  #size: DrawingSurfaceSize;
  #appearance: DrawingAppearance;
  #appearanceKey: string;
  #frame = 0;
  #presented = 0;
  #dirty = false;
  #depth = 0;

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
    return this.#surface.getCanvas();
  }

  // ── DrawingSurface ─────────────────────────────────────────────────────

  begin(frame: number): DrawingBackend {
    if (frame <= this.#presented)
      throw new Error(
        "Painter: this painter's frame has ended; draw in the Paint event it came with.",
      );
    if (frame !== this.#frame) {
      this.#frame = frame;
      const c = this.#c;
      c.restoreToCount(1);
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
  }

  dispose(): void {
    this.#dropPaints();
    for (const p of this.#paths.values()) p.delete();
    this.#paths.clear();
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
    const hex = (
      halves.length === 2 && this.#appearance.colorScheme === "dark" ? halves[1] : halves[0]
    )!;
    const body = hex.replace(/^#/, "");
    const n = Number.parseInt(body.length === 3 ? [...body].map((d) => d + d).join("") : body, 16);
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
      const [oldest, paint] = this.#paints.entries().next().value!;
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
        for (let k = 0; k < 4; k++) bytes[i + k] = Math.round(c[k]! * 255);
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
    const make = spec.only ? kit.ImageFilter.MakeDropShadowOnly : kit.ImageFilter.MakeDropShadow;
    return make(spec.dx, spec.dy, spec.sigma, spec.sigma, this.#color(spec.color), null);
  }

  #path(spec: PathSpec, key: PathSpec | string = spec): KitPath {
    const had = this.#paths.get(key);
    if (had) {
      this.#paths.delete(key);
      this.#paths.set(key, had);
      return had;
    }
    const path = this.#buildPath(spec);
    this.#paths.set(key, path);
    if (this.#paths.size > PATH_CACHE) {
      const [oldest, gone] = this.#paths.entries().next().value!;
      this.#paths.delete(oldest);
      gone.delete();
    }
    return path;
  }

  #buildPath(spec: PathSpec): KitPath {
    const kit = this.#kit;
    const fill = spec.fill === "evenOdd" ? kit.FillType.EvenOdd : kit.FillType.Winding;
    if (spec.kind === "op") {
      const a = this.#buildPath(spec.a);
      const b = this.#buildPath(spec.b);
      try {
        const out = kit.Path.MakeFromOp(a, b, kit.PathOp[OPS[spec.op]]);
        if (out) {
          out.setFillType(fill);
          return out;
        }
        return this.#buildPath({ kind: "verbs", verbs: [], fill: spec.fill });
      } finally {
        a.delete();
        b.delete();
      }
    }
    const b = new kit.PathBuilder();
    try {
      const v = spec.verbs;
      for (let i = 0; i < v.length; ) {
        const op = v[i++];
        const n = (count: number) => {
          const args = v.slice(i, i + count) as number[];
          i += count;
          return args;
        };
        switch (op) {
          case PATH_VERBS.moveTo: {
            const [x, y] = n(2);
            b.moveTo(x!, y!);
            break;
          }
          case PATH_VERBS.lineTo: {
            const [x, y] = n(2);
            b.lineTo(x!, y!);
            break;
          }
          case PATH_VERBS.quadTo: {
            const [x1, y1, x, y] = n(4);
            b.quadTo(x1!, y1!, x!, y!);
            break;
          }
          case PATH_VERBS.cubicTo: {
            const [x1, y1, x2, y2, x, y] = n(6);
            b.cubicTo(x1!, y1!, x2!, y2!, x!, y!);
            break;
          }
          case PATH_VERBS.conicTo: {
            const [x1, y1, x, y, w] = n(5);
            b.conicTo(x1!, y1!, x!, y!, w!);
            break;
          }
          case PATH_VERBS.close:
            b.close();
            break;
          case PATH_VERBS.arcTo: {
            const [x1, y1, x2, y2, r] = n(5);
            b.arcToTangent(x1!, y1!, x2!, y2!, r!);
            break;
          }
          case PATH_VERBS.addRect: {
            const [x, y, w, h] = n(4);
            b.addRect(kit.XYWHRect(x!, y!, w!, h!));
            break;
          }
          case PATH_VERBS.addOval: {
            const [x, y, w, h] = n(4);
            b.addOval(kit.XYWHRect(x!, y!, w!, h!));
            break;
          }
          case PATH_VERBS.addCircle: {
            const [x, y, r] = n(3);
            b.addCircle(x!, y!, r!);
            break;
          }
          case PATH_VERBS.addRRect: {
            const [x, y, w, h, tl, tr, br, bl] = n(8);
            b.addRRect(rrect(x!, y!, w!, h!, [tl!, tr!, br!, bl!]));
            break;
          }
          case PATH_VERBS.arc: {
            const [x, y, w, h, start, sweep] = n(6);
            b.addArc(kit.XYWHRect(x!, y!, w!, h!), start!, sweep!);
            break;
          }
          default:
            throw new Error(`Path: unknown verb ${op}`);
        }
      }
      const path = b.detach();
      path.setFillType(fill);
      return path;
    } finally {
      b.delete();
    }
  }

  #dropPaints(): void {
    for (const p of this.#paints.values()) p.delete();
    this.#paints.clear();
  }

  // ── DrawingBackend ─────────────────────────────────────────────────────

  clear(color: string | null): void {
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
      throw new Error(`Painter: ${w}×${h} pixels need ${w * h * 4} bytes, not ${data.length}`);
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
    if (this.#images.has(key)) {
      const had = this.#images.get(key)!;
      this.#images.delete(key);
      this.#images.set(key, had);
      return had;
    }
    const image = this.#kit.MakeImageFromEncoded(bytes);
    this.#images.set(key, image);
    if (this.#images.size > IMAGE_CACHE) {
      const [oldest, gone] = this.#images.entries().next().value!;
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
    this.#depth++;
  }

  saveLayer(paint: PaintSpec | null): void {
    if (paint) this.#c.saveLayer(this.#paint(paint));
    else this.#c.saveLayer();
    this.#depth++;
  }

  skew(sx: number, sy: number): void {
    this.#c.skew(sx, sy);
  }

  concat(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.#c.concat([a, c, e, b, d, f, 0, 0, 1]);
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
    this.#depth--;
  }

  translate(dx: number, dy: number): void {
    this.#c.translate(dx, dy);
  }

  rotate(degrees: number): void {
    this.#c.rotate(degrees, 0, 0);
  }

  scale(sx: number, sy: number): void {
    this.#c.scale(sx, sy);
  }
}

const PAINT_CACHE = 256;
const PATH_CACHE = 256;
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
