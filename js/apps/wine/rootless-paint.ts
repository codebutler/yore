// rootless-paint.ts — thin main-thread client for rootless-paint-worker.ts.
// Spawns one module worker per rootless-host instance; transfers canvas surfaces
// handles and BGRA frames so the main thread never runs putImageData (#859).

import { postCanvasToWorker, type CanvasWorkerTarget } from "../../../sdk/platform/canvas.ts";
import type { CanvasWorkerTransfer } from "../../../sdk/platform/renderer/canvas-values-contract.ts";

export interface RootlessPaintClient {
  /** `canvas.displayPaced` travels with the adopt, so the worker reports
   *  uploads only when a compositing renderer needs them. */
  adopt(hwnd: number, canvas: CanvasWorkerTransfer, w: number, h: number): void;
  /** `pixels` is copied+transferred — safe to pass a view into a reused scratch. */
  flush(
    hwnd: number,
    x: number,
    y: number,
    w: number,
    h: number,
    pitch: number,
    pixels: Uint8Array,
  ): void;
  resize(hwnd: number, w: number, h: number): void;
  drop(hwnd: number): void;
  dispose(): void;
  setSkipUpload(enabled: boolean): void;
}

/** `onPainted(hwnd)`: the worker uploaded new pixels for that window. */
export function createRootlessPaintClient(
  onPainted: (hwnd: number) => void = () => {},
): RootlessPaintClient {
  let worker: Worker | null = null;

  function getWorker(): Worker {
    if (!worker) {
      worker = new Worker(new URL("./rootless-paint-worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = (ev: MessageEvent<{ type: "painted"; hwnd: number }>) => {
        if (ev.data?.type === "painted") onPainted(ev.data.hwnd);
      };
      worker.onerror = (e) => {
        console.error("[bw-paint] worker error", e.message);
        worker?.terminate();
        worker = null;
      };
    }
    return worker;
  }

  return {
    adopt(hwnd, canvas, w, h) {
      postCanvasToWorker(getWorker() as CanvasWorkerTarget, canvas, {
        type: "adopt",
        hwnd,
        w,
        h,
        displayPaced: canvas.displayPaced,
      });
    },
    flush(hwnd, x, y, w, h, pitch, pixels) {
      // Own copy: wm-servicer reuses one scratch across rounds; queued flushes
      // already slice, but the live path must not transfer a shared buffer.
      const copy = pixels.slice();
      getWorker().postMessage({ type: "flush", hwnd, x, y, w, h, pitch, pixels: copy.buffer }, [
        copy.buffer,
      ]);
    },
    resize(hwnd, w, h) {
      getWorker().postMessage({ type: "resize", hwnd, w, h });
    },
    drop(hwnd) {
      worker?.postMessage({ type: "drop", hwnd });
    },
    dispose() {
      if (!worker) return;
      try {
        worker.postMessage({ type: "dispose" });
      } catch {
        /* ignore */
      }
      worker.terminate();
      worker = null;
    },
    setSkipUpload(enabled) {
      getWorker().postMessage({ type: "setSkipUpload", enabled });
    },
  };
}
