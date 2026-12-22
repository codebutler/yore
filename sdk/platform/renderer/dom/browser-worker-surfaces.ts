// Browser Skia's worker Canvas transport. A worker keeps its OffscreenCanvas;
// completed snapshots arrive on a private MessagePort and are imported only
// when the renderer accepts a frame. At most one undrawn bitmap is retained.
import type { CanvasKit } from "../../../../vendor/canvaskit/canvaskit.cjs";
import { registerBrowserWorkerSurface } from "../../browser-canvas-worker-transfer.ts";
import type { SkiaWorkerSurfaces } from "../skia-renderer.ts";

export interface BrowserWorkerSurfaces extends SkiaWorkerSurfaces {
  dispose(): void;
}

export function createBrowserWorkerSurfaces(kit: CanvasKit): BrowserWorkerSurfaces {
  const leases = new Set<() => void>();
  let disposed = false;
  return {
    painterSurfaces: true,
    open(width, height, context: string, onFrame) {
      if (disposed) throw new Error("Browser worker surfaces are disposed");
      if (
        context !== "offscreen" &&
        context !== "webgl" &&
        context !== "webgl2" &&
        context !== "webgl-or-software"
      )
        throw new Error("Unsupported browser worker surface context");
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        width * height > 16_777_216
      )
        throw new Error("Worker canvas dimensions exceed the browser frame budget");
      const canvas = new OffscreenCanvas(width, height);
      const channel = new MessageChannel();
      const transfer = {
        type: "canvas-worker-transfer" as const,
        width,
        height,
        displayPaced: true,
      };
      registerBrowserWorkerSurface(transfer, canvas, channel.port2);
      let open = true;
      let pending: ImageBitmap | null = null;
      channel.port1.onmessage = (event: MessageEvent<unknown>) => {
        const message = event.data;
        if (
          !message ||
          typeof message !== "object" ||
          !("type" in message) ||
          message.type !== "frame" ||
          !("bitmap" in message)
        )
          return;
        if (!(message.bitmap instanceof ImageBitmap)) return;
        const bitmap = message.bitmap;
        if (
          !open ||
          bitmap.width < 1 ||
          bitmap.height < 1 ||
          bitmap.width * bitmap.height > 16_777_216
        ) {
          bitmap.close();
        } else {
          pending?.close();
          pending = bitmap;
          try {
            onFrame();
          } catch (error) {
            console.error("[worker-frame] import failed", error);
          }
        }
        if (open) channel.port1.postMessage({ type: "ack" });
      };
      channel.port1.start();
      const close = () => {
        if (!open) return;
        open = false;
        leases.delete(close);
        pending?.close();
        pending = null;
        channel.port1.postMessage({ type: "stop" });
        channel.port1.close();
        channel.port2.close();
      };
      leases.add(close);
      return {
        transfer,
        take() {
          if (!open || !pending) return null;
          const bitmap = pending;
          pending = null;
          try {
            return kit.MakeImageFromCanvasImageSource(bitmap);
          } finally {
            bitmap.close();
          }
        },
        close,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const close of leases) close();
    },
  };
}
