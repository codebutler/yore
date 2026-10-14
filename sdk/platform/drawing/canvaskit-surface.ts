// The drawing thread's own half: the CanvasKit surface a Painter draws on,
// in the thread that got the canvas (a Wren program's VM worker). CanvasKit
// loads lazily, once per thread, on the first surface; a program that never
// paints never pays for it.
//
// A frame begins on the first draw of a new frame number (the picture is
// cleared, the device scale applied) and ends at `flushSurfaces()`, which the
// thread calls when the work that drew it (an event handler) is done — so
// the surface only ever shows whole frames, and a display-paced surface
// commits exactly once per frame drawn.
//
// Theme colours are resolved here, at draw time, against the appearance the
// page last posted; a paint's CanvasKit object is cached per Paint value and
// the cache is dropped when the appearance changes.
//
// Worker-only in practice (it needs an OffscreenCanvas), but DOM-free.

import type {
  Canvas as KitCanvas,
  CanvasKit,
  Font as KitFont,
  Image as KitImage,
  ImageFilter,
  Paint as KitPaint,
  Path as KitPath,
  PathEffect as KitPathEffect,
  Shader as KitShader,
  Surface as KitSurfaceHandle,
  Typeface,
} from "../../../vendor/canvaskit/canvaskit.cjs";
import { CORE_FONT_FACES } from "../font-assets.ts";
import { halftoneInk } from "../../std/pixel.ts";
import type { DrawingAppearance, DrawingSurfaceSize } from "./thread.ts";
import {
  PATH_VERBS,
  registerSurface,
  replayPicture,
  type PictureCommand,
  unregisterSurface,
  type BlendModeName,
  type CornerRadii,
  type DrawingBackend,
  type DrawingSurface,
  type FilterSpec,
  type FontSpec,
  type PaintSpec,
  type PathEffectSpec,
  type PathSpec,
  type ShaderSpec,
  type TileModeName,
} from "./surfaces.ts";

/** Where this thread fetches CanvasKit and fonts from: the site's root URL
 *  (a Blob-shim worker has no base URL of its own). */
export interface DrawingAssets {
  readonly root: string;
  /** CanvasKit already compiled by the page (kit-module.ts): instantiated
   *  here instead of fetching and compiling it again. */
  readonly kitModule?: WebAssembly.Module;
  /** Where trace lines go (the page's frameDebug flag): the thread has no
   *  console the page sees, so its host forwards them. */
  readonly trace?: (line: string) => void;
  /** Draw this surface in software (thread.ts's DrawingSurfaceOptions). */
  readonly software?: boolean;
}

let tracing: ((line: string) => void) | null = null;
const trace = (line: string) => tracing?.(`${performance.now().toFixed(1)} ${line}`);

type CanvasKitInit = (opts: {
  locateFile(file: string): string;
  /** Emscripten's hook (the vendored build enables it, patches/memory.patch):
   *  instantiate the module ourselves and hand the instance back. */
  instantiateWasm?(
    imports: WebAssembly.Imports,
    receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void,
  ): object;
}) => Promise<CanvasKit>;

let kitPromise: Promise<CanvasKit> | null = null;
/** Milliseconds the first CanvasKit load took in this thread (measurements). */
export let kitLoadMs = 0;

/** CanvasKit for this thread, loaded once from under `assets.root` (or
 *  instantiated from the page's compiled module). */
export function loadDrawingKit(assets: DrawingAssets): Promise<CanvasKit> {
  kitPromise ??= (async () => {
    const started = performance.now();
    const base = new URL("vendor/canvaskit/", assets.root).href;
    // The loader is UMD (`canvaskit.cjs`): a module worker cannot import it,
    // so evaluate it with a CommonJS `module` of our own.
    const source = await (await fetch(`${base}canvaskit.cjs`)).text();
    const mod: { exports: unknown } = { exports: {} };
    new Function("module", "exports", source)(mod, mod.exports);
    const init = mod.exports as CanvasKitInit;
    const shared = assets.kitModule;
    const kit = await init({
      locateFile: (file) => `${base}${file}`,
      ...(shared
        ? {
            instantiateWasm: (imports, receive) => {
              void WebAssembly.instantiate(shared, imports).then((instance) =>
                receive(instance, shared),
              );
              return {};
            },
          }
        : {}),
    });
    kitLoadMs = performance.now() - started;
    trace(
      `worker: CanvasKit ready in ${kitLoadMs.toFixed(1)} ms (${shared ? "shared module" : "compiled here"})`,
    );
    return kit;
  })();
  return kitPromise;
}

/** Each kit's faces by path: a Typeface belongs to the kit that made it. */
const faces = new WeakMap<CanvasKit, Map<string, Promise<Typeface | null>>>();

/** The face a Font's name paints in (the desktop's UI face by default). */
function faceFor(kit: CanvasKit, assets: DrawingAssets, name: string): Promise<Typeface | null> {
  const face =
    name === "code" || name === "classic-mono" || name === "technical"
      ? CORE_FONT_FACES.krypton
      : name === "display"
        ? CORE_FONT_FACES.bitcount
        : CORE_FONT_FACES.vt323;
  let kitFaces = faces.get(kit);
  if (!kitFaces) faces.set(kit, (kitFaces = new Map()));
  let promise = kitFaces.get(face.path);
  if (!promise) {
    promise = (async () => {
      const bytes = await (await fetch(new URL(face.path, assets.root))).arrayBuffer();
      return kit.Typeface.MakeTypefaceFromData(bytes);
    })();
    kitFaces.set(face.path, promise);
  }
  return promise;
}

/** The three faces a Font's name maps to (UI, "code", "display"), loaded
 *  from under `assets.root` — what a KitSurface takes as its fonts. */
export async function loadFaces(
  kit: CanvasKit,
  assets: DrawingAssets,
): Promise<Map<string, Typeface | null>> {
  const fonts = new Map<string, Typeface | null>();
  for (const name of ["", "code", "display"]) fonts.set(name, await faceFor(kit, assets, name));
  return fonts;
}

function channel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value))) / 255;
}

/** Makes the CanvasKit surface for a size (device pixels): on the
 *  transferred OffscreenCanvas in the thread, a raster one in a test. */
export type SurfaceMaker = (width: number, height: number) => KitSurfaceHandle | null;

/** An OffscreenCanvas's surface: WebGL when the thread has it (and the
 *  surface is not a software one), else raster. */
export function offscreenSurfaces(
  kit: CanvasKit,
  canvas: OffscreenCanvas,
  software = false,
): SurfaceMaker {
  return (width, height) => {
    canvas.width = width;
    canvas.height = height;
    if (software) return kit.MakeSWCanvasSurface(canvas);
    return kit.MakeWebGLCanvasSurface(canvas) ?? kit.MakeSWCanvasSurface(canvas);
  };
}

export class KitSurface implements DrawingSurface, DrawingBackend {
  readonly #kit: CanvasKit;
  readonly #makeSurface: SurfaceMaker;
  readonly #fonts = new Map<string, Typeface | null>();
  /** CanvasKit paints by their spec's text (most recently used last), and
   *  each spec object's text, so a reused Paint skips the encoding. */
  readonly #paints = new Map<string, KitPaint>();
  readonly #paintKeys = new WeakMap<PaintSpec, string>();
  /** CanvasKit paths by their (frozen) spec. */
  readonly #paths = new Map<PathSpec, KitPath>();
  /** Decoded pictures by their bytes (one Bitmap, one object). */
  readonly #images = new Map<Uint8Array, KitImage | null>();
  readonly #kitFonts = new Map<string, KitFont>();
  #surface: KitSurfaceHandle;
  #size: DrawingSurfaceSize;
  #appearance: DrawingAppearance;
  #frame = 0;
  #presented = 0;
  #dirty = false;
  #depth = 0;

  constructor(
    kit: CanvasKit,
    makeSurface: SurfaceMaker,
    size: DrawingSurfaceSize,
    appearance: DrawingAppearance,
    fonts: ReadonlyMap<string, Typeface | null>,
  ) {
    this.#kit = kit;
    this.#makeSurface = makeSurface;
    this.#size = size;
    this.#appearance = appearance;
    for (const [k, v] of fonts) this.#fonts.set(k, v);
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

  /** The surface's current pixels (tests). */
  snapshot(): Uint8Array | null {
    const image = this.#surface.makeImageSnapshot();
    try {
      const pixels = image.readPixels(0, 0, {
        width: image.width(),
        height: image.height(),
        colorType: this.#kit.ColorType.RGBA_8888,
        alphaType: this.#kit.AlphaType.Unpremul,
        colorSpace: this.#kit.ColorSpace.SRGB,
      });
      return pixels instanceof Uint8Array ? pixels : null;
    } finally {
      image.delete();
    }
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
    this.#size = size;
    this.#surface.delete();
    this.#surface = this.#make();
    // The next frame starts from nothing on the new surface.
    this.#frame = this.#presented;
  }

  appearance(appearance: DrawingAppearance): void {
    this.#appearance = appearance;
    this.#dropPaints();
  }

  dispose(): void {
    this.#dropPaints();
    for (const p of this.#paths.values()) p.delete();
    this.#paths.clear();
    for (const i of this.#images.values()) i?.delete();
    this.#images.clear();
    for (const f of this.#kitFonts.values()) f.delete();
    this.#kitFonts.clear();
    this.#surface.delete();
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

  #path(spec: PathSpec): KitPath {
    const had = this.#paths.get(spec);
    if (had) return had;
    const path = this.#buildPath(spec);
    this.#paths.set(spec, path);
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
        const out = kit.Path.MakeFromOp(a, b, kit.PathOp[OPS[spec.op]]) ?? new kit.Path();
        out.setFillType(fill);
        return out;
      } finally {
        a.delete();
        b.delete();
      }
    }
    const b = new kit.PathBuilder();
    try {
      b.setFillType(fill);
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
      return b.detach();
    } finally {
      b.delete();
    }
  }

  #dropPaints(): void {
    for (const p of this.#paints.values()) p.delete();
    this.#paints.clear();
  }

  #font(spec: FontSpec | null): KitFont {
    const name = spec?.name ?? "";
    const size = spec?.size ?? 14;
    const key = `${name}|${size}|${spec?.bold ? 1 : 0}|${spec?.italic ? 1 : 0}`;
    let font = this.#kitFonts.get(key);
    if (!font) {
      font = new this.#kit.Font(this.#fonts.get(fontKey(name)) ?? null, size);
      if (spec?.bold) font.setEmbolden(true);
      if (spec?.italic) font.setSkewX(-0.2);
      this.#kitFonts.set(key, font);
    }
    return font;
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

  drawPath(path: PathSpec, paint: PaintSpec): void {
    this.#c.drawPath(this.#path(path), this.#paint(paint));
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
  ): void {
    const image = this.#image(bytes);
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

  #image(bytes: Uint8Array): KitImage | null {
    if (this.#images.has(bytes)) {
      const had = this.#images.get(bytes)!;
      this.#images.delete(bytes);
      this.#images.set(bytes, had);
      return had;
    }
    const image = this.#kit.MakeImageFromEncoded(bytes);
    this.#images.set(bytes, image);
    if (this.#images.size > IMAGE_CACHE) {
      const [oldest, gone] = this.#images.entries().next().value!;
      this.#images.delete(oldest);
      gone?.delete();
    }
    return image;
  }

  drawText(text: string, x: number, y: number, paint: PaintSpec, font: FontSpec | null): void {
    this.#c.drawText(text, x, y, this.#paint(paint), this.#font(font));
  }

  textAscent(font: FontSpec | null): number {
    return -this.#font(font).getMetrics().ascent;
  }

  measureText(text: string, font: FontSpec | null): number {
    const f = this.#font(font);
    const ids = f.getGlyphIDs(text);
    let width = 0;
    for (const w of f.getGlyphWidths(ids)) width += w;
    return width;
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

  clipPath(path: PathSpec, subtract: boolean): void {
    const kit = this.#kit;
    this.#c.clipPath(
      this.#path(path),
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

function fontKey(name: string): string {
  return name === "code" || name === "classic-mono" || name === "technical"
    ? "code"
    : name === "display"
      ? "display"
      : "";
}

const surfaces = new Map<number, KitSurface>();

/** A canvas the page handed over: load CanvasKit (once) and the UI face,
 *  then register the surface its painters name. */
export async function attachSurface(
  id: number,
  canvas: OffscreenCanvas,
  size: DrawingSurfaceSize,
  appearance: DrawingAppearance,
  assets: DrawingAssets,
): Promise<void> {
  if (assets.trace) tracing = assets.trace;
  const attachStarted = performance.now();
  const kit = await loadDrawingKit(assets);
  // The faces a Font's name maps to, loaded before the first frame.
  const fonts = await loadFaces(kit, assets);
  const surface = new KitSurface(
    kit,
    offscreenSurfaces(kit, canvas, assets.software),
    size,
    appearance,
    fonts,
  );
  surfaces.set(id, surface);
  registerSurface(id, surface);
  trace(
    `worker: surface ${id} attached in ${(performance.now() - attachStarted).toFixed(1)} ms (${size.width}x${size.height}@${size.density})`,
  );
}

export function resizeSurface(id: number, size: DrawingSurfaceSize): void {
  surfaces.get(id)?.resize(size);
}

export function setSurfaceAppearance(id: number, appearance: DrawingAppearance): void {
  surfaces.get(id)?.appearance(appearance);
}

/** Draw a whole picture as one frame of a surface (a Shape's
 *  drawing) and show it. True when it drew. */
export function drawPicture(
  id: number,
  frame: number,
  picture: readonly PictureCommand[],
): boolean {
  const surface = surfaces.get(id);
  if (!surface) return false;
  replayPicture(surface.begin(frame), picture);
  return surface.flush();
}

export function detachSurface(id: number): void {
  const surface = surfaces.get(id);
  if (!surface) return;
  surfaces.delete(id);
  unregisterSurface(id);
  surface.dispose();
}

/** End the frames drawn since the last call: the ids of the surfaces that
 *  showed a new one. */
export function flushSurfaces(): number[] {
  const out: number[] = [];
  const started = tracing ? performance.now() : 0;
  for (const [id, surface] of surfaces) if (surface.flush()) out.push(id);
  if (tracing && out.length)
    trace(`worker: flushed ${out.join(",")} in ${(performance.now() - started).toFixed(2)} ms`);
  return out;
}
