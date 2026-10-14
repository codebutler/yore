import { postCanvasToWorker, type CanvasWorkerTarget } from "../canvas.ts";
import type { DrawingTarget, SurfaceRequest } from "./thread.ts";

/** DOM transfers its canvas; every other renderer receives closed pictures. */
export function postDrawingTarget(
  worker: CanvasWorkerTarget,
  target: DrawingTarget,
  payload: Omit<Extract<SurfaceRequest, { op: "attach" }>, "canvas">,
): void {
  if (target.type === "drawing-command-stream") worker.postMessage({ ...payload, canvas: null });
  else postCanvasToWorker(worker, target, payload);
}
