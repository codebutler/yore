import { SkiaMeasureCache } from "./skia-measure-cache.ts";
import type { ParagraphMetrics } from "./skia-paragraph.ts";
import type { MeasureRequest } from "./skia-measure-thread.ts";

export type TextMeasureRequest = Omit<MeasureRequest, "id" | "type">;
export const ASYNC_TEXT_LENGTH = 4096;
interface Entry {
  metrics: ParagraphMetrics;
  error?: unknown;
}

/** Estimates are replaced atomically; obsolete font generations never publish.
 * Only one background shape is submitted at a time, with a bounded waiting list. */
export class SkiaDeferredMeasure {
  readonly #cache = new SkiaMeasureCache<Entry>();
  readonly #queue: { request: TextMeasureRequest; entry: Entry }[] = [];
  #running = false;
  #generation = 0;
  #disposed = false;
  constructor(
    readonly sync: (request: TextMeasureRequest) => ParagraphMetrics,
    readonly async: (request: TextMeasureRequest) => Promise<ParagraphMetrics>,
    readonly changed: () => void,
  ) {}

  measure(request: TextMeasureRequest): ParagraphMetrics {
    if (this.#disposed) throw new Error("Deferred text measurement is disposed");
    const { text, style, width, styled, wrap } = request;
    if (text.length <= ASYNC_TEXT_LENGTH) return this.sync(request);
    const context = JSON.stringify([style, styled?.state.ranges, wrap]);
    const identity = styled?.state.text ?? text;
    const hit = this.#cache.get(identity, context, String(width));
    if (hit) {
      if ("error" in hit) throw hit.error;
      return hit.metrics;
    }
    const sample = text.slice(0, 256);
    const measured = this.sync({
      text: sample,
      style: style.vertical ? { ...style, vertical: false } : style,
      width: undefined,
      styled: styled
        ? {
            ...styled,
            state: {
              ...styled.state,
              text: sample,
              ranges: styled.state.ranges
                .filter((r) => r.start < sample.length)
                .map((r) => ({ ...r, end: Math.min(r.end, sample.length) })),
            },
          }
        : null,
      wrap: null,
    });
    if (width !== undefined && (!Number.isFinite(width) || width < 0))
      throw new Error("Paragraph width must be finite and non-negative");
    const sampleLines = Math.max(1, measured.lines);
    const advance = Math.max(
      1,
      measured.maxContentWidth / Math.max(1, sample.length / sampleLines),
    );
    const hardLines =
      style.pre || style.preWrap || style.preLine
        ? Math.max(1, Math.round(1 + ((sampleLines - 1) * text.length) / sample.length))
        : 1;
    const natural = (text.length * advance) / hardLines;
    const lineHeight = measured.height / sampleLines;
    const wraps =
      width !== undefined && !style.vertical && !style.nowrap && !style.ellipsis && !style.pre;
    const lines = wraps
      ? hardLines * Math.max(1, Math.ceil(natural / Math.max(advance, width)))
      : hardLines;
    const lineWidth = wraps ? Math.min(natural, Math.max(advance, width)) : natural;
    const blockHeight = lineHeight * lines;
    const minContentWidth =
      style.nowrap || style.pre || style.ellipsis
        ? natural
        : style.wrapAnywhere || style.wordBreak === "break-word" || style.wordBreak === "break-all"
          ? advance
          : measured.minContentWidth;
    const metrics: ParagraphMetrics = Object.freeze({
      width: style.vertical ? blockHeight : lineWidth,
      height: style.vertical ? lineWidth : blockHeight,
      baseline: style.vertical ? blockHeight - measured.baseline : measured.baseline,
      minContentWidth: style.vertical ? blockHeight : minContentWidth,
      maxContentWidth: style.vertical ? blockHeight : natural,
      lines,
    });
    // A full queue leaves the estimate uncached: the next completed request
    // invalidates layout and gives these paragraphs another admission chance.
    if (this.#queue.length < 64) {
      const entry = { metrics };
      this.#cache.set(identity, context, String(width), entry);
      // Snapshot mutable typography and ranges before leaving this turn.
      this.#queue.push({ request: structuredClone(request), entry });
      this.#pump();
    }
    return metrics;
  }

  #pump(): void {
    if (this.#running || this.#disposed) return;
    const next = this.#queue.shift();
    if (!next) return;
    this.#running = true;
    const generation = this.#generation;
    void Promise.resolve()
      .then(() => this.async(next.request))
      .then(
        (metrics) => {
          next.entry.metrics = Object.freeze(metrics);
        },
        (error) => {
          next.entry.error = error;
        },
      )
      .finally(() => {
        if (generation !== this.#generation || this.#disposed) return;
        this.#running = false;
        this.changed();
        this.#pump();
      });
  }

  dispose(): void {
    this.#disposed = true;
    this.#generation++;
    this.#queue.length = 0;
    this.#cache.clear();
  }
}
