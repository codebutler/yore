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
import type { SurfaceRequest, DrawingPicture } from "./thread.ts";

export interface SurfaceHostEvents {
  /** A trace line (the page's yore.wrench.frameDebug). */
  trace(text: string): void;
  /** A picture (op "picture") reached its surface. */
  pictureDrawn(surface: number): void;
  picture(surface: number, value: DrawingPicture): void;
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
  return {
    handle(data) {
      surfaces ??= import("./canvaskit-surface.ts");
      const m = surfaces;
      const step = chain.then(async () => {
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
              ...(data.trace ? { trace: (text: string) => events.trace(text) } : {}),
              ...(data.software ? { software: true } : {}),
            },
            (value) => events.picture(data.surface, value),
          );
        else if (data.op === "resize") s.resizeSurface(data.surface, data.size);
        else if (data.op === "appearance") s.setSurfaceAppearance(data.surface, data.appearance);
        else if (data.op === "picture") {
          if (s.drawPicture(data.surface, data.frame, data.picture))
            events.pictureDrawn(data.surface);
        } else s.detachSurface(data.surface);
      });
      chain = step.catch((error: unknown) =>
        events.failed(error instanceof Error ? error.message : String(error)),
      );
    },
    ready: () => chain,
    async flush() {
      return surfaces ? (await surfaces).flushSurfaces() : [];
    },
  };
}
