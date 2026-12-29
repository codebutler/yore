import { createModuleWorker } from "./make-worker.ts";
import type { DesktopCaptureBitmap, DesktopCapturePart } from "./desktop-capture.ts";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

/** One session's off-thread tile comparison. A failed worker degrades to PNG keyframes. */
export class DesktopTileEncoder {
  #worker: Worker | null = null;
  #pending: {
    id: number;
    kind: "tiles" | "png";
    resolve: (patch: Uint8Array | null) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  #serial = 0;
  #compressed: Uint8Array | null = null;

  constructor() {
    try {
      const worker = createModuleWorker(
        new URL("./desktop-tile-encoder.worker.ts", import.meta.url),
      );
      worker.onmessage = ({
        data,
      }: MessageEvent<{
        id: number;
        patch?: Uint8Array | null;
        compressed?: Uint8Array | null;
        png?: Uint8Array;
        error?: string;
      }>) => {
        const pending = this.#pending;
        if (!pending || pending.id !== data.id) return;
        clearTimeout(pending.timer);
        this.#pending = null;
        if (
          data.error ||
          (pending.kind === "tiles" &&
            data.patch !== null &&
            !(data.patch instanceof Uint8Array)) ||
          (pending.kind === "png" && !(data.png instanceof Uint8Array))
        ) {
          this.#fail(data.error ?? "invalid worker reply");
          pending.resolve(null);
          return;
        }
        if (pending.kind === "png") {
          pending.resolve(data.png ?? null);
          return;
        }
        this.#compressed =
          data.compressed instanceof Uint8Array &&
          data.patch instanceof Uint8Array &&
          data.compressed.length < data.patch.length
            ? data.compressed
            : null;
        pending.resolve(data.patch ?? null);
      };
      worker.onerror = (event) => {
        this.#fail(event.message || "worker failed");
      };
      worker.onmessageerror = () => {
        this.#fail("worker reply could not be read");
      };
      this.#worker = worker;
    } catch (error) {
      console.warn("[remote-desktop] tile worker unavailable", error);
    }
  }

  get compressed(): Uint8Array | null {
    return this.#compressed;
  }

  /** `parts`: what alone differs from the picture encoded before, when that is
   *  known. */
  encode(
    pixels: CanvasPixels,
    compress = false,
    parts: readonly DesktopCapturePart[] | null = null,
  ): Promise<Uint8Array | null> {
    const data =
      pixels.data.byteOffset === 0 &&
      pixels.data.byteLength === pixels.data.buffer.byteLength &&
      pixels.data.buffer instanceof ArrayBuffer
        ? pixels.data
        : new Uint8ClampedArray(pixels.data);
    return this.#request(
      "tiles",
      (id) => ({
        id,
        pixels: { width: pixels.width, height: pixels.height, data },
        compress,
        parts,
      }),
      [data.buffer as ArrayBuffer],
    );
  }

  encodeBitmap(bitmap: DesktopCaptureBitmap, compress = false): Promise<Uint8Array | null> {
    return this.#request(
      "tiles",
      (id) => ({ id, bitmap, compress }),
      [bitmap as Transferable],
      bitmap,
    );
  }

  /** Encode the last compared frame on its worker, without copying it back
   * onto the desktop thread. Null asks the capture adapter to fall back. */
  encodePng(): Promise<Uint8Array | null> {
    return this.#request("png", (id) => ({ id, mode: "png" }), []);
  }

  #request(
    kind: "tiles" | "png",
    message: (id: number) => unknown,
    transfer: Transferable[],
    bitmap?: DesktopCaptureBitmap,
  ): Promise<Uint8Array | null> {
    this.#compressed = null;
    const worker = this.#worker;
    if (!worker) {
      bitmap?.close();
      return Promise.resolve(null);
    }
    if (this.#pending) throw new Error("Remote tile encoder already has a frame");
    const id = ++this.#serial;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#fail("tile worker timed out");
      }, 5000);
      this.#pending = { id, kind, resolve, timer };
      try {
        worker.postMessage(message(id), transfer);
      } catch (error) {
        bitmap?.close();
        this.#fail(error);
      }
    });
  }

  close(): void {
    this.#worker?.terminate();
    this.#worker = null;
    this.#compressed = null;
    if (this.#pending) clearTimeout(this.#pending.timer);
    this.#pending?.resolve(null);
    this.#pending = null;
  }

  #fail(error: unknown): void {
    if (!this.#worker) return;
    console.warn("[remote-desktop] tile worker failed; using PNG keyframes", error);
    this.close();
  }
}
