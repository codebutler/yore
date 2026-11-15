import { textMeasureTrace } from "./skia-text-measure-debug.ts";
import { SkiaMeasureCache } from "./skia-measure-cache.ts";
import type { ParagraphMetrics } from "./skia-paragraph.ts";
import type { MeasureRequest } from "./skia-measure-thread.ts";

export type TextMeasureRequest = Omit<MeasureRequest, "id" | "type">;
export const ASYNC_TEXT_LENGTH = 4096;
/** A window owns its dependencies; scene revisions retire superseded text. */
export interface TextMeasureScope {
  version(): unknown;
  active(): boolean;
  changed(): void;
  /** A recovered raster also supplies exact dimensions to its owning layout. */
  measured?(): void;
}
interface Entry {
  metrics: ParagraphMetrics;
  exact: boolean;
  identity: string;
  context: string;
  width: string;
  owners: Map<TextMeasureScope, unknown>;
}
interface Work {
  request: TextMeasureRequest;
  entry: Entry;
  units: number;
}
const MAX_QUEUE = 64;
const MAX_UNITS = 8_388_608;
const MAX_ATTEMPTS = 3;

/** Only live, retained estimates are shaped. Budgets cover running + queued
 * input, including styled ranges, as well as cached results and retry history. */
export class SkiaDeferredMeasure {
  readonly #cache: SkiaMeasureCache<Entry>;
  readonly #failures = new SkiaMeasureCache<number>(256, MAX_UNITS, false);
  readonly #queue: Work[] = [];
  readonly #waiting = new Map<TextMeasureScope, unknown>();
  readonly #defaultScope: TextMeasureScope;
  #running: Work | null = null;
  #disposed = false;
  constructor(
    readonly sync: (request: TextMeasureRequest) => ParagraphMetrics,
    readonly async: (request: TextMeasureRequest) => Promise<ParagraphMetrics>,
    readonly changed: () => void,
    readonly limits = { entries: 4096, units: MAX_UNITS },
  ) {
    this.#cache = new SkiaMeasureCache(limits.entries, limits.units, false);
    this.#defaultScope = { version: () => 0, active: () => !this.#disposed, changed };
  }

  complete(request: TextMeasureRequest, metrics: ParagraphMetrics): boolean {
    if (this.#disposed) return false;
    const identity = request.styled?.state.text ?? request.text;
    const context = JSON.stringify([request.style, request.styled?.state.ranges, request.wrap]);
    const width = String(request.width);
    this.#failures.delete(identity, context, width);
    const existing = this.#cache.peek(identity, context, width);
    if (existing?.exact) return false;
    const entry = existing ?? {
      identity,
      context,
      width,
      owners: new Map<TextMeasureScope, unknown>(),
      metrics,
      exact: false,
    };
    textMeasureTrace("raster-measure-complete", {
      length: request.text.length,
      heightDelta: metrics.height - entry.metrics.height,
    });
    entry.metrics = Object.freeze(metrics);
    entry.exact = true;
    this.#cache.set(identity, context, width, entry);
    for (const owner of this.#owners(entry)) owner.changed();
    entry.owners.clear();
    return true;
  }

  measure(request: TextMeasureRequest, scope = this.#defaultScope): ParagraphMetrics {
    if (this.#disposed) throw new Error("Deferred text measurement is disposed");
    const { text, style, width, styled, wrap } = request;
    if (text.length <= ASYNC_TEXT_LENGTH) return this.sync(request);
    const context = JSON.stringify([style, styled?.state.ranges, wrap]);
    const identity = styled?.state.text ?? text;
    this.#prune();
    const hit = this.#cache.get(identity, context, String(width));
    if (hit) {
      if (!hit.exact) hit.owners.set(scope, scope.version());
      return hit.metrics;
    }
    // Estimates must not cold-load fallback glyph paths for a binary/Unicode
    // paragraph on the main thread. A same-length Latin proxy keeps styled
    // offsets and hard breaks; the worker still measures the original text.
    const sample = text.slice(0, 256).replace(/[^\x20-\x7e\t\n\r]/g, "x");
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
    const attempts = this.#failures.get(identity, context, String(width)) ?? 0;
    const units = text.length + (identity === text ? 0 : identity.length) + context.length;
    const retained = this.#queue.reduce((sum, work) => sum + work.units, this.#running?.units ?? 0);
    if (attempts >= MAX_ATTEMPTS || units > this.limits.units) return metrics;
    if (this.#queue.length >= MAX_QUEUE || retained + units > this.limits.units) {
      // A completion gives a denied live window another admission opportunity.
      if (this.#waiting.size < MAX_QUEUE) this.#waiting.set(scope, scope.version());
      textMeasureTrace("queue-full", { length: text.length, queued: this.#queue.length, retained });
      return metrics;
    }
    const entry: Entry = {
      metrics,
      exact: false,
      identity,
      context,
      width: String(width),
      owners: new Map([[scope, scope.version()]]),
    };
    this.#cache.set(identity, context, String(width), entry);
    if (!this.#retained(entry)) return metrics;
    // Strings are immutable: snapshot only the mutable metadata, never clone
    // a multi-megabyte text merely to wait in the main-thread queue.
    const snapshot = {
      text,
      width,
      style: structuredClone(style),
      wrap: structuredClone(wrap),
      styled: styled
        ? { ...styled, state: { ...styled.state, ranges: structuredClone(styled.state.ranges) } }
        : null,
    };
    this.#queue.push({ request: snapshot, entry, units });
    textMeasureTrace("admit", { length: text.length, width, queued: this.#queue.length });
    this.#pump();
    return metrics;
  }

  #retained(entry: Entry): boolean {
    return this.#cache.peek(entry.identity, entry.context, entry.width) === entry;
  }
  #owners(entry: Entry): TextMeasureScope[] {
    return [...entry.owners]
      .filter(([owner, version]) => owner.active() && owner.version() === version)
      .map(([owner]) => owner);
  }
  #drop(entry: Entry): void {
    if (this.#retained(entry)) this.#cache.delete(entry.identity, entry.context, entry.width);
    entry.owners.clear();
  }
  #prune(): void {
    for (let i = this.#queue.length - 1; i >= 0; i--) {
      const work = this.#queue[i];
      if (!work) throw new RangeError(`Deferred measure queue index ${String(i)} is out of range`);
      if (work.entry.exact) {
        this.#queue.splice(i, 1);
        continue;
      }
      if (this.#retained(work.entry) && this.#owners(work.entry).length) continue;
      this.#queue.splice(i, 1);
      this.#drop(work.entry);
      textMeasureTrace("drop-stale", { length: work.request.text.length });
    }
  }
  #pump(): void {
    if (this.#running || this.#disposed) return;
    this.#prune();
    const next = this.#queue.shift();
    if (!next) return;
    this.#running = next;
    void Promise.resolve()
      .then(() => {
        if (this.#disposed || !this.#retained(next.entry) || !this.#owners(next.entry).length)
          return null;
        return this.async(next.request);
      })
      .then(
        (metrics) => {
          if (!metrics || this.#disposed || !this.#retained(next.entry)) return;
          textMeasureTrace("complete", {
            length: next.request.text.length,
            heightDelta: metrics.height - next.entry.metrics.height,
          });
          next.entry.metrics = Object.freeze(metrics);
          next.entry.exact = true;
        },
        (error: unknown) => {
          if (this.#disposed) return;
          const { identity, context, width } = next.entry;
          const attempts = (this.#failures.get(identity, context, width) ?? 0) + 1;
          this.#failures.set(identity, context, width, attempts);
          // Transport/initialization failures never become layout exceptions.
          // Remove the failed estimate; its next live measure may retry, at most
          // three times while this bounded retry history retains the identity.
          if (this.#retained(next.entry) && !next.entry.exact)
            this.#cache.delete(identity, context, width);
          textMeasureTrace("failure", { length: identity.length, attempts, error: String(error) });
        },
      )
      .finally(() => {
        if (this.#disposed) return;
        this.#running = null;
        const notify = new Set(this.#owners(next.entry));
        next.entry.owners.clear();
        for (const [owner, version] of this.#waiting)
          if (owner.active() && owner.version() === version) notify.add(owner);
        this.#waiting.clear();
        for (const owner of notify) owner.changed();
        this.#pump();
      });
  }

  dispose(): void {
    this.#disposed = true;
    this.#queue.length = 0;
    this.#waiting.clear();
    this.#running?.entry.owners.clear();
    this.#cache.clear();
    this.#failures.clear();
  }
}
