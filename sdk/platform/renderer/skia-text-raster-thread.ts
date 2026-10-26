import { createModuleWorker } from "../make-worker.ts";
import { measureTimeoutMs, type MeasureWorkerInit } from "./skia-measure-thread.ts";
import type { ParagraphSelection } from "./skia-paragraph.ts";
import type { RasterParagraphInput, TextRasterTile, TextRasterResult } from "./skia-text-raster.ts";

export interface TextRasterRequest {
  readonly type: "raster";
  readonly id: number;
  readonly input: RasterParagraphInput;
  readonly tile: TextRasterTile;
  readonly selection: ParagraphSelection | null;
}

/** Serialized by the tile queue; worker failure retires both native layouts
 * and fonts. A later request can retry in a freshly initialized worker. */
export class SkiaTextRasterThread {
  #worker: Worker | null = null;
  #next = 0;
  #disposed = false;
  readonly #pending = new Map<
    number,
    {
      resolve(value: TextRasterResult): void;
      reject(error: unknown): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(
    readonly fonts: MeasureWorkerInit["fonts"],
    readonly timeout = measureTimeoutMs,
  ) {}
  raster(
    input: RasterParagraphInput,
    tile: TextRasterTile,
    selection: ParagraphSelection | null,
  ): Promise<TextRasterResult> {
    if (this.#disposed) return Promise.reject(new Error("Text raster worker is disposed"));
    if (!this.#worker) {
      const worker = createModuleWorker(new URL("./skia-text-raster-worker.ts", import.meta.url));
      this.#worker = worker;
      worker.onmessage = ({
        data,
      }: MessageEvent<{ id: number; result?: TextRasterResult; error?: string }>) => {
        if (this.#worker !== worker) return;
        if (data.error) {
          this.#fail(new Error(data.error));
          return;
        }
        const pending = this.#pending.get(data.id);
        if (!pending) return;
        if (!data.result) {
          this.#fail(new Error("Invalid text raster worker response"));
          return;
        }
        this.#pending.delete(data.id);
        clearTimeout(pending.timer);
        pending.resolve(data.result);
      };
      worker.onerror = (error) => {
        if (this.#worker === worker) this.#fail(new Error(error.message));
      };
      worker.onmessageerror = () => {
        if (this.#worker === worker) this.#fail(new Error("Invalid text raster message"));
      };
      try {
        worker.postMessage({
          type: "init",
          root: new URL("../../../", import.meta.url).href,
          fonts: this.fonts,
        } satisfies MeasureWorkerInit);
      } catch (error) {
        this.#fail(error);
        return Promise.reject(error);
      }
    }
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      const timeout = this.timeout(input.text.length);
      const timer = setTimeout(
        () => this.#fail(new Error(`Text raster exceeded ${timeout}ms`)),
        timeout,
      );
      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#worker!.postMessage({
          type: "raster",
          id,
          input,
          tile,
          selection,
        } satisfies TextRasterRequest);
      } catch (error) {
        this.#fail(error);
      }
    });
  }
  #fail(error: unknown): void {
    this.#worker?.terminate();
    this.#worker = null;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }
  dispose(): void {
    this.#disposed = true;
    this.#fail(new Error("Text raster worker is disposed"));
  }
}
