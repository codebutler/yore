import type { CanvasPixels } from "../canvas-values-contract.ts";
import { createModuleWorker } from "../../make-worker.ts";

let worker: Worker | null = null;
let serial = 0;
const pending = new Map<
  number,
  {
    resolve: (pixels: Uint8ClampedArray | null) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();

function stopWorker(): void {
  worker?.terminate();
  worker = null;
  for (const item of pending.values()) {
    clearTimeout(item.timer);
    item.resolve(null);
  }
  pending.clear();
}

function decodeOffThread(
  bytes: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8ClampedArray | null> {
  try {
    if (!worker) {
      worker = createModuleWorker(new URL("./desktop-image.worker.ts", import.meta.url));
      worker.onmessage = ({
        data,
      }: MessageEvent<{ id: number; pixels?: Uint8ClampedArray; error?: string }>) => {
        const item = pending.get(data.id);
        if (!item) return;
        pending.delete(data.id);
        clearTimeout(item.timer);
        item.resolve(data.pixels instanceof Uint8ClampedArray ? data.pixels : null);
      };
      worker.onerror = stopWorker;
      worker.onmessageerror = stopWorker;
    }
    const id = ++serial;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        stopWorker();
      }, 5000);
      pending.set(id, { resolve, timer });
      try {
        const current = worker;
        if (!current) throw new Error("Desktop decoder worker stopped before submission");
        current.postMessage({ id, bytes, width, height });
      } catch {
        stopWorker();
      }
    });
  } catch {
    stopWorker();
    return Promise.resolve(null);
  }
}

/** Browser PNG decode for a remote framebuffer. The caller owns the RGBA copy. */
export async function decodeDesktopPng(
  bytes: Uint8Array,
  width: number,
  height: number,
): Promise<CanvasPixels> {
  const owned = new Uint8Array(bytes);
  const offThread = await decodeOffThread(owned, width, height);
  if (offThread && offThread.length === width * height * 4)
    return { width, height, data: offThread };
  const image = await createImageBitmap(new Blob([owned], { type: "image/png" }));
  try {
    if (image.width !== width || image.height !== height)
      throw new Error("Remote frame dimensions do not match its header");
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Remote frame decoder is unavailable");
    ctx.drawImage(image, 0, 0);
    return { width, height, data: ctx.getImageData(0, 0, width, height).data };
  } finally {
    image.close();
  }
}
