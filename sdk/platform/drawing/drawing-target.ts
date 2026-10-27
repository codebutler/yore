import { postCanvasToWorker, type CanvasWorkerTarget } from "../canvas.ts";
import type { DrawingTarget, SurfaceRequest } from "./thread.ts";

/** Send the thread its canvas (DOM's own, or a surface a Skia host leased,
 *  with that lease's frame port); for a command stream, no canvas: the
 *  thread sends pictures back instead. */
export function postDrawingTarget(
  worker: CanvasWorkerTarget,
  target: DrawingTarget,
  payload: Omit<Extract<SurfaceRequest, { op: "attach" }>, "canvas">,
): void {
  if (target.type === "drawing-command-stream") worker.postMessage({ ...payload, canvas: null });
  else postCanvasToWorker(worker, target, payload);
}
