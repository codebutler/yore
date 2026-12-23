// The thumbnail engine of a host with the native library (../thumbnails.ts):
// one module worker, started with the first thumbnail, decodes and draws them
// all with Skia, one after another. A worker that dies fails what it was
// drawing, and the next request starts another; one whose drawing takes too
// long is ended. A movie has a thumbnail where the host decodes films
// (`films`); Skia decodes none. One that may be made to do harm has none: it
// would be read by a dozen of FFmpeg's decoders in this very process.

import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import { blobFile } from "../blob-files.ts";
import {
  DRAWING_LIMIT_MS,
  DrawingOverrun,
  type RenderOptions,
  type ThumbnailEngine,
  type ThumbnailSource,
} from "../thumbnails.ts";
import { workerHost, type OwnedWorker } from "../worker-host.ts";
import type {
  NativeThumbnailReply,
  NativeThumbnailRequest,
  NativeThumbnailSource,
} from "./thumbnail-protocol.ts";

/** How long a worker may take until its first answer: it loads the library. */
const START_LIMIT_MS = 60_000;

interface Running {
  readonly owned: OwnedWorker;
  answered: boolean;
  /** Ends the drawing at hand, the oldest of `pending`. */
  limit?: ReturnType<typeof setTimeout>;
  readonly pending: Map<
    number,
    { resolve(pixels: CanvasPixels | null): void; reject(error: Error): void }
  >;
}

/** `library`: the native library's path. `films`: movies too, by the decoder
 *  of linux/film.ts. */
export function createNativeThumbnails(
  library: string,
  { films = false }: { readonly films?: boolean } = {},
): {
  readonly engine: ThumbnailEngine;
  dispose(): Promise<void>;
} {
  let running: Running | null = null;
  let nextId = 0;
  let disposed = false;

  const lose = (run: Running, error: Error) => {
    if (running === run) running = null;
    clearTimeout(run.limit);
    for (const job of run.pending.values()) job.reject(error);
    run.pending.clear();
  };

  /** Counts the time of the drawing that is the worker's now. */
  const allow = (run: Running) => {
    clearTimeout(run.limit);
    const next = run.pending.entries().next();
    if (next.done) return;
    const [id, job] = next.value;
    run.limit = setTimeout(
      () => {
        run.pending.delete(id);
        job.reject(
          run.answered ? new DrawingOverrun() : new Error("The thumbnail worker does not answer"),
        );
        lose(run, new Error("The thumbnail worker was ended"));
        void run.owned.dispose();
      },
      run.answered ? DRAWING_LIMIT_MS : START_LIMIT_MS,
    );
  };

  const start = (): Running => {
    const owned = workerHost().createModuleWorker(
      new URL("./thumbnail-worker.ts", import.meta.url),
    );
    const run: Running = { owned, pending: new Map(), answered: false };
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
      run.answered = true;
      allow(run);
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

  const draw = (
    source: NativeThumbnailSource,
    size: number,
    untrusted: boolean,
    transfer: ArrayBuffer[],
  ) => {
    if (disposed) throw new Error("The thumbnail engine is disposed");
    const run = (running ??= start());
    const id = ++nextId;
    return new Promise<CanvasPixels | null>((resolve, reject) => {
      run.pending.set(id, { resolve, reject });
      const request: NativeThumbnailRequest = { id, size, source, untrusted };
      run.owned.worker.postMessage(request, transfer);
      if (run.pending.size === 1) allow(run);
    });
  };

  return {
    engine: {
      movies: films,
      async render(source: ThumbnailSource, size: number, options: RenderOptions = {}) {
        if (!(size > 0)) throw new Error("A thumbnail needs a positive size");
        const untrusted = options.untrusted === true;
        switch (source.kind) {
          case "video": {
            if (!films || untrusted) return null;
            const file = blobFile(source.bytes);
            if (file) return draw({ kind: "video", film: file }, size, untrusted, []);
            const film = new Uint8Array(await source.bytes.arrayBuffer());
            return draw({ kind: "video", film }, size, untrusted, [film.buffer]);
          }
          case "image": {
            const bytes = new Uint8Array(await source.bytes.arrayBuffer());
            const finished = source.finished === true;
            return draw({ kind: "image", bytes, finished }, size, untrusted, [bytes.buffer]);
          }
          case "page": {
            // Our own copy goes: the caller keeps its pixels.
            const data = new Uint8ClampedArray(source.pixels.data);
            const pixels = { ...source.pixels, data };
            return draw({ kind: "page", pixels }, size, untrusted, [data.buffer]);
          }
          case "text": {
            const bytes = new Uint8Array(await source.bytes.arrayBuffer());
            const page = source.page === true;
            return draw({ kind: "text", bytes, page }, size, untrusted, [bytes.buffer]);
          }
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
