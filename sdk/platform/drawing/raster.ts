// Pictures of recorded frames: a frame's PainterCommands (a RecordingSurface's
// output) drawn to RGBA pixels with CanvasKit, PNG encode and decode, and a
// pixel diff — what a test's picture snapshot compares.
//
// On the page the work runs in a module worker that owns its own CanvasKit
// (raster-worker.ts; .claude/rules/workers.md): this is the thin async client.
// It starts the worker on first use, transfers pixels and bytes, and when the
// worker dies rejects everything in flight and starts a fresh one for the next
// request. Under bun (no document) CanvasKit runs in-process instead, loaded
// from the vendored files on disk. Both paths draw through raster-core.ts.

import type { CanvasKit, Typeface } from "../../../vendor/canvaskit/canvaskit.cjs";
import { createModuleWorker } from "../make-worker.ts";
import type { RasterImage, RasterSize } from "./raster-core.ts";
import type { RasterRequest, RasterResponse } from "./raster-worker.ts";
import type { PainterCommand } from "./recording-surface.ts";
import { kitModule } from "./kit-module.ts";

export type { RasterImage, RasterSize } from "./raster-core.ts";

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
  /** Stops the worker (or frees nothing, in-process); requests in flight reject. */
  dispose(): void;
}

/** The site's root URL: CanvasKit and the fonts load from under it. */
const SITE_ROOT = new URL("../../../", import.meta.url).href;

/** A rasterizer: a module worker on the page, CanvasKit in-process under bun. */
export function createRasterizer(): Rasterizer {
  return typeof document === "undefined" ? inProcessRasterizer() : workerRasterizer();
}

type Pending = { resolve(value: RasterImage | Uint8Array): void; reject(error: Error): void };
type Job = Exclude<RasterRequest, { op: "init" }>;
/** A request without its id (the client numbers it). */
type JobBody = Job extends infer J ? (J extends Job ? Omit<J, "id"> : never) : never;

function workerRasterizer(): Rasterizer {
  let worker: Worker | null = null;
  const pending = new Map<number, Pending>();
  let nextId = 0;

  const failAll = (message: string) => {
    for (const p of pending.values()) p.reject(new Error(message));
    pending.clear();
  };

  const spawn = (): Worker => {
    const w = createModuleWorker(new URL("./raster-worker.ts", import.meta.url));
    w.onmessage = ({ data }: MessageEvent<RasterResponse>) => {
      const p = pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      if ("error" in data) p.reject(new Error(data.error));
      else p.resolve(data.result);
    };
    w.onerror = (event) => {
      event.preventDefault();
      failAll(event.message || "The raster worker stopped.");
      w.terminate();
      if (worker === w) worker = null;
    };
    const module = kitModule(SITE_ROOT);
    const init: RasterRequest = {
      op: "init",
      root: SITE_ROOT,
      ...(module ? { kitModule: module } : {}),
    };
    w.postMessage(init);
    return w;
  };

  const request = (body: JobBody, transfer: Transferable[] = []) =>
    new Promise<RasterImage | Uint8Array>((resolve, reject) => {
      worker ??= spawn();
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...body, id }, transfer);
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
    dispose() {
      failAll("The rasterizer was disposed.");
      worker?.terminate();
      worker = null;
    },
  };
}

interface InProcessKit {
  readonly kit: CanvasKit;
  readonly fonts: Map<string, Typeface | null>;
}

let inProcess: Promise<InProcessKit> | null = null;

/** CanvasKit and the UI faces in this thread, read from the files on disk
 *  (bun: `typeof document === "undefined"`). */
function loadInProcess(): Promise<InProcessKit> {
  inProcess ??= (async () => {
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
  })();
  return inProcess;
}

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
    dispose() {},
  };
}

/** The pixels where two images differ: `differing` counts them, and `diff` is
 *  red there and transparent elsewhere. Null when the sizes differ. */
export function diffImages(
  a: RasterImage,
  b: RasterImage,
): { differing: number; diff: RasterImage } | null {
  if (a.width !== b.width || a.height !== b.height) return null;
  const rgba = new Uint8Array(a.width * a.height * 4);
  let differing = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (
      a.rgba[i] !== b.rgba[i] ||
      a.rgba[i + 1] !== b.rgba[i + 1] ||
      a.rgba[i + 2] !== b.rgba[i + 2] ||
      a.rgba[i + 3] !== b.rgba[i + 3]
    ) {
      differing++;
      rgba[i] = 255;
      rgba[i + 3] = 255;
    }
  }
  return { differing, diff: { width: a.width, height: a.height, rgba } };
}
