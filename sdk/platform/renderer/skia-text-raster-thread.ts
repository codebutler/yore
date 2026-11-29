import {
  EditingCapacity,
  EditingSelectionOverflow,
  EditingProtocolError,
} from "./skia-editing-proxy.ts";
import type {
  EditingQuery,
  EditingQueryCall,
  EditingQueryResult,
  EditingQueryResponse,
} from "./skia-editing-proxy.ts";
import { textRasterWorkerService } from "./renderer-workers.ts";
import type { HostWorker, OwnedHostWorker } from "../host-worker.ts";
import {
  measureTimeoutMs,
  type MeasureWorkerInit,
  type MeasureRequest,
} from "./skia-measure-thread.ts";
import type { ParagraphMetrics, ParagraphSelection } from "./skia-paragraph.ts";
import type { RasterParagraphInput, TextRasterTile, TextRasterResult } from "./skia-text-raster.ts";

export type TextRasterRequest =
  | {
      readonly type: "editing-query";
      readonly id: number;
      readonly input?: RasterParagraphInput;
      readonly layoutId: number;
      readonly calls: readonly EditingQueryCall[];
    }
  | {
      readonly type: "raster";
      readonly id: number;
      readonly input: RasterParagraphInput;
      readonly tile: TextRasterTile;
      readonly selection: ParagraphSelection | null;
    }
  | {
      readonly type: "measure";
      readonly id: number;
      readonly request: Omit<MeasureRequest, "type" | "id">;
      readonly input?: RasterParagraphInput;
    }
  | { readonly type: "drop"; readonly input: RasterParagraphInput; readonly layoutId?: number };

export type TextRasterResponse = {
  id: number;
  result?:
    | TextRasterResult
    | ParagraphMetrics
    | EditingQueryResult
    | readonly EditingQueryResponse[];
  error?: string;
  fatal?: boolean;
  capacity?: boolean;
  selection?: boolean;
};

type RasterWorker = HostWorker<TextRasterRequest | MeasureWorkerInit, TextRasterResponse>;

/** One CanvasKit heap owns measurement, retained layouts, pixels and geometry. */
export class SkiaTextRasterThread {
  #worker: RasterWorker | null = null;
  #owned: OwnedHostWorker<TextRasterRequest | MeasureWorkerInit, TextRasterResponse> | null = null;
  #next = 0;
  #nextLayout = 0;
  readonly #layouts = new Map<RasterParagraphInput, number>();
  #disposed = false;
  readonly #pending = new Map<
    number,
    {
      kind: "measure" | "raster" | "editing-query";
      resolve(
        value:
          | TextRasterResult
          | ParagraphMetrics
          | EditingQueryResult
          | readonly EditingQueryResponse[],
      ): void;
      reject(error: unknown): void;
      release(): void;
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
    return this.#request(
      { type: "raster", id: ++this.#next, input, tile, selection },
      input.text.length,
    ) as Promise<TextRasterResult>;
  }
  measure(
    request: Omit<MeasureRequest, "type" | "id">,
    input?: RasterParagraphInput,
    signal?: AbortSignal,
  ): Promise<ParagraphMetrics> {
    return this.#request(
      { type: "measure", id: ++this.#next, request, input },
      request.text.length,
      signal,
    ) as Promise<ParagraphMetrics>;
  }
  query(
    input: RasterParagraphInput,
    method: EditingQuery,
    args: readonly number[],
    signal?: AbortSignal,
  ): Promise<EditingQueryResult> {
    return this.queries(input, [{ method, args }], signal).then((results) => {
      const result = results[0];
      if (results.length !== 1 || result === undefined || result.method !== method)
        throw new EditingProtocolError("Mismatched editor geometry answer");
      return result.value;
    });
  }
  queries(
    input: RasterParagraphInput,
    calls: readonly EditingQueryCall[],
    signal?: AbortSignal,
  ): Promise<readonly EditingQueryResponse[]> {
    // Preserve the original native cancellation or operation failure identity for the owner.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    if (signal?.aborted) return Promise.reject(signal.reason);
    let layoutId = this.#layouts.get(input);
    const registration = layoutId === undefined ? input : undefined;
    if (layoutId === undefined) {
      layoutId = ++this.#nextLayout;
    }
    return this.#request(
      { type: "editing-query", id: ++this.#next, layoutId, input: registration, calls },
      input.text.length,
      signal,
    ) as Promise<readonly EditingQueryResponse[]>;
  }
  drop(input: RasterParagraphInput): void {
    const layoutId = this.#layouts.get(input);
    this.#layouts.delete(input);
    // FIFO delivery releases even a layout which was running when its owner died.
    try {
      this.#worker?.postMessage({ type: "drop", input, layoutId } satisfies TextRasterRequest);
    } catch (error) {
      this.#fail(error);
    }
  }
  #request(
    request: Exclude<TextRasterRequest, { type: "drop" }>,
    length: number,
    signal?: AbortSignal,
  ): Promise<
    TextRasterResult | ParagraphMetrics | EditingQueryResult | readonly EditingQueryResponse[]
  > {
    // Preserve the original native cancellation or operation failure identity for the owner.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.#disposed) return Promise.reject(new Error("Text raster worker is disposed"));
    if (!this.#worker) {
      let worker: RasterWorker;
      try {
        this.#owned = textRasterWorkerService.create();
        worker = this.#owned.worker;
      } catch (error) {
        // Preserve the original native cancellation or operation failure identity for the owner.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        return Promise.reject(error);
      }
      this.#worker = worker;
      this.#owned.signal.addEventListener(
        "abort",
        () => {
          if (this.#worker === worker) this.#fail(new Error("Text raster worker stopped"));
        },
        { once: true },
      );
      worker.onMessage((data) => {
        if (this.#worker !== worker) return;
        const pending = this.#pending.get(data.id);
        if (!pending) return;
        if (data.error) {
          if (data.fatal) {
            this.#fail(new Error(data.error));
            return;
          }
          this.#pending.delete(data.id);
          pending.release();
          pending.reject(
            data.selection
              ? new EditingSelectionOverflow(data.error)
              : data.capacity
                ? new EditingCapacity(data.error)
                : new Error(data.error),
          );
          return;
        }
        const result = data.result;
        if (pending.kind === "editing-query") {
          if (result === undefined) {
            this.#fail(new Error("Invalid editing geometry response"));
            return;
          }
          this.#pending.delete(data.id);
          pending.release();
          pending.resolve(result);
          return;
        }
        const metrics =
          pending.kind === "measure"
            ? (result as ParagraphMetrics)
            : (result as TextRasterResult | undefined)?.metrics;
        const validMetrics =
          metrics &&
          [
            metrics.width,
            metrics.height,
            metrics.baseline,
            metrics.minContentWidth,
            metrics.maxContentWidth,
            metrics.lines,
          ].every(Number.isFinite);
        const tile = result as TextRasterResult | undefined;
        const validTile =
          tile &&
          tile.pixels instanceof Uint8Array &&
          Number.isInteger(tile.width) &&
          tile.width > 0 &&
          tile.width <= 512 &&
          Number.isInteger(tile.height) &&
          tile.height > 0 &&
          tile.height <= 512 &&
          tile.pixels.byteLength === tile.width * tile.height * 4 &&
          Array.isArray(tile.glyphs) &&
          Array.isArray(tile.icons);
        if (!result || !validMetrics || (pending.kind === "raster" && !validTile)) {
          this.#fail(new Error("Invalid text raster worker response"));
          return;
        }
        this.#pending.delete(data.id);
        pending.release();
        pending.resolve(result);
      });
      worker.onError((error) => {
        if (this.#worker === worker) this.#fail(error);
      });
      worker.onExit(() => {
        if (this.#worker === worker) this.#fail(new Error("Text raster worker exited"));
      });
      try {
        worker.postMessage({
          type: "init",
          root: new URL("../../../", import.meta.url).href,
          fonts: this.fonts,
        } satisfies MeasureWorkerInit);
      } catch (error) {
        this.#fail(error);
        // Preserve the original native cancellation or operation failure identity for the owner.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        return Promise.reject(error);
      }
    }
    return new Promise((resolve, reject) => {
      const timeout = this.timeout(length);
      const timer = setTimeout(() => {
        this.#fail(new Error(`Text raster exceeded ${String(timeout)}ms`));
      }, timeout);
      const release = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      };
      const abort = () => {
        this.#pending.delete(request.id);
        release();
        // The caller observes the original native cancellation reason.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(signal?.reason);
      };
      this.#pending.set(request.id, { kind: request.type, resolve, reject, release });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const worker = this.#worker;
        if (!worker) throw new Error("Text raster worker is not initialized");
        worker.postMessage(request);
        // postMessage can throw (or a test transport can synchronously fail).
        // Only this worker's successfully delivered registration is reusable.
        if (this.#worker === worker && request.type === "editing-query" && request.input)
          this.#layouts.set(request.input, request.layoutId);
      } catch (error) {
        this.#fail(error);
      }
    });
  }
  #fail(error: unknown): void {
    const owned = this.#owned;
    this.#owned = null;
    this.#worker = null;
    if (owned) void owned.dispose();
    this.#layouts.clear();
    for (const pending of this.#pending.values()) {
      pending.release();
      pending.reject(error);
    }
    this.#pending.clear();
  }
  dispose(): void {
    this.#disposed = true;
    this.#fail(new Error("Text raster worker is disposed"));
  }
}
