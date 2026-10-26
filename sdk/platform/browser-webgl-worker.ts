import type { WorkerWebGL, WorkerWebGLOptions } from "./renderer/worker-surface-contract.ts";

/** Browser worker realization of a transferred OffscreenCanvas. Native
 * surface descriptors never load this module. */
export function openBrowserWorkerWebGL(
  surface: unknown,
  attributes: WebGLContextAttributes,
  options: WorkerWebGLOptions = {},
): WorkerWebGL | null {
  if (typeof OffscreenCanvas === "undefined" || !(surface instanceof OffscreenCanvas)) return null;
  const canvas = surface;
  const version = options.version === 2 ? 2 : 1;
  // A WebGL2 context is not a WebGLRenderingContext in the type system, but
  // `WorkerWebGL.gl` is documented to be one when `version` is 2.
  const gl = canvas.getContext(version === 2 ? "webgl2" : "webgl", attributes) as
    | WebGLRenderingContext
    | WebGL2RenderingContext
    | null;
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
    gl: gl as WebGLRenderingContext,
    version,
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
