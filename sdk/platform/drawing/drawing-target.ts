import type { DrawingTarget, SurfaceRequest } from "./thread.ts";

/** The selected worker host realizes the renderer's target before crossing
 * its native transport. Shared callers never receive that surface. */
export function postDrawingTarget(
  worker: { postMessage(message: SurfaceRequest): void },
  target: DrawingTarget,
  payload: Omit<Extract<SurfaceRequest, { op: "attach" }>, "target">,
): void {
  worker.postMessage({ ...payload, target });
}
