/**
 * WebGL inside a worker that owns a Canvas's surface: the worker side of
 * `transferCanvasToWorker` (sdk/gui/canvas-surface.ts) for programs that draw
 * with WebGL themselves (Teapot).
 *
 * The page posts the transfer to the worker; the worker passes the value it
 * received here and gets an ordinary `WebGLRenderingContext`. In a browser
 * that is the transferred OffscreenCanvas's own context. On the native
 * desktop the renderer has no OffscreenCanvas; it opens a GPU surface and the
 * worker receives a descriptor of it, and this module binds a WebGL 1 context
 * over ANGLE/Metal to that surface. Either way the program's GL code is the
 * same.
 *
 * Two duties come with the context, both no-ops where a browser does them:
 * - `commit()` after each frame, *before* telling the page the frame is done.
 *   A browser presents a worker canvas when the task ends; the native
 *   desktop presents exactly what was committed.
 * - Context loss. Handlers registered with `onContextLost` run when the GPU
 *   context goes away (a GPU reset, or `WEBGL_lose_context`); every GL
 *   object is then gone. Rebuild them in `onContextRestored`.
 *
 * @example
 * ```ts
 * // apps/<app>/render-worker.ts
 * import { openWorkerWebGL, type WorkerSurface } from "../../sdk/lib/webgl.ts";
 * self.onmessage = async ({ data }: MessageEvent<{ canvas: WorkerSurface }>) => {
 *   const view = await openWorkerWebGL(data.canvas, { alpha: false });
 *   if (!view) return;
 *   view.gl.clearColor(0, 0, 0, 1);
 *   view.gl.clear(view.gl.COLOR_BUFFER_BIT);
 *   view.commit();
 *   postMessage({ type: "frame" });
 * };
 * ```
 */

import type {
  WorkerSurfaceValue,
  WorkerWebGL,
  WorkerWebGLOptions,
} from "../platform/renderer/worker-surface-contract.ts";
import { openPlatformWorkerWebGL } from "../platform/webgl-worker.ts";

export type { WorkerWebGL, WorkerWebGLOptions };

/** The canvas value a worker receives in its init message. */
export type WorkerSurface = WorkerSurfaceValue;

/** Bind WebGL to the surface this worker was given. Resolves to null when
 *  the platform has no WebGL for it.
 *
 *  `options.version` picks the context: 1 (the default) is WebGL 1; 2 is a
 *  real WebGL2 context (`result.version === 2`), or null when the host cannot
 *  give one. On the native desktop the surface itself must have been opened
 *  for version 2.
 *
 *  @example
 *  ```ts
 *  import { openWorkerWebGL, type WorkerSurface } from "../../sdk/lib/webgl.ts";
 *  declare const surface: WorkerSurface;
 *  const view = await openWorkerWebGL(surface, { alpha: false }, { version: 2 });
 *  if (view) {
 *    const gl = view.gl as unknown as WebGL2RenderingContext;
 *    gl.clearColor(0, 0, 0, 1);
 *    gl.clear(gl.COLOR_BUFFER_BIT);
 *    view.commit();
 *  }
 *  ```
 */
export async function openWorkerWebGL(
  surface: WorkerSurface,
  attributes: WebGLContextAttributes = {},
  options: WorkerWebGLOptions = {},
): Promise<WorkerWebGL | null> {
  return openPlatformWorkerWebGL(surface, attributes, options);
}
