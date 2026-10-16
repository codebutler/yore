// sdk/platform/canvas.ts — closed canvas values and platform capabilities.
//
// A retained Canvas exposes pixel blits and an opaque worker transfer token. Native drawing surfaces remain entirely inside the renderer.

import type { CanvasPixels, CanvasWorkerTransfer } from "./renderer/canvas-values-contract.ts";
import {
  isNativeWorkerSurface,
  type NativeWorkerSurface,
} from "./renderer/worker-surface-contract.ts";
import { WORKER_FRAME_PORTS } from "../std/worker-frame-protocol.ts";
import { pngDataUrlFromRgba } from "./pixels-png.ts";

interface WorkerBinding {
  readonly surface: OffscreenCanvas | NativeWorkerSurface;
  readonly framePort?: MessagePort;
}
const workerTransfers = new WeakMap<object, WorkerBinding>();

export interface CanvasWorkerTarget {
  postMessage(message: object, transfer?: Transferable[]): void;
}

export function registerCanvasWorkerTransfer(
  transfer: CanvasWorkerTransfer,
  canvas: OffscreenCanvas,
): void {
  workerTransfers.set(transfer, { surface: canvas });
}

/** Browser Skia receives snapshots over a bounded port while the worker owns
 * its OffscreenCanvas. The port is private to this platform bridge. */
export function registerBrowserWorkerSurface(
  transfer: CanvasWorkerTransfer,
  canvas: OffscreenCanvas,
  framePort: MessagePort,
): void {
  workerTransfers.set(transfer, { surface: canvas, framePort });
}

/** A native renderer's worker surface: the worker receives the descriptor
 *  (structured-cloned, nothing transferred) in place of an OffscreenCanvas. */
export function registerNativeWorkerSurface(
  transfer: CanvasWorkerTransfer,
  surface: NativeWorkerSurface,
  framePort?: MessagePort,
): void {
  workerTransfers.set(transfer, { surface, framePort });
}

/** Allocate a detached worker canvas without exposing the native object. */
export function createWorkerCanvas(width: number, height: number): CanvasWorkerTransfer {
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.floor(width)),
    Math.max(1, Math.floor(height)),
  );
  const transfer = {
    type: "canvas-worker-transfer" as const,
    width: canvas.width,
    height: canvas.height,
    displayPaced: false, // detached: never shown by a compositing renderer
  };
  registerCanvasWorkerTransfer(transfer, canvas);
  return transfer;
}

/** Post a semantic worker payload while the platform bridge attaches the
 * renderer-owned transferable canvas. */
export function postCanvasToWorker<T extends object>(
  worker: CanvasWorkerTarget,
  transfer: CanvasWorkerTransfer,
  payload: T,
  extraTransfer: Transferable[] = [],
  additional: Record<string, CanvasWorkerTransfer> = {},
): void {
  postCanvasBindingsToWorker(worker, payload, { canvas: transfer, ...additional }, extraTransfer);
}

/** Post a payload with named renderer-owned canvas bindings. The names are
 * protocol fields, while the native transferables remain private to this
 * platform bridge. This variant is used by protocols with no primary canvas
 * field (for example Wine's dropdown surface). */
export function postCanvasBindingsToWorker<T extends object>(
  worker: CanvasWorkerTarget,
  payload: T,
  bindings: Record<string, CanvasWorkerTransfer>,
  extraTransfer: Transferable[] = [],
): void {
  const attached = { ...payload } as T;
  const nativeFields = attached as unknown as Record<string, OffscreenCanvas | NativeWorkerSurface>;
  const transferables = [...extraTransfer];
  const framePorts: Record<string, MessagePort> = {};
  for (const [key, token] of Object.entries(bindings)) {
    const binding = workerTransfers.get(token);
    if (!binding) throw new Error(`Canvas worker transfer is no longer available: ${key}`);
    nativeFields[key] = binding.surface;
    // A native surface descriptor is plain data: cloned, never transferred.
    if (!isNativeWorkerSurface(binding.surface)) transferables.push(binding.surface);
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

/** Encode a small in-memory bitmap as a synchronous cursor `data:` URL.
 * Browser hosts use a detached scratch canvas; native hosts encode PNG bytes
 * directly because they have no document canvas. */
export function dataUrlFromPixels(data: CanvasPixels): string {
  if (typeof document === "undefined")
    return pngDataUrlFromRgba(data.width, data.height, data.data);
  const scratch = document.createElement("canvas");
  scratch.width = data.width;
  scratch.height = data.height;
  const ctx = scratch.getContext("2d");
  if (!ctx) return "";
  ctx.putImageData(new ImageData(new Uint8ClampedArray(data.data), data.width, data.height), 0, 0);
  return scratch.toDataURL();
}

const pixelUrls = new WeakMap<CanvasPixels, string>();
/** `dataUrlFromPixels`, encoded once per pixels value (a glyph repaints often;
 *  a program that changes its image hands over a new value). */
export function cachedDataUrlFromPixels(data: CanvasPixels): string {
  let url = pixelUrls.get(data);
  if (url === undefined) pixelUrls.set(data, (url = dataUrlFromPixels(data)));
  return url;
}

/** The natural size of the image at an address (SVG included), decoded by
 *  the platform's image decoder. */
export function measureImage(src: string): Promise<{ width: number; height: number }> {
  if (typeof Image === "undefined")
    return Promise.reject(new Error("measureImage: source requires a browser image decoder"));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error("measureImage: image failed to load"));
    img.src = src;
  });
}
