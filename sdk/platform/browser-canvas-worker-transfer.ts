import { registerCanvasWorkerBinding } from "./canvas-worker-bridge.ts";
import type { CanvasWorkerTransfer } from "./renderer/canvas-values-contract.ts";

/** DOM canvas handed to a worker; ownership of the surface transfers. */
export function registerCanvasWorkerTransfer(
  transfer: CanvasWorkerTransfer,
  canvas: OffscreenCanvas,
  presented?: () => boolean,
): void {
  registerCanvasWorkerBinding(transfer, { surface: canvas, transferables: [canvas], presented });
}

/** Browser Skia also gives the worker a private frame-publishing port. */
export function registerBrowserWorkerSurface(
  transfer: CanvasWorkerTransfer,
  canvas: OffscreenCanvas,
  framePort: MessagePort,
  presented?: () => boolean,
): void {
  registerCanvasWorkerBinding(transfer, {
    surface: canvas,
    transferables: [canvas],
    framePort,
    presented,
  });
}
