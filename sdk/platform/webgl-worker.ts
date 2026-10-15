// Realization of sdk/lib/webgl.ts: the browser's own context on a
// transferred OffscreenCanvas, or (native desktop) the ANGLE implementation,
// loaded only when the worker was handed a native surface.
import {
  isNativeWebGLWorkerSurface,
  type NativeWebGLWorkerSurface,
  type WorkerSurfaceValue,
  type WorkerWebGL,
} from "./renderer/worker-surface-contract.ts";

/** What a native surface's `module` exports. */
export interface NativeWorkerWebGLModule {
  openNativeWorkerWebGL(
    surface: NativeWebGLWorkerSurface,
    attributes: WebGLContextAttributes,
  ): WorkerWebGL | null;
}

export async function openPlatformWorkerWebGL(
  surface: WorkerSurfaceValue,
  attributes: WebGLContextAttributes,
): Promise<WorkerWebGL | null> {
  if (isNativeWebGLWorkerSurface(surface)) {
    // The host that opened the surface names its implementation.
    const realization = (await import(surface.module)) as NativeWorkerWebGLModule;
    return realization.openNativeWorkerWebGL(surface, attributes);
  }
  if (typeof OffscreenCanvas === "undefined" || !(surface instanceof OffscreenCanvas)) return null;
  return openBrowserWorkerWebGL(surface, attributes);
}

function openBrowserWorkerWebGL(
  canvas: OffscreenCanvas,
  attributes: WebGLContextAttributes,
): WorkerWebGL | null {
  const gl = canvas.getContext("webgl", attributes);
  if (!gl) return null;
  const lost = new Set<() => void>();
  const restored = new Set<() => void>();
  const onLost = (event: Event) => {
    // Ask for restoration: the default is to stay lost.
    event.preventDefault();
    for (const handler of lost) handler();
  };
  const onRestored = () => {
    for (const handler of restored) handler();
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  return {
    gl,
    get width() {
      return canvas.width;
    },
    get height() {
      return canvas.height;
    },
    resize(width, height) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    },
    commit: () => !gl.isContextLost(),
    isContextLost: () => gl.isContextLost(),
    onContextLost: (handler) => void lost.add(handler),
    onContextRestored: (handler) => void restored.add(handler),
    dispose() {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      lost.clear();
      restored.clear();
    },
  };
}
