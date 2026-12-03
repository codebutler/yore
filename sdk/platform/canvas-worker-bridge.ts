// Concrete browser/Bun renderer transfer bridge. Image operations and shared
// drawing protocols never import native surface or transferable objects.
import { workerBitmapForwarder } from "./worker-frame-publisher.ts";
import type { CanvasWorkerTransfer } from "./renderer/canvas-values-contract.ts";
import { WORKER_FRAME_PORTS } from "../std/worker-frame-protocol.ts";

interface WorkerBinding {
  readonly surface: unknown;
  readonly transferables: readonly Transferable[];
  readonly framePort?: MessagePort;
  readonly presented?: () => boolean;
}
const workerTransfers = new WeakMap<object, WorkerBinding>();

export interface CanvasWorkerTarget {
  postMessage(message: object, transfer?: Transferable[]): void;
}

/** Register an opaque renderer-owned worker surface. The browser adapter
 * transfers its OffscreenCanvas; the native adapter clones its descriptor. */
export function registerCanvasWorkerBinding(
  transfer: CanvasWorkerTransfer,
  binding: WorkerBinding,
): void {
  workerTransfers.set(transfer, binding);
}

/** A compositor can answer for its own occlusion and live preview state.
 * Self-presented surfaces leave this decision to their window host. */
export function canvasWorkerPresented(transfer: CanvasWorkerTransfer): boolean | undefined {
  return workerTransfers.get(transfer)?.presented?.();
}

/** Post a semantic worker payload while the platform bridge attaches the
 * renderer-owned transferable canvas. */
export function postCanvasToWorker(
  worker: CanvasWorkerTarget,
  transfer: CanvasWorkerTransfer,
  payload: object,
  extraTransfer: Transferable[] = [],
  additional: Record<string, CanvasWorkerTransfer> = {},
): void {
  postCanvasBindingsToWorker(worker, payload, { canvas: transfer, ...additional }, extraTransfer);
}

/** Post a payload with named renderer-owned canvas bindings. The names are
 * protocol fields, while the native transferables remain private to this
 * platform bridge. This variant is used by protocols with no primary canvas
 * field (for example Wine's dropdown surface). */
export function postCanvasBindingsToWorker(
  worker: CanvasWorkerTarget,
  payload: object,
  bindings: Record<string, CanvasWorkerTransfer>,
  extraTransfer: Transferable[] = [],
): void {
  const attached = { ...payload };
  const nativeFields = attached as unknown as Record<string, unknown>;
  const transferables = [...extraTransfer];
  const framePorts: Record<string, MessagePort> = {};
  for (const [key, token] of Object.entries(bindings)) {
    const binding = workerTransfers.get(token);
    if (!binding) throw new Error(`Canvas worker transfer is no longer available: ${key}`);
    nativeFields[key] = binding.surface;
    transferables.push(...binding.transferables);
    if (binding.framePort) {
      framePorts[key] = binding.framePort;
      transferables.push(binding.framePort);
    }
  }
  if (Object.keys(framePorts).length) {
    if (WORKER_FRAME_PORTS in nativeFields)
      throw new Error("Canvas frame ports conflict with a worker payload field");
    (attached as Record<string, unknown>)[WORKER_FRAME_PORTS] = framePorts;
  }
  worker.postMessage(attached, transferables);
}

/** Present bitmaps already transferred from a guest renderer. */
export function canvasWorkerBitmapSink(token: CanvasWorkerTransfer) {
  const binding = workerTransfers.get(token);
  if (!binding) throw new Error("Missing worker canvas binding");
  if (binding.framePort) {
    const forward = workerBitmapForwarder(
      { [WORKER_FRAME_PORTS]: { canvas: binding.framePort } },
      "canvas",
      true,
    );
    if (forward) return { present: forward, stop: forward.stop };
  }
  const canvas = binding.surface as OffscreenCanvas;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Missing GPU presentation context");
  return {
    stop: () => {},
    present(bitmap: ImageBitmap) {
      try {
        if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
        if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
        context.drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
    },
  };
}
