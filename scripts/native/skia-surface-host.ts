import { promiseFrom } from "../../sdk/std/promise.ts";
import type { SkiaApi, SkiaTypefaceFontProvider } from "../../sdk/platform/renderer/skia-api.ts";
import type {
  SurfaceHost,
  SurfaceHostEvents,
} from "../../sdk/platform/drawing/surface-host-contract.ts";
import { createQueuedSurfaceHost } from "../../sdk/platform/drawing/queued-surface-host.ts";
import { SurfaceManager } from "../../sdk/platform/drawing/surface-manager.ts";
import { CommandSurface } from "../../sdk/platform/drawing/command-surface.ts";
import { SkiaDrawingSurface } from "../../sdk/platform/drawing/skia-surface.ts";
import { replayPicture } from "../../sdk/platform/drawing/surfaces.ts";
import { CORE_FONT_FACES } from "../../sdk/platform/font-assets.ts";
import type { NativeSurfaceRequest } from "./command-surface-request.ts";
import { createSkiaDrawingText } from "./skia-drawing-text.ts";
export interface NativeSurfaceHost extends SurfaceHost<NativeSurfaceRequest> {
  dispose(): Promise<void>;
}
export interface NativeDrawingBackend {
  readonly kit: SkiaApi;
  dispose(): void;
}
function validateNativeTarget(target: { type: string; displayPaced?: boolean }): void {
  if (target.type !== "drawing-command-stream" || !target.displayPaced)
    throw new Error("Native drawing requires a display-paced command stream");
}
function cleanup(actions: readonly (() => void)[], errors: unknown[] = []): void {
  for (const action of actions) {
    try {
      action();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "Native drawing cleanup failed");
}
/** Owns a backend only after the first attach. Both the Bun and static hosts
 * use this realization; neither imports CanvasKit or a browser frame port. */
export function createNativeSurfaceHost(
  events: SurfaceHostEvents,
  createBackend: () => NativeDrawingBackend,
  readFont: (path: string) => Uint8Array,
): NativeSurfaceHost {
  let tracing = false;
  const manager = new SurfaceManager(
    (line) => {
      events.trace(line);
    },
    () => tracing,
  );
  let release: (() => void) | null = null;
  let closed = false;
  let disposal: Promise<void> | null = null;
  const attached = new Set<number>();
  const host = createQueuedSurfaceHost<Extract<NativeSurfaceRequest, { readonly op: "attach" }>>(
    events,
    () => {
      return promiseFrom(() => {
        const backend = createBackend();
        const kit = backend.kit;
        let fonts: SkiaTypefaceFontProvider;
        try {
          fonts = kit.TypefaceFontProvider.Make();
        } catch (error) {
          cleanup(
            [
              () => {
                backend.dispose();
              },
            ],
            [error],
          );
          throw error;
        }
        try {
          for (const face of [
            CORE_FONT_FACES.vt323,
            CORE_FONT_FACES.krypton,
            CORE_FONT_FACES.bitcount,
          ])
            fonts.registerFont(readFont(face.path), face.family);
        } catch (error) {
          cleanup(
            [
              () => {
                fonts.delete();
              },
              () => {
                backend.dispose();
              },
            ],
            [error],
          );
          throw error;
        }
        release = () => {
          cleanup([
            () => {
              fonts.delete();
            },
            () => {
              backend.dispose();
            },
          ]);
        };
        const text = createSkiaDrawingText(kit, fonts);
        return {
          resizeSurface: (id, size) => {
            manager.resizeSurface(id, size);
          },
          setSurfaceAppearance: (id, value) => {
            manager.setSurfaceAppearance(id, value);
          },
          drawPicture: (id, frame, picture) => manager.drawPicture(id, frame, picture),
          readSurface: (id) => manager.readSurface(id),
          detachSurface: (id) => {
            manager.detachSurface(id);
          },
          flushSurfaces: () => manager.flushSurfaces(),
          attachSurface(data) {
            return promiseFrom(() => {
              if (data.trace) tracing = true;
              validateNativeTarget(data.target);
              const make = (width: number, height: number) => kit.MakeSurface(width, height);
              const metrics = new SkiaDrawingSurface(
                kit,
                make,
                { width: 1, height: 1, density: 1 },
                data.appearance,
                text,
              );
              let surface: CommandSurface;
              try {
                surface = new CommandSurface(data.size, data.appearance, metrics, (value) => {
                  events.picture(data.surface, value);
                });
              } catch (error) {
                metrics.dispose();
                throw error;
              }
              manager.attach(data.surface, surface, () => {
                const last = surface.lastPicture;
                const raster = new SkiaDrawingSurface(
                  kit,
                  make,
                  last?.size ?? surface.sizeValue,
                  last?.appearance ?? data.appearance,
                  text,
                );
                try {
                  replayPicture(raster.begin(1), last?.picture ?? []);
                  raster.flush();
                  return raster.pixels();
                } finally {
                  raster.dispose();
                }
              });
            });
          },
        };
      });
    },
  );
  return {
    handle(data) {
      if (closed) throw new Error("Native drawing surface host is disposed");
      host.handle(data);
      if (data.op === "attach") attached.add(data.surface);
      else if (data.op === "detach") attached.delete(data.surface);
    },
    ready: () => host.ready(),
    flush: () => host.flush(),
    dispose() {
      if (disposal) return disposal;
      closed = true;
      for (const surface of attached) host.handle({ type: "surface", op: "detach", surface });
      attached.clear();
      disposal = host.ready().then(
        () => {
          cleanup([
            () => {
              manager.dispose();
            },
            () => release?.(),
          ]);
        },
        (error: unknown) => {
          cleanup(
            [
              () => {
                manager.dispose();
              },
              () => release?.(),
            ],
            [error],
          );
        },
      );
      return disposal;
    },
  };
}
