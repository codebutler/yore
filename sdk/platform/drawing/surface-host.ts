// The worker's side of a drawing thread's surfaces: attach, resize, theme,
// pictures and detach as the page sends them (`SurfaceWireRequest`), in order,
// and the end-of-work flush that says which surfaces showed a new frame.
// A Wren program's VM worker (sdk/wren/vm-worker.ts) and a TypeScript app's
// painter worker (painter-worker-runtime.ts) both hold their surfaces here.
//
// CanvasKit (canvaskit-surface.ts) loads with the first surface, so a worker
// that never gets one never loads it. Work that follows an attach waits for
// it (`ready`), so a Paint always finds its surface.

import { createQueuedSurfaceHost } from "./queued-surface-host.ts";
import { workerFramePublisher } from "../worker-frame-publisher.ts";
import type { SurfaceWireRequest } from "./surface-wire.ts";
import type { SurfaceHost, SurfaceHostEvents } from "./surface-host-contract.ts";
export type { SurfaceHostEvents } from "./surface-host-contract.ts";

export function createSurfaceHost(events: SurfaceHostEvents): SurfaceHost<SurfaceWireRequest> {
  return createQueuedSurfaceHost<Extract<SurfaceWireRequest, { readonly op: "attach" }>>(
    events,
    async () => {
      const surfaces = await import("./canvaskit-surface.ts");
      return {
        ...surfaces,
        attachSurface: (data) =>
          surfaces.attachSurface(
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
          ),
      };
    },
  );
}
