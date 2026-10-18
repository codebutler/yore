import type { WorkerWebGL } from "./renderer/worker-surface-contract.ts";

/** Browser worker realization of a transferred OffscreenCanvas. Native
 * surface descriptors never load this module. */
export function openBrowserWorkerWebGL(
  surface: unknown,
  attributes: WebGLContextAttributes,
): WorkerWebGL | null {
  if (typeof OffscreenCanvas === "undefined" || !(surface instanceof OffscreenCanvas)) return null;
  const canvas = surface;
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
