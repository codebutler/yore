import { createModuleWorker } from "../make-worker.ts";
import type { NativeFontAssets } from "../font-assets.ts";
import type { TypographyState } from "./types.ts";
import type { ParagraphMetrics, StyledParagraph } from "./skia-paragraph.ts";
import type { WrapBand } from "./float-wrap.ts";

export interface MeasureWorkerInit {
  readonly type: "init";
  readonly root: string;
  readonly fonts: NativeFontAssets<NonNullable<TypographyState["family"]>>;
}
export interface MeasureRequest {
  readonly type: "measure";
  readonly id: number;
  readonly text: string;
  readonly style: TypographyState;
  readonly width?: number;
  readonly styled: StyledParagraph | null;
  readonly wrap: readonly WrapBand[] | null;
}

/** Cold WASM/font loading gets a minute; shaping gets another millisecond
 * per UTF-16 unit (118K: ~3 minutes, 3MB: ~50 minutes). A stalled worker still
 * retires eventually, without a fixed 60s cutoff for large valid requests. */
export function measureTimeoutMs(length: number): number {
  return 60_000 + length;
}

/** The deferred-measure queue submits one request at a time. Disposal and
 * font changes terminate old shaping rather than waiting for it. */
export class SkiaMeasureThread {
  #worker: Worker | null = null;
  #next = 0;
  #disposed = false;
  readonly #pending = new Map<
    number,
    {
      resolve: (metrics: ParagraphMetrics) => void;
      reject: (error: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(
    readonly fonts: MeasureWorkerInit["fonts"],
    readonly timeout = measureTimeoutMs,
  ) {}
  measure(request: Omit<MeasureRequest, "type" | "id">): Promise<ParagraphMetrics> {
    if (this.#disposed) return Promise.reject(new Error("Text measurement worker is disposed"));
    if (!this.#worker) {
      const worker = createModuleWorker(new URL("./skia-measure-worker.ts", import.meta.url));
      this.#worker = worker;
      worker.onmessage = ({
        data,
      }: MessageEvent<{ id: number; metrics: ParagraphMetrics; error?: string }>) => {
        if (this.#worker !== worker) return;
        if (data.error) {
          this.#fail(new Error(data.error));
          return;
        }
        const pending = this.#pending.get(data.id);
        if (!pending) return;
        this.#pending.delete(data.id);
        clearTimeout(pending.timer);
        pending.resolve(data.metrics);
      };
      worker.onerror = (error) => {
        if (this.#worker === worker) this.#fail(new Error(error.message));
      };
      worker.onmessageerror = () => {
        if (this.#worker === worker)
          this.#fail(new Error("Invalid text measurement worker message"));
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
      const timeout = this.timeout(request.text.length);
      const timer = setTimeout(
        () => this.#fail(new Error(`Text measurement exceeded ${timeout}ms`)),
        timeout,
      );
      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#worker!.postMessage({ ...request, type: "measure", id } satisfies MeasureRequest);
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
    this.#fail(new Error("Text measurement worker is disposed"));
  }
}
