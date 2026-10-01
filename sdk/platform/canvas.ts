// sdk/platform/canvas.ts — closed canvas values and platform capabilities.
//
// A retained Canvas exposes scene values, pixel blits, and an opaque worker
// transfer token. Native drawing surfaces remain entirely inside the renderer.

import type { Rect } from "./renderer/dom/dom.ts";
import type { CanvasPrimitive } from "./renderer/types.ts";
import type {
  CanvasImage,
  CanvasPixels,
  CanvasWorkerTransfer,
} from "./renderer/canvas-values-contract.ts";

const workerTransfers = new WeakMap<object, OffscreenCanvas>();

export interface CanvasWorkerTarget {
  postMessage(message: object, transfer?: Transferable[]): void;
}

export function registerCanvasWorkerTransfer(
  transfer: CanvasWorkerTransfer,
  canvas: OffscreenCanvas,
): void {
  workerTransfers.set(transfer, canvas);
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
  const nativeFields = attached as unknown as Record<string, OffscreenCanvas>;
  const transferables = [...extraTransfer];
  for (const [key, token] of Object.entries(bindings)) {
    const canvas = workerTransfers.get(token);
    if (!canvas) throw new Error(`Canvas worker transfer is no longer available: ${key}`);
    nativeFields[key] = canvas;
    transferables.push(canvas);
  }
  worker.postMessage(attached, transferables);
}

/** The on-screen box of a canvas, in CSS pixels, plus the `devicePixelRatio`
 *  in effect — the two numbers a caller multiplies to pick a crisp backing-store
 *  resolution (`round(width * dpr)` device pixels). The DOM-free read of
 *  `clientWidth`/`clientHeight` + `devicePixelRatio` a canvas driver hand-rolls
 *  at every resize. */
export interface CanvasBox {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

/** DOM-free drawing subset implemented by the GUI `Canvas` Widget. */
export interface CanvasSurface {
  scene(primitives: readonly CanvasPrimitive[], width: number, height: number): void;
  blitPixels(
    data: CanvasPixels,
    x: number,
    y: number,
    dirty?: readonly [number, number, number, number],
  ): void;
  dpr(): number;
  setBacking(w: number, h: number): void;
  clientBox(): CanvasBox;
  clientRect(): Rect;
  fitBackingToClientBox(): CanvasBox;
  measureText(
    text: string,
    size: number,
    family?: "ui" | "mono" | "display",
    weight?: "normal" | "bold" | number,
  ): number;
}

/** Encode `data` as a `data:` URL via a detached scratch `<canvas>` — for
 *  building a CSS `cursor: url(...)` from a small in-memory bitmap (a
 *  worker-hosted engine's own cursor image — Executor's classic 16×16 Mac
 *  cursor block). `toDataURL` is `HTMLCanvasElement`-only (no OffscreenCanvas
 *  equivalent, and it must be synchronous here), so the scratch canvas stays
 *  native and is never attached to any host. */
export function dataUrlFromPixels(data: CanvasPixels): string {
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

/** Decode an image source into a renderer-neutral image value. */
export function decodeImage(src: string): Promise<CanvasImage> {
  if (typeof Image === "undefined")
    return Promise.reject(new Error("decodeImage: source requires a browser image decoder"));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () =>
      resolve({
        type: "image",
        src,
        width: img.naturalWidth,
        height: img.naturalHeight,
      });
    img.onerror = () => reject(new Error("decodeImage: image failed to load"));
    img.src = src;
  });
}

/** Snapshot a host-owned canvas into the semantic image value consumed by a
 * renderer. DOM capture code may own the source element, but callers only
 * receive the closed image contract. */
export function imageFromCanvasElement(canvas: HTMLCanvasElement): Promise<CanvasImage> {
  return decodeImage(canvas.toDataURL());
}
