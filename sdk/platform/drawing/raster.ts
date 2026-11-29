// Pictures of recorded frames: a frame's PainterCommands (a RecordingSurface's
// output) drawn to RGBA pixels with CanvasKit, PNG encode and decode, and a
// pixel diff — what a test's picture snapshot compares.
//
// On the page the work runs in a module worker that owns its own CanvasKit
// (raster-worker.ts; .claude/rules/workers.md): this is the thin async client.
// It starts the worker on first use, transfers pixels and bytes, and when the
// worker dies rejects everything in flight and starts a fresh one for the next
// request. Without a page worker host CanvasKit runs in-process instead,
// loaded from the vendored files on disk. Both paths draw through raster-core.ts.

import { promiseFrom } from "../../std/promise.ts";
import type { CanvasKit, Typeface } from "../../../vendor/canvaskit/canvaskit.cjs";
import { createModuleWorker, hasModuleWorkerFactory } from "../make-worker.ts";
import type { RasterImage, RasterSize } from "./raster-core.ts";
import type { RasterRequest, RasterResponse } from "./raster-worker.ts";
import type { PainterCommand } from "./recording-surface.ts";
import { kitModule } from "./kit-module.ts";
import { loadOnceUntilFailure } from "./load-once.ts";
import { comparePixels, type PixelDiff } from "./image-diff.ts";

export type { RasterImage, RasterSize } from "./raster-core.ts";
export { diffImages, type PixelDiff } from "./image-diff.ts";

/** Draws recorded frames and reads and writes PNGs. */
export interface Rasterizer {
  /** The frame's pixels at `size` (CSS pixels, density 1), theme colours in `scheme`. */
  rasterize(
    commands: readonly PainterCommand[],
    size: RasterSize,
    scheme: "light" | "dark",
  ): Promise<RasterImage>;
  /** The image as PNG bytes. */
  encodePng(image: RasterImage): Promise<Uint8Array>;
  /** The pixels of PNG bytes. */
  decodePng(png: Uint8Array): Promise<RasterImage>;
  /** Where two images differ, and the changed areas; null when their sizes
   *  differ. On the page the pixels are walked in the worker (the images
   *  are copied there, not transferred: the caller keeps them). */
  diff(a: RasterImage, b: RasterImage): Promise<PixelDiff | null>;
  /** Stops the worker (or frees nothing, in-process); requests in flight reject. */
  dispose(): void;
}

/** The site's root URL: CanvasKit and the fonts load from under it. */
const SITE_ROOT = new URL("../../../", import.meta.url).href;

/** How long a request may wait for the raster worker's answer before the
 *  worker is taken for hung: well under a test's default 5 s limit, so the
 *  test that met the hang fails on its own and the next one gets a fresh
 *  worker. A cold start (CanvasKit and the faces) takes well under a second. */
export const RASTER_REQUEST_TIMEOUT_MS = 3000;

/** How a worker rasterizer is built (tests give their own worker). */
export interface RasterizerOptions {
  /** How long a request waits for an answer (default RASTER_REQUEST_TIMEOUT_MS). */
  readonly timeoutMs?: number;
  /** Starts the worker (a test's stand-in); given, the worker path is used
   *  even without a document, and no compiled CanvasKit is sent to it. */
  readonly spawnWorker?: () => Worker;
}

/** A rasterizer: a module worker when a page host bound one, otherwise
 * CanvasKit in-process. Tests may supply a worker directly. */
export function createRasterizer(options: RasterizerOptions = {}): Rasterizer {
  return options.spawnWorker || hasModuleWorkerFactory()
    ? workerRasterizer(options)
    : inProcessRasterizer();
}

type Result = Extract<RasterResponse, { result: unknown }>["result"];
type Pending = {
  resolve(value: Result): void;
  reject(error: Error): void;
  readonly timer: ReturnType<typeof setTimeout>;
};
type Job = Exclude<RasterRequest, { op: "init" }>;
/** A request without its id (the client numbers it). */
type JobBody = Job extends infer J ? (J extends Job ? Omit<J, "id"> : never) : never;

function workerRasterizer(options: RasterizerOptions): Rasterizer {
  const timeoutMs = options.timeoutMs ?? RASTER_REQUEST_TIMEOUT_MS;
  const start =
    options.spawnWorker ??
    (() => createModuleWorker(new URL("./raster-worker.ts", import.meta.url)));
  let worker: Worker | null = null;
  const pending = new Map<number, Pending>();
  let nextId = 0;

  const failAll = (message: string) => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
    pending.clear();
  };

  /** Stops the worker and rejects everything in flight; the next request
   *  starts a fresh one. */
  const reset = (message: string) => {
    failAll(message);
    worker?.terminate();
    worker = null;
  };

  const spawn = (): Worker => {
    const w = start();
    w.onmessage = ({ data }: MessageEvent<RasterResponse>) => {
      const p = pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      clearTimeout(p.timer);
      if ("error" in data) p.reject(new Error(data.error));
      else p.resolve(data.result);
    };
    w.onerror = (event) => {
      event.preventDefault();
      failAll(event.message || "The raster worker stopped.");
      w.terminate();
      if (worker === w) worker = null;
    };
    // The page's compiled CanvasKit goes to the page's own worker only (a
    // given worker is a test's, and needs none).
    const module = options.spawnWorker ? null : kitModule(SITE_ROOT);
    const init: RasterRequest = {
      op: "init",
      root: SITE_ROOT,
      ...(module ? { kitModule: module } : {}),
    };
    w.postMessage(init);
    return w;
  };

  const request = (body: JobBody, transfer: Transferable[] = []) =>
    new Promise<Result>((resolve, reject) => {
      const w = (worker ??= spawn());
      const id = ++nextId;
      // A worker that never answers (a load that never settles) would hold
      // every later frame and snapshot: past the bound it is stopped, and
      // everything waiting on it fails with why.
      const timer = setTimeout(() => {
        if (!pending.has(id) || worker !== w) return;
        reset(
          `The raster worker did not answer within ${String(timeoutMs)} ms; it was stopped, and the next picture starts a fresh one.`,
        );
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      w.postMessage({ ...body, id }, transfer);
    });

  return {
    async rasterize(commands, size, scheme) {
      return (await request({ op: "rasterize", commands, size, scheme })) as RasterImage;
    },
    async encodePng(image) {
      return (await request({ op: "encode", image })) as Uint8Array;
    },
    async decodePng(png) {
      return (await request({ op: "decode", png })) as RasterImage;
    },
    async diff(a, b) {
      return (await request({ op: "diff", a, b })) as PixelDiff | null;
    },
    dispose() {
      reset("The rasterizer was disposed.");
    },
  };
}

interface InProcessKit {
  readonly kit: CanvasKit;
  readonly fonts: Map<string, Typeface | null>;
}

/** CanvasKit and the UI faces in this thread, read from the files on disk
 *  (Bun or an isolated worker with no page worker host); a failed load is
 *  tried again. */
const loadInProcess = loadOnceUntilFailure(async (): Promise<InProcessKit> => {
  const [{ default: init }, { loadFaces }] = await Promise.all([
    import("../../../vendor/canvaskit/canvaskit.cjs"),
    import("./canvaskit-surface.ts"),
  ]);
  const kit = await init({
    // The emscripten loader reads a file path here, not a URL.
    locateFile: (name: string) =>
      decodeURIComponent(new URL(`vendor/canvaskit/${name}`, SITE_ROOT).pathname),
  });
  return { kit, fonts: await loadFaces(kit, { root: SITE_ROOT }) };
});

function inProcessRasterizer(): Rasterizer {
  const core = import("./raster-core.ts");
  return {
    async rasterize(commands, size, scheme) {
      const [{ kit, fonts }, { rasterizeWith }] = await Promise.all([loadInProcess(), core]);
      return rasterizeWith(kit, fonts, commands, size, scheme);
    },
    async encodePng(image) {
      const [{ kit }, { encodePngWith }] = await Promise.all([loadInProcess(), core]);
      return encodePngWith(kit, image);
    },
    async decodePng(png) {
      const [{ kit }, { decodePngWith }] = await Promise.all([loadInProcess(), core]);
      return decodePngWith(kit, png);
    },
    diff(a, b) {
      return promiseFrom(() => {
        return comparePixels(a, b);
      });
    },
    dispose() {},
  };
}
