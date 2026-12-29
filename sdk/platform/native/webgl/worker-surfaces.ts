// Desktop side of native worker WebGL surfaces: opens a surface in the
// library's registry for each worker Canvas, hands the worker a descriptor,
// and imports the worker's newest frame into the desktop's Skia context.
// @ts-expect-error -- Bun FFI is available only in the native runtime.
import * as runtimeFFI from "bun:ffi";
import { workerModule } from "../../make-worker.ts";
import { registerNativeWorkerSurface } from "../canvas-worker-transfer.ts";
import type { NativeSkiaWindow } from "../skia/objects.ts";
import type { SkiaWorkerSurfaces } from "../../renderer/skia-renderer.ts";

// The worker-side realization this host's surfaces are drawn with.
const REALIZATION = workerModule(new URL("./worker-webgl.ts", import.meta.url));

interface SurfaceSymbols {
  yw_error(): string;
  yw_surface_open(width: number, height: number): number;
  yw_surface_close(surface: number): number;
  yw_live(): number;
}

export interface NativeWorkerSurfaces extends SkiaWorkerSurfaces {
  /** Contexts, surfaces and frames still alive in the registry. */
  live(): number;
  /** Close the registry handle. Leases still open are closed first. */
  dispose(): void;
}

export function createNativeWorkerSurfaces(options: {
  library: string;
  angleDirectory: string;
  window: Pick<NativeSkiaWindow, "importWorkerSurface">;
}): NativeWorkerSurfaces {
  const handle = runtimeFFI.dlopen(options.library, {
    yw_error: { args: [], returns: "cstring" },
    yw_surface_open: { args: ["i32", "i32"], returns: "u32" },
    yw_surface_close: { args: ["u32"], returns: "i32" },
    yw_live: { args: [], returns: "u32" },
  }) as { symbols: SurfaceSymbols; close(): void };
  const s = handle.symbols;
  const leases = new Set<() => void>();
  let disposed = false;
  const failure = () => new Error(s.yw_error() || "native WebGL surface failure");
  return {
    open(width, height, context) {
      if (disposed) throw new Error("Native worker surfaces are disposed");
      if (context !== "webgl" && context !== "webgl2" && context !== "webgl-or-software")
        throw new Error("Native worker surfaces cannot provide an OffscreenCanvas");
      const surface = s.yw_surface_open(width, height);
      if (!surface) throw failure();
      const transfer = {
        type: "canvas-worker-transfer" as const,
        width,
        height,
        // The desktop composites the surface: the worker commits each frame
        // and draws on the frame callback.
        displayPaced: true,
      };
      registerNativeWorkerSurface(transfer, {
        type: "native-webgl-surface",
        surface,
        width,
        height,
        library: options.library,
        angleDirectory: options.angleDirectory,
        module: REALIZATION,
        version: context === "webgl2" ? 2 : 1,
      });
      let open = true;
      const close = () => {
        if (!open) return;
        open = false;
        leases.delete(close);
        if (!s.yw_surface_close(surface)) throw failure();
      };
      leases.add(close);
      return {
        transfer,
        take() {
          if (!open) return null;
          return options.window.importWorkerSurface(surface);
        },
        close,
      };
    },
    live: () => s.yw_live(),
    dispose() {
      if (disposed) return;
      disposed = true;
      const failures: unknown[] = [];
      for (const close of leases)
        try {
          close();
        } catch (error) {
          failures.push(error);
        }
      handle.close();
      if (failures.length)
        throw new AggregateError(failures, "Native worker surface cleanup failed");
    },
  };
}
