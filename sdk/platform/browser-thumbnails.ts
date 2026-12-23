// The browser host's thumbnail engine (thumbnails.ts): one module worker,
// spawned on first use, decodes and draws every thumbnail. A movie's frame
// is the one step that needs the page: only a media element decodes a
// movie, so it is grabbed here — the decode is the browser's own, off our
// thread — and handed to the worker as a scaled bitmap.

import { createModuleWorker } from "./make-worker.ts";
import { MOVIE_HEAD_BYTES, movieContainer } from "./movie-container.ts";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";
import { MAX_PICTURE_PIXELS } from "./renderer/picture-limit.ts";
import type { ThumbnailEngine, ThumbnailSource } from "./thumbnails.ts";
import type { ThumbnailWorkerRequest, WorkerThumbnailSource } from "./browser-thumbnail-worker.ts";

type Reply = { id: number; pixels?: CanvasPixels | null; error?: string };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (pixels: CanvasPixels | null) => void; reject: (error: Error) => void }
>();

function failAll(error: Error): void {
  for (const job of pending.values()) job.reject(error);
  pending.clear();
  worker?.terminate();
  worker = null; // the next request spawns a fresh one
}

function thumbnailWorker(): Worker {
  if (worker) return worker;
  const spawned = createModuleWorker(new URL("./browser-thumbnail-worker.ts", import.meta.url));
  spawned.onmessage = ({ data }: MessageEvent<Reply>) => {
    const job = pending.get(data.id);
    if (!job) return;
    pending.delete(data.id);
    if (data.error) job.reject(new Error(data.error));
    else job.resolve(data.pixels ?? null);
  };
  spawned.onerror = (event) => {
    failAll(new Error(event.message || "Thumbnail worker failed"));
  };
  spawned.onmessageerror = () => {
    failAll(new Error("Thumbnail worker sent an unreadable reply"));
  };
  return (worker = spawned);
}

function post(source: WorkerThumbnailSource, size: number): Promise<CanvasPixels | null> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    const request: ThumbnailWorkerRequest = { id, size, source };
    const transfer: Transferable[] =
      source.kind === "video"
        ? [source.frame]
        : source.kind === "page"
          ? [source.pixels.data.buffer]
          : [];
    try {
      thumbnailWorker().postMessage(request, transfer);
    } catch (error) {
      pending.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

const VIDEO_TIMEOUT_MS = 15_000;

function once(target: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      done(new Error(`Movie did not report ${event}`));
    }, VIDEO_TIMEOUT_MS);
    const ok = () => {
      done(null);
    };
    const fail = () => {
      done(new Error(`Movie did not decode${target.error ? `: ${target.error.message}` : ""}`));
    };
    function done(error: Error | null) {
      clearTimeout(timer);
      target.removeEventListener(event, ok);
      target.removeEventListener("error", fail);
      if (error) reject(error);
      else resolve();
    }
    target.addEventListener(event, ok);
    target.addEventListener("error", fail);
  });
}

/** One frame of a movie, a little way in (past a black lead-in), scaled to
 *  at most twice `size` on its long side. Null when it has no picture (a
 *  sound-only file, a playlist, or a format the browser does not play);
 *  throws when it failed to decode this time. */
async function movieFrame(bytes: Blob, size: number): Promise<ImageBitmap | null> {
  const type = movieContainer(new Uint8Array(await bytes.slice(0, MOVIE_HEAD_BYTES).arrayBuffer()));
  if (!type) return null;
  const url = URL.createObjectURL(bytes.slice(0, bytes.size, type));
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    video.src = url;
    await once(video, "loadeddata");
    const duration = video.duration;
    const at = Number.isFinite(duration) ? Math.min(duration * 0.1, 2) : 0;
    if (at > 0) {
      video.currentTime = at;
      await once(video, "seeked");
    }
    // `seeked` can fire before the frame there is decoded ("the image
    // source is not usable"): wait until the element holds one.
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) await once(video, "canplay");
    if (!video.videoWidth || !video.videoHeight) return null; // audio only
    if (video.videoWidth * video.videoHeight > MAX_PICTURE_PIXELS) return null;
    const scale = Math.min(1, (size * 2) / Math.max(video.videoWidth, video.videoHeight));
    return await createImageBitmap(video, {
      resizeWidth: Math.max(1, Math.round(video.videoWidth * scale)),
      resizeHeight: Math.max(1, Math.round(video.videoHeight * scale)),
      resizeQuality: "high",
    });
  } catch (error) {
    // A format this browser cannot play never will: that is an answer
    // (no thumbnail), not a failure to try again.
    if (video.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) return null;
    throw error;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

export const browserThumbnails: ThumbnailEngine = {
  async render(source: ThumbnailSource, size: number) {
    if (!(size > 0)) throw new Error("A thumbnail needs a positive size");
    if (source.kind === "video") {
      const frame = await movieFrame(source.bytes, size);
      return frame ? post({ kind: "video", frame }, size) : null;
    }
    if (source.kind === "page") {
      // Transfer our own copy: the caller keeps its pixels.
      const data = new Uint8ClampedArray(source.pixels.data);
      return post({ kind: "page", pixels: { ...source.pixels, data } }, size);
    }
    return post(source, size);
  },
};
