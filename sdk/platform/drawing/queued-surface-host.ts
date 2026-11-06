// Ordered drawing requests and attach-failure policy shared by worker hosts.
import {
  registerSurface,
  unregisterSurface,
  type PictureCommand,
  type PixelsSpec,
} from "./surfaces.ts";
import type { DrawingAppearance, DrawingSurfaceSize, SurfaceRequest } from "./thread.ts";
import type { SurfaceHost, SurfaceHostEvents } from "./surface-host-contract.ts";

export interface SurfaceAttachMessage {
  readonly type: "surface";
  readonly op: "attach";
  readonly surface: number;
}
export type QueuedSurfaceRequest<Attach extends SurfaceAttachMessage> =
  | Attach
  | Exclude<SurfaceRequest, { readonly op: "attach" }>;
export interface SurfaceOperations {
  resizeSurface(id: number, size: DrawingSurfaceSize): void;
  setSurfaceAppearance(id: number, appearance: DrawingAppearance): void;
  drawPicture(id: number, frame: number, picture: readonly PictureCommand[]): boolean;
  readSurface(id: number): PixelsSpec | null;
  detachSurface(id: number): void;
  flushSurfaces(): number[];
}
export interface QueuedSurfaceOperations<
  Attach extends SurfaceAttachMessage,
> extends SurfaceOperations {
  attachSurface(request: Attach): Promise<void>;
}
export function createQueuedSurfaceHost<Attach extends SurfaceAttachMessage>(
  events: SurfaceHostEvents,
  load: () => Promise<QueuedSurfaceOperations<Attach>>,
): SurfaceHost<QueuedSurfaceRequest<Attach>> {
  let surfaces: Promise<QueuedSurfaceOperations<Attach>> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let realized: SurfaceOperations | null = null;
  // Surfaces whose attach failed: their painters are told why, not that the
  // canvas "is not drawn here".
  const unattached = new Set<number>();
  return {
    handle(data) {
      surfaces ??= load();
      const m = surfaces;
      const step = chain.then(async () => {
        if (unattached.has(data.surface)) {
          if (data.op === "read") events.pixels(data.surface, data.request, null);
          if (data.op === "detach") {
            unattached.delete(data.surface);
            try {
              realized?.detachSurface(data.surface);
            } finally {
              unregisterSurface(data.surface);
            }
          }
          return;
        }
        const s = await m;
        realized = s;
        if (data.op === "attach") await s.attachSurface(data);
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
