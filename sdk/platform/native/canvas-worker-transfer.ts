import { registerCanvasWorkerBinding } from "../canvas-worker-bridge.ts";
import type { CanvasWorkerTransfer } from "../renderer/canvas-values-contract.ts";
import type { NativeWorkerSurface } from "../renderer/worker-surface-contract.ts";

/** Native surface descriptors are cloneable data, not transferables. */
export function registerNativeWorkerSurface(
  transfer: CanvasWorkerTransfer,
  surface: NativeWorkerSurface,
  framePort?: MessagePort,
): void {
  registerCanvasWorkerBinding(transfer, { surface, transferables: [], framePort });
}
