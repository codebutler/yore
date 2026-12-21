import type { CanvasWorkerTarget } from "../canvas-worker-bridge.ts";
import { postCanvasToWorker } from "../canvas-worker-bridge.ts";
import { flagLog } from "../perf-debug.ts";
import { ATTACH_DEBUG, kitModule } from "./kit-module.ts";
import type { SurfaceRequest } from "./thread.ts";

/** Resolve only at a concrete host's send boundary, preserving the existing
 * canvas/frame-port transfer and genuine command-stream transport.
 *
 * This is the CanvasKit workers' boundary (the browser's and the Bun
 * desktop's painter and Wren workers), so the page's compiled CanvasKit
 * joins the attach here and nowhere else: a host whose drawing workers draw
 * with its own Skia (the packaged and iOS executables) never compiles it and
 * never sends it (#2894). */
export function postSurfaceAttachment(
  worker: CanvasWorkerTarget,
  message: Extract<SurfaceRequest, { readonly op: "attach" }>,
  transfer: readonly ArrayBuffer[],
): void {
  const { target, ...rest } = message;
  const kit = kitModule(message.root);
  flagLog(ATTACH_DEBUG, "canvas-attach", "canvaskit worker attach", {
    surface: message.surface,
    target: target.type,
    kitModule: kit !== null,
  });
  const payload = kit ? { ...rest, kitModule: kit } : rest;
  if (target.type === "drawing-command-stream")
    worker.postMessage({ ...payload, canvas: null }, [...transfer]);
  else postCanvasToWorker(worker, target, payload, [...transfer]);
}
