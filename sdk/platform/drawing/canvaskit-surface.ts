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
  Paint as KitPaint,
  Surface as KitSurfaceHandle,
  Typeface,
} from "../../../vendor/canvaskit/canvaskit.cjs";
import { CORE_FONT_FACES } from "../font-assets.ts";
import type { DrawingAppearance, DrawingSurfaceSize } from "./thread.ts";
import {
  registerSurface,
  unregisterSurface,
  type DrawingBackend,
  type DrawingSurface,
  type FontSpec,
  type PaintSpec,
} from "./surfaces.ts";

/** Where this thread fetches CanvasKit and fonts from: the site's root URL
 *  (a Blob-shim worker has no base URL of its own). */
export interface DrawingAssets {
  readonly root: string;
  /** Where trace lines go (the page's frameDebug flag): the thread has no
   *  console the page sees, so its host forwards them. */
  readonly trace?: (line: string) => void;
}

let tracing: ((line: string) => void) | null = null;
const trace = (line: string) => tracing?.(`${performance.now().toFixed(1)} ${line}`);

type CanvasKitInit = (opts: { locateFile(file: string): string }) => Promise<CanvasKit>;

let kitPromise: Promise<CanvasKit> | null = null;
/** Milliseconds the first CanvasKit load took in this thread (measurements). */
export let kitLoadMs = 0;

function loadKit(assets: DrawingAssets): Promise<CanvasKit> {
  kitPromise ??= (async () => {
    const started = performance.now();
    const base = new URL("vendor/canvaskit/", assets.root).href;
    // The loader is UMD (`canvaskit.cjs`): a module worker cannot import it,
    // so evaluate it with a CommonJS `module` of our own.
    const source = await (await fetch(`${base}canvaskit.cjs`)).text();
    const mod: { exports: unknown } = { exports: {} };
    new Function("module", "exports", source)(mod, mod.exports);
    const init = mod.exports as CanvasKitInit;
    const kit = await init({ locateFile: (file) => `${base}${file}` });
    kitLoadMs = performance.now() - started;
    trace(`worker: CanvasKit ready in ${kitLoadMs.toFixed(1)} ms`);
    return kit;
  })();
  return kitPromise;
}

const faces = new Map<string, Promise<Typeface | null>>();

/** The face a Font's name paints in (the desktop's UI face by default). */
function faceFor(kit: CanvasKit, assets: DrawingAssets, name: string): Promise<Typeface | null> {
  const face =
    name === "code" || name === "classic-mono" || name === "technical"
      ? CORE_FONT_FACES.krypton
      : name === "display"
        ? CORE_FONT_FACES.bitcount
        : CORE_FONT_FACES.vt323;
  let promise = faces.get(face.path);
  if (!promise) {
    promise = (async () => {
      const bytes = await (await fetch(new URL(face.path, assets.root))).arrayBuffer();
      return kit.Typeface.MakeTypefaceFromData(bytes);
    })();
    faces.set(face.path, promise);
  }
  return promise;
}

function channel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value))) / 255;
}

/** Makes the CanvasKit surface for a size (device pixels): on the
 *  transferred OffscreenCanvas in the thread, a raster one in a test. */
export type SurfaceMaker = (width: number, height: number) => KitSurfaceHandle | null;

/** An OffscreenCanvas's surface: WebGL when the thread has it, else raster. */
export function offscreenSurfaces(kit: CanvasKit, canvas: OffscreenCanvas): SurfaceMaker {
  return (width, height) => {
    canvas.width = width;
    canvas.height = height;
    return kit.MakeWebGLCanvasSurface(canvas) ?? kit.MakeSWCanvasSurface(canvas);
  };
}

export class KitSurface implements DrawingSurface, DrawingBackend {
  readonly #kit: CanvasKit;
  readonly #makeSurface: SurfaceMaker;
  readonly #fonts = new Map<string, Typeface | null>();
  readonly #paints = new Map<PaintSpec, KitPaint>();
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
    const had = this.#paints.get(spec);
    if (had) return had;
    const kit = this.#kit;
    const p = new kit.Paint();
    p.setColor(this.#color(spec.color, spec.alpha));
    p.setAntiAlias(spec.antialias);
    p.setStyle(spec.mode === "stroke" ? kit.PaintStyle.Stroke : kit.PaintStyle.Fill);
    p.setStrokeWidth(spec.strokeWidth);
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
    this.#paints.set(spec, p);
    if (this.#paints.size > PAINT_CACHE) {
      const [oldest, paint] = this.#paints.entries().next().value!;
      this.#paints.delete(oldest);
      paint.delete();
    }
    return p;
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

  drawText(text: string, x: number, y: number, paint: PaintSpec, font: FontSpec | null): void {
    this.#c.drawText(text, x, y, this.#paint(paint), this.#font(font));
  }

  save(): void {
    this.#c.save();
    this.#depth++;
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
  const kit = await loadKit(assets);
  // The three faces a Font's name maps to, loaded before the first frame.
  const fonts = new Map<string, Typeface | null>();
  for (const name of ["", "code", "display"]) fonts.set(name, await faceFor(kit, assets, name));
  const surface = new KitSurface(kit, offscreenSurfaces(kit, canvas), size, appearance, fonts);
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
