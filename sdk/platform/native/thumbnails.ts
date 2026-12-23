// The thumbnail engine of a host with the native library (../thumbnails.ts):
// one module worker, started with the first thumbnail, decodes and draws them
// all with Skia. A worker that dies fails what it was drawing, and the next
// request starts another. Movies have no thumbnail: Skia decodes none.

import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import type { ThumbnailEngine, ThumbnailSource } from "../thumbnails.ts";
import { workerHost, type OwnedWorker } from "../worker-host.ts";
import type { NativeThumbnailSource } from "./thumbnail-drawing.ts";
import type { NativeThumbnailReply, NativeThumbnailRequest } from "./thumbnail-worker.ts";

interface Running {
  readonly owned: OwnedWorker;
  readonly pending: Map<
    number,
    { resolve(pixels: CanvasPixels | null): void; reject(error: Error): void }
  >;
}

/** `library`: the native library's path. */
export function createNativeThumbnails(library: string): {
  readonly engine: ThumbnailEngine;
  dispose(): Promise<void>;
} {
  let running: Running | null = null;
  let nextId = 0;
  let disposed = false;

  const lose = (run: Running, error: Error) => {
    if (running === run) running = null;
    for (const job of run.pending.values()) job.reject(error);
    run.pending.clear();
  };

  const start = (): Running => {
    const owned = workerHost().createModuleWorker(
      new URL("./thumbnail-worker.ts", import.meta.url),
    );
    const run: Running = { owned, pending: new Map() };
    owned.signal.addEventListener(
      "abort",
      () => {
        lose(run, new Error("The thumbnail worker stopped"));
      },
      { once: true },
    );
    owned.worker.onmessage = ({ data }: MessageEvent<NativeThumbnailReply>) => {
      const job = run.pending.get(data.id);
      if (!job) return;
      run.pending.delete(data.id);
      if ("error" in data) job.reject(new Error(data.error));
      else job.resolve(data.pixels);
    };
    owned.worker.onerror = (event) => {
      event.preventDefault();
      lose(run, new Error(`The thumbnail worker failed: ${event.message || "unknown error"}`));
      void owned.dispose();
    };
    const first: NativeThumbnailRequest = { library };
    owned.worker.postMessage(first);
    return run;
  };

  const draw = (source: NativeThumbnailSource, size: number, transfer: ArrayBuffer[]) => {
    if (disposed) throw new Error("The thumbnail engine is disposed");
    const run = (running ??= start());
    const id = ++nextId;
    return new Promise<CanvasPixels | null>((resolve, reject) => {
      run.pending.set(id, { resolve, reject });
      const request: NativeThumbnailRequest = { id, size, source };
      run.owned.worker.postMessage(request, transfer);
    });
  };

  return {
    engine: {
      movies: false,
      async render(source: ThumbnailSource, size: number) {
        if (!(size > 0)) throw new Error("A thumbnail needs a positive size");
        switch (source.kind) {
          case "video":
            return null;
          case "image": {
            const bytes = new Uint8Array(await source.bytes.arrayBuffer());
            return draw({ kind: "image", bytes }, size, [bytes.buffer]);
          }
          case "page": {
            // Our own copy goes: the caller keeps its pixels.
            const data = new Uint8ClampedArray(source.pixels.data);
            const pixels = { ...source.pixels, data };
            return draw({ kind: "page", pixels }, size, [data.buffer]);
          }
          case "text":
            return draw(source, size, []);
        }
      },
    },
    async dispose() {
      disposed = true;
      const run = running;
      if (!run) return;
      lose(run, new Error("The thumbnail engine is disposed"));
      await run.owned.dispose();
    },
  };
}
