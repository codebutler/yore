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
// Workers use CanvasKit for direct drawing or for synchronous font metrics
// while recording command frames. Presentation pixels stay renderer-owned.

import { SkiaDrawingSurface, type SurfaceMaker } from "./skia-surface.ts";
import type {
  Canvas as KitCanvas,
  CanvasKit,
  Font as KitFont,
  Paint as KitPaint,
  Typeface,
} from "../../../vendor/canvaskit/canvaskit.cjs";
import { CORE_FONT_FACES } from "../font-assets.ts";
import { CommandSurface } from "./command-surface.ts";
import type { DrawingAppearance, DrawingSurfaceSize, DrawingPicture } from "./thread.ts";
import {
  registerSurface,
  replayPicture,
  unregisterSurface,
  type PictureCommand,
  type FontSpec,
  type PixelsSpec,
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
    // so evaluate it with a CommonJS `module` of our own — and with no
    // `process`. Emscripten's glue takes its Node branch wherever it sees a
    // Node-shaped `process` (Bun, so the native host's workers, has one)
    // and calls `require("fs")`, which a Function body does not have: the
    // surface never attached and every Painter was told its canvas "is not
    // drawn here". Without it the glue reads no files of its own; the wasm
    // is fetched below, the same way on every host.
    const source = await (await fetch(`${base}canvaskit.cjs`)).text();
    const mod: { exports: unknown } = { exports: {} };
    // Evaluate only the pinned UMD loader with its explicit CommonJS scope.
    // oxlint-disable-next-line typescript/no-implied-eval
    const evaluate = new Function("module", "exports", "process", source) as (
      module: { exports: unknown },
      exports: unknown,
      process: undefined,
    ) => void;
    evaluate(mod, mod.exports, undefined);
    const init = mod.exports as CanvasKitInit;
    const shared = assets.kitModule;
    // Emscripten never settles init when instantiateWasm fails, so a failure
    // rejects the load from here (on success `failure` simply never settles).
    let failed: (error: unknown) => void = () => {};
    const failure = new Promise<never>((_, reject) => {
      failed = reject;
    });
    const kit = await Promise.race([
      init({
        locateFile: (file) => `${base}${file}`,
        instantiateWasm: (imports, receive) => {
          const instantiated = shared
            ? WebAssembly.instantiate(shared, imports).then((instance) => ({
                instance,
                module: shared,
              }))
            : WebAssembly.instantiateStreaming(fetch(`${base}canvaskit.wasm`), imports);
          instantiated.then(({ instance, module }) => {
            receive(instance, module);
          }, failed);
          return {};
        },
      }),
      failure,
    ]);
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
  if (!kitFaces) {
    kitFaces = new Map();
    faces.set(kit, kitFaces);
  }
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

export class KitSurface extends SkiaDrawingSurface {
  readonly #disposeFonts: () => void;
  constructor(
    kit: CanvasKit,
    make: SurfaceMaker,
    size: DrawingSurfaceSize,
    appearance: DrawingAppearance,
    faces: ReadonlyMap<string, Typeface | null>,
  ) {
    const fonts = new Map<string, KitFont>();
    const font = (spec: FontSpec | null) => {
      const key = JSON.stringify(spec);
      let value = fonts.get(key);
      if (!value) {
        value = new kit.Font(faces.get(fontKey(spec?.name ?? "")) ?? null, spec?.size ?? 14);
        if (spec?.bold) value.setEmbolden(true);
        if (spec?.italic) value.setSkewX(-0.2);
        fonts.set(key, value);
      }
      return value;
    };
    super(kit, make, size, appearance, {
      draw: (canvas, text, x, y, paint, spec) => {
        (canvas as KitCanvas).drawText(text, x, y, paint as KitPaint, font(spec));
      },
      measure: (text, spec) => {
        const f = font(spec);
        return f.getGlyphWidths(f.getGlyphIDs(text)).reduce((sum, width) => sum + width, 0);
      },
      ascent: (spec) => -font(spec).getMetrics().ascent,
    });
    this.#disposeFonts = () => {
      for (const f of fonts.values()) f.delete();
      fonts.clear();
    };
  }
  override dispose(): void {
    super.dispose();
    this.#disposeFonts();
  }
}

function fontKey(name: string): string {
  return name === "code" || name === "classic-mono" || name === "technical"
    ? "code"
    : name === "display"
      ? "display"
      : "";
}

const surfaces = new Map<number, KitSurface | CommandSurface>();
/** Surfaces whose renderer composites them from snapshots (a browser Skia
 *  lease): how each sends the renderer the frame it just showed. */
const publishers = new Map<number, () => void>();
/** How to read each surface's pixels: its own, or (a surface that streams
 *  its pictures to a renderer) its last picture drawn again in raster. */
const readers = new Map<number, () => PixelsSpec | null>();

/** A canvas the page handed over: load CanvasKit (once) and the UI face,
 *  then register the surface its painters name. */
export async function attachSurface(
  id: number,
  canvas: OffscreenCanvas | null,
  size: DrawingSurfaceSize,
  appearance: DrawingAppearance,
  assets: DrawingAssets,
  present: (picture: DrawingPicture) => void,
  /** Send the renderer the frame the canvas shows (`workerFramePublisher`),
   *  when it reads the canvas's pixels rather than showing the canvas. */
  publish: (() => void) | null = null,
): Promise<void> {
  if (assets.trace) tracing = assets.trace;
  const attachStarted = performance.now();
  const kit = await loadDrawingKit(assets);
  // The faces a Font's name maps to, loaded before the first frame.
  const fonts = await loadFaces(kit, assets);
  const surface = canvas
    ? new KitSurface(kit, offscreenSurfaces(kit, canvas, assets.software), size, appearance, fonts)
    : new CommandSurface(
        size,
        appearance,
        new KitSurface(
          kit,
          (w, h) => kit.MakeSurface(w, h),
          { width: 1, height: 1, density: 1 },
          appearance,
          fonts,
        ),
        present,
      );
  surfaces.set(id, surface);
  readers.set(
    id,
    surface instanceof KitSurface
      ? () => surface.pixels()
      : () => {
          const last = surface.lastPicture;
          const size = last?.size ?? surface.sizeValue;
          const raster = new KitSurface(
            kit,
            (w, h) => kit.MakeSurface(w, h),
            size,
            last?.appearance ?? appearance,
            fonts,
          );
          try {
            replayPicture(raster.begin(1), last?.picture ?? []);
            raster.flush();
            return raster.pixels();
          } finally {
            raster.dispose();
          }
        },
  );
  if (publish) publishers.set(id, publish);
  registerSurface(id, surface);
  trace(
    `worker: surface ${String(id)} attached in ${(performance.now() - attachStarted).toFixed(1)} ms (${String(size.width)}x${String(size.height)}@${String(size.density)})`,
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
  if (!surface.flush()) return false;
  publishers.get(id)?.();
  return true;
}

/** What a surface shows now (straight RGBA), or null for one not held here. */
export function readSurface(id: number): PixelsSpec | null {
  return readers.get(id)?.() ?? null;
}

export function detachSurface(id: number): void {
  const surface = surfaces.get(id);
  if (!surface) return;
  surfaces.delete(id);
  readers.delete(id);
  publishers.delete(id);
  unregisterSurface(id);
  surface.dispose();
}

/** End the frames drawn since the last call: the ids of the surfaces that
 *  showed a new one. */
export function flushSurfaces(): number[] {
  const out: number[] = [];
  const started = tracing ? performance.now() : 0;
  for (const [id, surface] of surfaces)
    if (surface.flush()) {
      publishers.get(id)?.();
      out.push(id);
    }
  if (tracing && out.length)
    trace(`worker: flushed ${out.join(",")} in ${(performance.now() - started).toFixed(2)} ms`);
  return out;
}
