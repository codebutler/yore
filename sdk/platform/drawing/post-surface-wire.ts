import type { CanvasWorkerTarget } from "../canvas-worker-bridge.ts";
import { postCanvasToWorker } from "../canvas-worker-bridge.ts";
import type { SurfaceRequest } from "./thread.ts";

/** Resolve only at a concrete host's send boundary, preserving the existing
 * canvas/frame-port transfer and genuine command-stream transport. */
export function postSurfaceAttachment(
  worker: CanvasWorkerTarget,
  message: Extract<SurfaceRequest, { readonly op: "attach" }>,
  transfer: readonly ArrayBuffer[],
): void {
  const { target, ...payload } = message;
  if (target.type === "drawing-command-stream")
    worker.postMessage({ ...payload, canvas: null }, [...transfer]);
  else postCanvasToWorker(worker, target, payload, [...transfer]);
}
