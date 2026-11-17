import { createModuleWorker } from "./make-worker.ts";
import { applyTiles, maximumTileBytes } from "./desktop-tiles.ts";
import { inflateTiles } from "./desktop-tile-compression.ts";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

/** Session-owned tile reconstruction. The worker keeps its own acknowledged
 * base; a failed worker falls back to the same validated tile decoder. */
export class DesktopTileDecoder {
  #worker: Worker | null = null;
  #base: CanvasPixels | null = null;
  #pending: {
    id: number;
    generation: number;
    bytes: Uint8Array;
    encoding: "tiles" | "tiles-deflate";
    resolve: (pixels: CanvasPixels | null) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  #generation = 0;
  #serial = 0;
  #closed = false;

  constructor() {
    try {
      const worker = createModuleWorker(
        new URL("./desktop-tile-decoder.worker.ts", import.meta.url),
      );
      worker.onmessage = ({
        data,
      }: MessageEvent<{
        generation: number;
        id: number;
        pixels?: CanvasPixels | null;
        error?: string;
      }>) => {
        const pending = this.#pending;
        if (!pending || pending.id !== data.id || pending.generation !== data.generation) return;
        clearTimeout(pending.timer);
        this.#pending = null;
        if (data.error) {
          this.#fail(data.error);
          void this.#fallback(pending.bytes, pending.encoding).then(pending.resolve);
          return;
        }
        const pixels = data.pixels;
        if (pixels === null) {
          pending.resolve(null);
          return;
        }
        if (
          !pixels ||
          !this.#base ||
          pixels.width !== this.#base.width ||
          pixels.height !== this.#base.height ||
          !(pixels.data instanceof Uint8ClampedArray) ||
          pixels.data.length !== pixels.width * pixels.height * 4
        ) {
          this.#fail("invalid tile decoder reply");
          void this.#fallback(pending.bytes, pending.encoding).then(pending.resolve);
          return;
        }
        this.#base = pixels;
        pending.resolve(pixels);
      };
      worker.onerror = (event) => {
        this.#fail(event.message || "worker failed");
      };
      worker.onmessageerror = () => {
        this.#fail("worker reply could not be read");
      };
      this.#worker = worker;
    } catch (error) {
      console.warn("[remote-desktop] tile decoder worker unavailable", error);
    }
  }

  reset(pixels: CanvasPixels | null): void {
    if (this.#closed) return;
    const pending = this.#pending;
    if (pending) {
      clearTimeout(pending.timer);
      pending.resolve(null);
      this.#pending = null;
    }
    this.#base = pixels;
    const generation = ++this.#generation;
    if (!this.#worker) return;
    try {
      const copy = pixels
        ? { width: pixels.width, height: pixels.height, data: new Uint8ClampedArray(pixels.data) }
        : null;
      this.#worker.postMessage(
        { type: "seed", generation, pixels: copy },
        copy ? [copy.data.buffer] : [],
      );
    } catch (error) {
      this.#fail(error);
    }
  }

  apply(
    bytes: Uint8Array,
    encoding: "tiles" | "tiles-deflate" = "tiles",
  ): Promise<CanvasPixels | null> {
    if (this.#closed || !this.#base) return Promise.resolve(null);
    const worker = this.#worker;
    if (!worker) return this.#fallback(bytes, encoding);
    if (this.#pending) throw new Error("Remote tile decoder already has a frame");
    const id = ++this.#serial;
    const generation = this.#generation;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#fail("tile decoder timed out");
      }, 5000);
      this.#pending = { id, generation, bytes, encoding, resolve, timer };
      try {
        worker.postMessage({ type: "apply", generation, id, bytes, encoding });
      } catch (error) {
        this.#fail(error);
      }
    });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#worker?.terminate();
    this.#worker = null;
    const pending = this.#pending;
    if (pending) {
      clearTimeout(pending.timer);
      pending.resolve(null);
      this.#pending = null;
    }
    this.#base = null;
  }

  async #fallback(
    bytes: Uint8Array,
    encoding: "tiles" | "tiles-deflate",
  ): Promise<CanvasPixels | null> {
    const base = this.#base;
    if (!base) return null;
    const raw =
      encoding === "tiles-deflate"
        ? await inflateTiles(bytes, maximumTileBytes(base.width, base.height))
        : bytes;
    const decoded = raw && this.#base === base ? applyTiles(base, raw) : null;
    if (decoded) this.#base = decoded;
    return decoded;
  }

  #fail(error: unknown): void {
    if (!this.#worker) return;
    console.warn("[remote-desktop] tile decoder worker failed; decoding locally", error);
    this.#worker.terminate();
    this.#worker = null;
    const pending = this.#pending;
    if (pending) {
      clearTimeout(pending.timer);
      this.#pending = null;
      void this.#fallback(pending.bytes, pending.encoding).then(pending.resolve);
    }
  }
}
