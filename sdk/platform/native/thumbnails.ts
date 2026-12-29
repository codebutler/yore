// The thumbnail engine of a host with the native library (../thumbnails.ts):
// one module worker, started with the first thumbnail, decodes and draws them
// all with Skia, one after another. A worker that dies fails what it was
// drawing, and the next request starts another; one whose drawing takes too
// long is ended. A movie has a thumbnail where the host decodes films, in a
// process of their own (`films`); Skia decodes none.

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
import type { AwaitedFilm, FilmPicture, FilmSource } from "./film.ts";
import type { NativeThumbnailSource } from "./thumbnail-drawing.ts";
import type { NativeThumbnailReply, NativeThumbnailRequest } from "./thumbnail-worker.ts";

/** How long a worker may take until its first answer: it loads the library. */
const START_LIMIT_MS = 60_000;

/** How long a film may take to open, and again to its picture. */
const FILM_LIMIT_MS = 5000;

/** One picture of a film, a little way in: it may begin in the dark. */
async function pictureOf(film: AwaitedFilm, size: number): Promise<FilmPicture | null> {
  film.fit(size * 2, size * 2, false);
  if (!(await film.made(FILM_LIMIT_MS))) return null;
  const at = Math.min((film.format()?.duration ?? 0) * 0.1, 2);
  if (at > 0) {
    film.seek(at);
    if (!(await film.made(FILM_LIMIT_MS))) return null;
  }
  const picture = film.take(at);
  return picture && { ...picture, pixels: picture.pixels.slice() };
}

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

/** `library`: the native library's path. `films`: opens a movie, not in this
 *  process: a picture of one is made before anybody asked to see it. */
export function createNativeThumbnails(
  library: string,
  { films }: { readonly films?: (source: FilmSource) => AwaitedFilm } = {},
): {
  readonly engine: ThumbnailEngine;
  dispose(): Promise<void>;
} {
  let running: Running | null = null;
  let nextId = 0;
  let disposed = false;
  const open = new Set<AwaitedFilm>();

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

  const drawFilm = async (source: Blob, size: number, untrusted: boolean) => {
    if (!films) return null;
    const film = films(blobFile(source) ?? new Uint8Array(await source.arrayBuffer()));
    open.add(film);
    let picture: FilmPicture | null = null;
    try {
      picture = await pictureOf(film, size);
    } catch (error) {
      // Undecodable, like any other file: it keeps its glyph.
      console.warn("[thumbnails] a film has no picture:", error);
    } finally {
      open.delete(film);
      film.close();
    }
    return picture && draw({ kind: "film", picture }, size, untrusted, []);
  };

  return {
    engine: {
      movies: films !== undefined,
      async render(source: ThumbnailSource, size: number, options: RenderOptions = {}) {
        if (!(size > 0)) throw new Error("A thumbnail needs a positive size");
        const untrusted = options.untrusted === true;
        switch (source.kind) {
          case "video":
            // Somebody else's is not decoded for an icon, wherever that is done.
            return untrusted ? null : drawFilm(source.bytes, size, untrusted);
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
      for (const film of open) film.close();
      const run = running;
      if (!run) return;
      lose(run, new Error("The thumbnail engine is disposed"));
      await run.owned.dispose();
    },
  };
}
