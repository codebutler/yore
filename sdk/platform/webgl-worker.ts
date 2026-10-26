// Realization of sdk/lib/webgl.ts: the browser's own context on a
// transferred OffscreenCanvas, or (native desktop) the ANGLE implementation,
// loaded only when the worker was handed a native surface.
import {
  isNativeWebGLWorkerSurface,
  type NativeWebGLWorkerSurface,
  type WorkerSurfaceValue,
  type WorkerWebGL,
  type WorkerWebGLOptions,
} from "./renderer/worker-surface-contract.ts";

/** What a native surface's `module` exports. */
export interface NativeWorkerWebGLModule {
  openNativeWorkerWebGL(
    surface: NativeWebGLWorkerSurface,
    attributes: WebGLContextAttributes,
    options?: WorkerWebGLOptions,
  ): WorkerWebGL | null;
}

export async function openPlatformWorkerWebGL(
  surface: WorkerSurfaceValue,
  attributes: WebGLContextAttributes,
  options: WorkerWebGLOptions = {},
): Promise<WorkerWebGL | null> {
  if (isNativeWebGLWorkerSurface(surface)) {
    // The host that opened the surface names its implementation.
    const realization = (await import(surface.module)) as NativeWorkerWebGLModule;
    return realization.openNativeWorkerWebGL(surface, attributes, options);
  }
  const { openBrowserWorkerWebGL } = await import("./browser-webgl-worker.ts");
  return openBrowserWorkerWebGL(surface, attributes, options);
}
