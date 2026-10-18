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

export interface CanvasImageHost {
  dataUrlFromPixels(data: CanvasPixels): string;
  measureImage(src: string): Promise<{ width: number; height: number }>;
}

let imageHost: CanvasImageHost | null = null;
export function bindCanvasImageHost(host: CanvasImageHost): () => void {
  if (imageHost) throw new Error("Canvas image host is already bound");
  imageHost = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (imageHost === host) imageHost = null;
  };
}

/** Encode a small in-memory bitmap as a synchronous cursor `data:` URL. */
export function dataUrlFromPixels(data: CanvasPixels): string {
  return (
    imageHost?.dataUrlFromPixels(data) ?? pngDataUrlFromRgba(data.width, data.height, data.data)
  );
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
  return (
    imageHost?.measureImage(src) ??
    Promise.reject(new Error("measureImage: source requires an image decoder"))
  );
}
