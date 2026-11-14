// The worker's side of a drawing thread's surfaces: attach, resize, theme,
// pictures and detach as the page sends them (`SurfaceRequest`), in order,
// and the end-of-work flush that says which surfaces showed a new frame.
// A Wren program's VM worker (sdk/wren/vm-worker.ts) and a TypeScript app's
// painter worker (painter-worker-runtime.ts) both hold their surfaces here.
//
// CanvasKit (canvaskit-surface.ts) loads with the first surface, so a worker
// that never gets one never loads it. Work that follows an attach waits for
// it (`ready`), so a Paint always finds its surface.

import type * as Surfaces from "./canvaskit-surface.ts";
import { registerSurface, unregisterSurface } from "./surfaces.ts";
import { workerFramePublisher } from "../worker-frame-publisher.ts";
import type { SurfaceRequest, DrawingPicture } from "./thread.ts";
import type { PixelsSpec } from "./surfaces.ts";

export interface SurfaceHostEvents {
  /** A trace line (the page's yore.wrench.frameDebug). */
  trace(text: string): void;
  /** A picture (op "picture") reached its surface. */
  pictureDrawn(surface: number): void;
  picture(surface: number, value: DrawingPicture): void;
  /** The answer to a `read`: the surface's pixels, or null when not held. */
  pixels(surface: number, request: number, pixels: PixelsSpec | null): void;
  /** A surface request failed. */
  failed(message: string): void;
}

export interface SurfaceHost {
  handle(request: SurfaceRequest): void;
  /** Settles once every request handled so far has run. */
  ready(): Promise<unknown>;
  /** End the frames drawn since the last flush: the surfaces that showed one. */
  flush(): Promise<number[]>;
}

export function createSurfaceHost(events: SurfaceHostEvents): SurfaceHost {
  let surfaces: Promise<typeof Surfaces> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  // Surfaces whose attach failed: their painters are told why, not that the
  // canvas "is not drawn here".
  const unattached = new Set<number>();
  return {
    handle(data) {
      surfaces ??= import("./canvaskit-surface.ts");
      const m = surfaces;
      const step = chain.then(async () => {
        if (unattached.has(data.surface)) {
          if (data.op === "read") events.pixels(data.surface, data.request, null);
          if (data.op === "detach") {
            unattached.delete(data.surface);
            unregisterSurface(data.surface);
          }
          return;
        }
        const s = await m;
        if (data.op === "attach")
          await s.attachSurface(
            data.surface,
            data.canvas,
            data.size,
            data.appearance,
            {
              root: data.root,
              ...(data.kitModule ? { kitModule: data.kitModule } : {}),
              ...(data.trace
                ? {
                    trace: (text: string) => {
                      events.trace(text);
                    },
                  }
                : {}),
              ...(data.software ? { software: true } : {}),
            },
            (value) => {
              events.picture(data.surface, value);
            },
            data.canvas ? workerFramePublisher(data, "canvas", data.canvas) : null,
          );
        else if (data.op === "resize") s.resizeSurface(data.surface, data.size);
        else if (data.op === "appearance") s.setSurfaceAppearance(data.surface, data.appearance);
        else if (data.op === "picture") {
          if (s.drawPicture(data.surface, data.frame, data.picture))
            events.pictureDrawn(data.surface);
        } else if (data.op === "read")
          events.pixels(data.surface, data.request, s.readSurface(data.surface));
        else s.detachSurface(data.surface);
      });
      chain = step.catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (data.op === "attach") {
          unattached.add(data.surface);
          registerSurface(data.surface, {
            begin() {
              throw new Error(`Painter: this canvas's surface failed to attach: ${message}`);
            },
          });
        }
        if (data.op === "read") events.pixels(data.surface, data.request, null);
        events.failed(message);
      });
    },
    ready: () => chain,
    async flush() {
      return surfaces ? (await surfaces).flushSurfaces() : [];
    },
  };
}
