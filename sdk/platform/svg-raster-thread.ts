// SVG images drawn to pixels off the drawing thread.
//
// A colour SVG shown as an image (an emoji, a cursor's artwork) is parsed
// and drawn to pixels before it is an image. On a host whose Skia draws SVG
// itself that ran on the drawing thread as each file arrived: about 0.35 ms
// an image, so a row of 26 arriving together held a scrolling frame 9 ms
// (measured, a standalone app compiled ahead of time). This is the thin
// async client of a worker that owns its own Skia and does that work
// (.claude/rules/workers.md): bytes go in, RGBA pixels come back
// transferred, and the drawing thread only makes the image from them.
//
// A worker starts on first use. When one fails, all stop, everything in
// flight is rejected and the next request starts afresh; a caller with another
// way to draw the SVG (the drawing thread's own) falls back to it.

import type { HostWorker } from "./host-worker.ts";
import { noteTurn } from "./turn-watch.ts";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

export type SvgRasterRequest =
  /** First: what the worker opens its Skia from (a host's library path). */
  | { readonly type: "open"; readonly library: string }
  | { readonly type: "draw"; readonly id: number; readonly bytes: ArrayBuffer };

export type SvgRasterReply =
  | {
      readonly id: number;
      readonly width: number;
      readonly height: number;
      readonly data: ArrayBuffer;
      /** How long the worker took to draw it, ms. */
      readonly ms: number;
    }
  | { readonly id: number; readonly error: string };

export interface SvgRasterThread {
  /** The document's pixels at its own size (straight RGBA). */
  rasterize(bytes: Uint8Array, signal?: AbortSignal): Promise<CanvasPixels>;
  /** Stops the worker; requests in flight reject. */
  dispose(): Promise<void>;
}

type Pending = {
  readonly asked: number;
  readonly signal: AbortSignal | undefined;
  readonly aborted: () => void;
  resolve(pixels: CanvasPixels): void;
  reject(error: Error): void;
};

/**
 * Threads drawing at once. A fast scroll lands on a screen of images that
 * all arrive together (some 400), and each answer waits for the drawing
 * thread's next turn. Measured on that landing, three interleaved runs: the
 * images were blank 243-306 ms with one thread, 157-258 ms with two, and
 * 246-338 ms when the drawing thread drew them itself.
 */
const THREADS = 2;

type Thread = HostWorker<SvgRasterRequest, SvgRasterReply>;

export function createSvgRasterThread(spawn: () => Thread, library: string): SvgRasterThread {
  const threads: Thread[] = [];
  let disposed = false;
  let next = 0;
  const pending = new Map<number, Pending>();
  const settle = (id: number): Pending | null => {
    const request = pending.get(id);
    if (!request) return null;
    pending.delete(id);
    request.signal?.removeEventListener("abort", request.aborted);
    return request;
  };
  const stop = async (error: Error) => {
    const stopping = threads.splice(0);
    for (const id of pending.keys()) settle(id)?.reject(error);
    await Promise.all(stopping.map((thread) => thread.terminate()));
  };
  const fail = (failed: Thread, error: Error) => {
    if (threads.includes(failed)) void stop(error);
  };
  const start = () => {
    const started = spawn();
    started.onMessage((reply) => {
      const request = settle(reply.id);
      if (!request) return;
      if ("error" in reply) request.reject(new Error(reply.error));
      else {
        noteTurn("svg.raster");
        noteTurn("svg.raster.worker.ms", reply.ms);
        noteTurn("svg.raster.answer.ms", performance.now() - request.asked);
        request.resolve({
          width: reply.width,
          height: reply.height,
          data: new Uint8ClampedArray(reply.data),
        });
      }
    });
    started.onError((error) => {
      fail(started, error instanceof Error ? error : new Error("SVG raster worker failed"));
    });
    started.onExit(() => {
      fail(started, new Error("SVG raster worker exited"));
    });
    started.postMessage({ type: "open", library });
    return started;
  };
  return {
    rasterize(bytes, signal) {
      if (disposed) return Promise.reject(new Error("SVG raster thread is disposed"));
      if (signal?.aborted) return Promise.reject(abortReason(signal));
      return new Promise<CanvasPixels>((resolve, reject) => {
        const id = ++next;
        const slot = id % THREADS;
        const aborted = () => {
          if (!settle(id)) return;
          // The worker's answer, if it still comes, finds nobody waiting.
          reject(signal ? abortReason(signal) : new Error("Aborted"));
        };
        signal?.addEventListener("abort", aborted, { once: true });
        pending.set(id, { asked: performance.now(), signal, aborted, resolve, reject });
        // The caller keeps its bytes (a cache holds them): the worker gets a copy.
        const copy = bytes.slice().buffer;
        try {
          (threads[slot] ??= start()).postMessage({ type: "draw", id, bytes: copy }, [copy]);
        } catch (error) {
          settle(id);
          reject(error instanceof Error ? error : new Error("SVG raster worker failed"));
        }
      });
    },
    async dispose() {
      disposed = true;
      await stop(new Error("SVG raster thread is disposed"));
    },
  };
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("Aborted");
}
