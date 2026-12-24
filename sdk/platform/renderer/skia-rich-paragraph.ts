import { itemAt } from "../../std/array.ts";
import {
  RICH_PARAGRAPH_EXCERPT,
  richParagraphCapacityNotice,
  richParagraphOverCapacity,
} from "./rich-paragraph-capacity.ts";
import { RichTextWhitespace } from "./rich-text-whitespace.ts";
import type { SkiaText } from "./skia-text.ts";
import type { InputColor, SkiaApi, SkiaCanvas } from "./skia-api.ts";
import type {
  StyledParagraphPaint,
  ParagraphTypography,
  ParagraphRangeState,
} from "./skia-paragraph.ts";
import type { WrapBand } from "./float-wrap.ts";
import {
  awaitRichEditingGeometry as awaitEditingGeometry,
  editingPaintReady,
  prefetchEditingGeometry,
  EDITOR_LINE_LIMIT,
  EditingUnavailable,
  EditingCapacity,
  EditingSelectionOverflow,
  EditingGeometryPending,
} from "./skia-editing-proxy.ts";
import { textMeasureTrace } from "./skia-text-measure-debug.ts";
import { TEXT_RASTER_NATIVE_UNIT_LIMIT } from "./skia-text-raster.ts";
import { skiaAt } from "./skia-values.ts";

type Shape = ReturnType<SkiaText["editingLayout"]>;
type LineMetrics = ReturnType<Shape["getLineMetrics"]>[number];

/** A run of consecutive lines shaped at one width: the display text
 * [start, end) placed at (left, top) in the paragraph. A paragraph beside a
 * floating object has one per width it wraps at; any other has one. */
interface Segment {
  readonly shape: Shape;
  readonly start: number;
  readonly end: number;
  readonly left: number;
  readonly top: number;
}

/** One native rich paragraph's geometry, in authored UTF-16 offsets. The
 * admitted tree and its revision remain owned by the shared editing session.
 * Paragraph/block composition and source-tree boundaries belong to the caller. */
export class SkiaRichParagraph {
  #references = 1;
  readonly #lifetime = new AbortController();
  #replacement: SkiaRichParagraph | null = null;
  #replacing: EditingGeometryPending | null = null;
  #replacementError: unknown;
  #replacementListeners: Set<() => void> | null = null;
  #fallback: ((error: EditingUnavailable) => Promise<SkiaRichParagraph>) | null = null;
  #lineCache: (LineMetrics & { readonly segment: Segment })[] | null = null;
  private constructor(
    private readonly originalOffsets: Pick<
      RichTextWhitespace,
      "source" | "text" | "toDisplay" | "toSource"
    >,
    private readonly segments: readonly Segment[],
    /** The paragraph's base direction, which maps the Left and Right keys. */
    readonly direction: "ltr" | "rtl",
    /** Inline highlights in shaped offsets. */
    private readonly backgrounds: readonly {
      readonly start: number;
      readonly end: number;
      readonly color: InputColor;
    }[] = [],
    /** This paragraph paints an explicit excerpt rather than its authored objects. */
    private readonly refused = false,
  ) {}

  get offsets(): Pick<RichTextWhitespace, "source" | "text" | "toDisplay" | "toSource"> {
    return this.#replacement?.offsets ?? this.originalOffsets;
  }
  onGeometryReplacement(listener: () => void): () => void {
    (this.#replacementListeners ??= new Set()).add(listener);
    return () => this.#replacementListeners?.delete(listener);
  }
  get unavailable(): boolean {
    return this.refused || !!this.#replacement;
  }
  retain(): this {
    this.#references++;
    return this;
  }
  #geometry<T>(read: () => T, replacement: (value: SkiaRichParagraph) => T): T {
    if (this.#replacement) return replacement(this.#replacement);
    // Propagate the original asynchronous geometry failure identity to the matching caller.
    // oxlint-disable-next-line typescript/only-throw-error
    if (this.#replacementError) throw this.#replacementError;
    // The matching geometry/input catch recognizes this non-Error pending token and retries.
    // oxlint-disable-next-line typescript/only-throw-error
    if (this.#replacing) throw this.#replacing;
    try {
      return read();
    } catch (error) {
      if (!(error instanceof EditingUnavailable) || !this.#fallback) throw error;
      const ready = this.#fallback(error).then(
        (value) => {
          if (this.#lifetime.signal.aborted) {
            value.dispose();
            return;
          }
          this.#replacement = value;
          for (const listener of this.#replacementListeners ?? []) listener();
          for (const segment of this.segments) segment.shape.dispose();
        },
        (failure: unknown) => {
          this.#replacementError = failure;
        },
      );
      this.#replacing = new EditingGeometryPending(ready);
      // The matching geometry/input catch recognizes this non-Error pending token and retries.
      // oxlint-disable-next-line typescript/only-throw-error
      throw this.#replacing;
    }
  }

  /** Shape a paragraph `width` wide, or, with `bands`, wrapped beside the
   * floats they describe: each line takes the width of the band its top
   * falls in (the CSS line box rule), so the text is shaped once per run of
   * lines that share a width. */
  static async prepare(
    text: Pick<SkiaText, "editingLayoutAsync">,
    source: string,
    style: ParagraphTypography,
    width: number,
    color: InputColor,
    ranges: readonly ParagraphRangeState[],
    paint: StyledParagraphPaint | null,
    signal: AbortSignal,
    whitespace: "normal" | "pre-wrap" = "normal",
    hardBreaks: readonly number[] = [],
    backgrounds: readonly {
      readonly start: number;
      readonly end: number;
      readonly color: InputColor;
    }[] = [],
    bands: readonly WrapBand[] = [],
    outOfFlow: readonly number[] = [],
  ): Promise<SkiaRichParagraph> {
    const isAborted = () => signal.aborted;
    if (signal.aborted) throw signal.reason;
    // Cheap lower bound; the worker charges the actual serialized style/run context.
    // Refuse only this paragraph; neighbouring blocks remain fully editable.
    if (richParagraphOverCapacity(source.length, TEXT_RASTER_NATIVE_UNIT_LIMIT))
      return this.#refused(
        text,
        source,
        style,
        width,
        color,
        signal,
        "Paragraph too large to display",
      );
    const offsets = new RichTextWhitespace(source, whitespace, hardBreaks, outOfFlow);
    const projected = ranges.flatMap((range) => {
      // A collapsed space keeps the style of its first authored code unit.
      const start = offsets.toDisplay(range.start, 1);
      const end = offsets.toDisplay(range.end, 1);
      return start < end ? [{ ...range, start, end }] : [];
    });
    const display = offsets.text;
    const shapeSlice = async (from: number, to: number, at: number) => {
      const slice = display.slice(from, to);
      const local = projected.flatMap((range) => {
        const start = Math.max(range.start, from) - from;
        const end = Math.min(range.end, to) - from;
        return start < end ? [{ ...range, start, end }] : [];
      });
      const shape = await text.editingLayoutAsync({
        value: slice,
        style: style,
        width: at,
        color: color,
        styled: { state: { text: slice + "\u200b", ranges: local, links: [] } },
        paint: paint,
        signal: signal,
      });
      try {
        // Composition reads these repeatedly (floats, tables, page breaks).
        // Fetch once, as one batch, and retain outside the bounded query LRU.
        prefetchEditingGeometry(shape, [
          { method: "getLineMetrics", args: [] },
          { method: "intrinsic", args: [] },
          { method: "placeholders", args: [] },
        ]);
        const [lines, intrinsic, placeholders] = await Promise.all([
          awaitEditingGeometry(() => shape.getLineMetrics(), signal, 3),
          awaitEditingGeometry(() => shape.intrinsic(), signal, 3),
          awaitEditingGeometry(() => shape.placeholders(), signal, 3),
        ]);
        shape.getLineMetrics = () => lines;
        shape.intrinsic = () => intrinsic;
        shape.placeholders = () => placeholders;
        return shape;
      } catch (error) {
        shape.dispose();
        throw error;
      }
    };
    const segments: Segment[] = [];
    const release = (errors: unknown[]) => {
      for (const segment of segments)
        try {
          segment.shape.dispose();
        } catch (error) {
          errors.push(error);
        }
      return errors;
    };
    try {
      if (!bands.length) {
        segments.push({
          shape: await shapeSlice(0, display.length, width),
          start: 0,
          end: display.length,
          left: 0,
          top: 0,
        });
      } else {
        let y = 0,
          from = 0;
        for (let guard = 0; guard <= display.length + bands.length; guard++) {
          const band =
            bands.find((candidate) => y < candidate.bottom) ??
            skiaAt(bands, bands.length - 1, "Rich wrap band");
          const lineWidth = Math.max(0, width - band.left - band.right);
          const rest = await shapeSlice(from, display.length, lineWidth);
          const lines = rest.getLineMetrics();
          let taken = 0,
            height = 0;
          while (taken < lines.length && (taken === 0 || y + height < band.bottom)) {
            height += skiaAt(lines, taken, "Rich paragraph line").height;
            taken++;
          }
          if (taken >= lines.length) {
            segments.push({
              shape: rest,
              start: from,
              end: display.length,
              left: band.left,
              top: y,
            });
            break;
          }
          const end = from + skiaAt(lines, taken, "Rich paragraph line").startIndex;
          rest.dispose();
          if (end <= from) throw new Error("Rich paragraph wrapping made no progress");
          const shape = await shapeSlice(from, end, lineWidth);
          segments.push({ shape, start: from, end, left: band.left, top: y });
          y += shape.height;
          from = end;
        }
      }
      if (isAborted()) throw signal.reason;
    } catch (error) {
      const errors = release([error]);
      if (errors.length > 1) throw new AggregateError(errors, "Rich paragraph layout failed");
      if (!isAborted() && error instanceof EditingUnavailable && source.length >= EDITOR_LINE_LIMIT)
        return this.#refused(
          text,
          source,
          style,
          width,
          color,
          signal,
          error instanceof EditingSelectionOverflow
            ? "Selection too complex to display"
            : error instanceof EditingCapacity
              ? "Paragraph exceeds display capacity"
              : "Paragraph temporarily unavailable",
        );
      throw error;
    }
    const shaped = backgrounds.flatMap((range) => {
      const start = offsets.toDisplay(range.start, 1);
      const end = offsets.toDisplay(range.end, 1);
      return start < end ? [{ start, end, color: range.color }] : [];
    });
    const paragraph = new SkiaRichParagraph(
      offsets,
      Object.freeze(segments),
      style.direction ?? "ltr",
      shaped,
    );
    paragraph.#fallback = (error) =>
      this.#refused(
        text,
        source,
        style,
        width,
        color,
        paragraph.#lifetime.signal,
        error instanceof EditingSelectionOverflow
          ? "Selection too complex to display"
          : error instanceof EditingCapacity
            ? "Paragraph exceeds display capacity"
            : "Paragraph temporarily unavailable",
      );
    // Retain background geometry outside the proxy LRU: first paint must contain
    // every highlight even when a paragraph has more than 512 styled runs.
    try {
      await paragraph.prepareBackgrounds(signal);
      return paragraph;
    } catch (error) {
      paragraph.dispose();
      throw error;
    }
  }

  static async #refused(
    text: Pick<SkiaText, "editingLayoutAsync">,
    source: string,
    style: ParagraphTypography,
    width: number,
    color: InputColor,
    signal: AbortSignal,
    reason: string,
  ): Promise<SkiaRichParagraph> {
    const preview = new RichTextWhitespace(source.slice(0, RICH_PARAGRAPH_EXCERPT));
    const notice = `${preview.text}…\n[${richParagraphCapacityNotice(reason)}]`;
    const shape = await text.editingLayoutAsync({
      value: notice,
      style: { ...style, nowrap: false, pre: false, wrapAnywhere: true },
      width: width,
      color: color,
      styled: null,
      paint: null,
      signal: signal,
    });
    if (signal.aborted) {
      shape.dispose();
      throw signal.reason;
    }
    const offsets = {
      source,
      text: preview.text,
      toDisplay(offset: number, affinity: -1 | 1 = 1) {
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > source.length)
          throw new RangeError("Rich paragraph offset is outside its text");
        return preview.toDisplay(Math.min(offset, preview.source.length), affinity);
      },
      toSource: (offset: number, affinity: -1 | 1 = 1) => preview.toSource(offset, affinity),
    };
    textMeasureTrace("rich-refused", { length: source.length, reason });
    return new SkiaRichParagraph(
      offsets,
      [{ shape, start: 0, end: preview.text.length, left: 0, top: 0 }],
      style.direction ?? "ltr",
      [],
      true,
    );
  }

  get height(): number {
    if (this.#replacement) return this.#replacement.height;
    const last = skiaAt(this.segments, this.segments.length - 1, "Rich paragraph segment");
    return last.top + last.shape.height;
  }
  get width(): number {
    if (this.#replacement) return this.#replacement.width;
    return Math.max(...this.segments.map((segment) => segment.left + segment.shape.width));
  }

  /** The segment holding a display offset; at a boundary between two, the
   * affinity picks the earlier one's end or the later one's start. */
  #segmentAt(at: number, affinity: -1 | 1): Segment {
    for (let index = 0; index < this.segments.length; index++) {
      const segment = skiaAt(this.segments, index, "Rich paragraph segment");
      const last = index === this.segments.length - 1;
      if (at < segment.end || last || (at === segment.end && affinity < 0)) return segment;
    }
    return skiaAt(this.segments, this.segments.length - 1, "Rich paragraph segment");
  }

  #place<T extends { left: number; top: number }>(segment: Segment, box: T): T {
    return { ...box, left: box.left + segment.left, top: box.top + segment.top };
  }

  /** `text` narrows the caret from its line box to the text's own box. */
  caret(offset: number, affinity: -1 | 1 = 1, text = false): ReturnType<Shape["caret"]> {
    return this.#geometry(
      () => {
        const at = this.offsets.toDisplay(offset, affinity);
        const segment = this.#segmentAt(at, affinity);
        return this.#place(segment, segment.shape.caret(at - segment.start, affinity, text));
      },
      (value) => value.caret(offset, affinity, text),
    );
  }

  #segmentAtY(y: number): Segment {
    return (
      this.segments.find((segment) => y < segment.top + segment.shape.height) ??
      skiaAt(this.segments, this.segments.length - 1, "Rich paragraph segment")
    );
  }

  hit(x: number, y: number, affinity: -1 | 1 = 1): number {
    return this.#geometry(
      () => {
        const segment = this.#segmentAtY(y);
        const at = segment.start + segment.shape.hit(x - segment.left, y - segment.top);
        return this.offsets.toSource(Math.min(at, segment.end), affinity);
      },
      (value) => value.hit(x, y, affinity),
    );
  }

  /** Every line, in display offsets and paragraph coordinates. */
  #lines(): (LineMetrics & { readonly segment: Segment })[] {
    if (this.#replacement) return this.#replacement.#lines();
    return (this.#lineCache ??= this.segments.flatMap((segment) =>
      segment.shape
        .getLineMetrics()
        .filter((line) => !this.refused || line.startIndex < segment.end || line.startIndex === 0)
        .map((line) => ({
          ...line,
          startIndex: line.startIndex + segment.start,
          baseline: line.baseline + segment.top,
          segment,
        })),
    ));
  }

  get lineCount(): number {
    return this.#lines().length;
  }

  /** Line membership is determined in shaped offsets, including collapsed
   * whitespace and the affinity of a caret at a soft wrap. */
  line(offset: number, affinity: -1 | 1 = 1): number {
    const at = this.offsets.toDisplay(offset, affinity);
    const lines = this.#lines();
    for (let index = 0; index < lines.length - 1; index++) {
      const next = skiaAt(lines, index + 1, "Rich paragraph line").startIndex;
      if (at < next || (at === next && affinity < 0 && this.offsets.text[at - 1] !== "\n"))
        return index;
    }
    return lines.length - 1;
  }

  /** `source` picks between the authored boundaries of collapsed white space
   * at the hit: a line's end is before a trailing space it does not show. */
  hitLine(
    index: number,
    x: number,
    source: -1 | 1 = 1,
  ): { readonly offset: number; readonly affinity: -1 | 1 } {
    return this.#geometry(
      () => {
        const line = Number.isInteger(index) ? this.#lines()[index] : undefined;
        if (!line || !Number.isFinite(x)) throw new RangeError("Invalid rich visual line hit");
        const y = line.baseline + (line.descent - line.ascent) / 2;
        const segment = line.segment;
        const at = segment.start + segment.shape.hit(x - segment.left, y - segment.top);
        const offset = this.offsets.toSource(Math.min(at, segment.end), source);
        return { offset, affinity: this.line(offset, 1) === index ? 1 : -1 };
      },
      (value) => value.hitLine(index, x, source),
    );
  }

  #shapedRanges(from: number, to: number, tight = false) {
    return this.segments.flatMap((segment) => {
      const start = Math.max(from, segment.start),
        end = Math.min(to, segment.end);
      if (start >= end) return [];
      return segment.shape
        .ranges(start - segment.start, end - segment.start, tight)
        .map((box) => this.#place(segment, box));
    });
  }

  ranges(from: number, to: number): ReturnType<Shape["ranges"]> {
    if (from === to) {
      this.offsets.toDisplay(from);
      return [];
    }
    return this.#geometry(
      () => this.#shapedRanges(this.offsets.toDisplay(from, -1), this.offsets.toDisplay(to, 1)),
      (value) => value.ranges(from, to),
    );
  }

  /** A paragraph's CSS min-content and max-content widths. Shaped as the
   * editor shapes it, terminator included: its letter spacing makes the
   * widths 0.42px wider than Chromium's, but SkParagraph needs that much to
   * fit a word in a column of exactly its width (the half-letter-spacing
   * line shift, docs/native-rich-text-editing.md), so the cells wrap where
   * Chromium's do. */
  static async intrinsic(
    text: Pick<SkiaText, "editingLayoutAsync">,
    source: string,
    style: ParagraphTypography,
    color: InputColor,
    ranges: readonly ParagraphRangeState[],
    paint: StyledParagraphPaint | null,
    signal: AbortSignal,
    whitespace: "normal" | "pre-wrap" = "normal",
    hardBreaks: readonly number[] = [],
    cache?: SkiaRichParagraphCache,
  ): Promise<{ readonly min: number; readonly max: number }> {
    const shape = await (cache ?? SkiaRichParagraph).prepare(
      text,
      source,
      style,
      1e6,
      color,
      ranges,
      paint,
      signal,
      whitespace,
      hardBreaks,
    );
    try {
      return shape.offsets.text.length ? shape.intrinsic : { min: 0, max: 0 };
    } finally {
      shape.dispose();
    }
  }

  /** The object boxes (embedded art) laid out in the paragraph, in order. */
  get placeholders(): readonly {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  }[] {
    if (this.#replacement) return this.#replacement.placeholders;
    return this.segments.flatMap((segment) =>
      segment.shape.placeholders().map((box) => this.#place(segment, box)),
    );
  }

  /** Min-content and max-content widths (of an unwrapped paragraph). */
  get intrinsic(): { readonly min: number; readonly max: number } {
    if (this.#replacement) return this.#replacement.intrinsic;
    return skiaAt(this.segments, 0, "Rich paragraph segment").shape.intrinsic();
  }

  /** The first line's baseline, from the paragraph's top. */
  get firstBaseline(): number {
    if (this.#replacement) return this.#replacement.firstBaseline;
    const line = skiaAt(
      skiaAt(this.segments, 0, "Rich paragraph segment").shape.getLineMetrics(),
      0,
      "Rich paragraph line",
    );
    return line.baseline;
  }

  /** The first line's font ascent (a paragraph shaped with a normal line
   * height reports its primary font's). */
  get firstAscent(): number {
    if (this.#replacement) return this.#replacement.firstAscent;
    const line = skiaAt(
      skiaAt(this.segments, 0, "Rich paragraph segment").shape.getLineMetrics(),
      0,
      "Rich paragraph line",
    );
    return line.ascent;
  }

  /** Each line's top and bottom, from the paragraph's top (a float is placed
   * against the line its anchor is on). */
  lineBox(index: number): { readonly top: number; readonly bottom: number } {
    const line = itemAt(this.#lines(), index);
    if (!line) throw new RangeError("Invalid rich line");
    const top = line.baseline - line.ascent;
    return { top, bottom: top + line.height };
  }

  #backgroundBoxes: { color: InputColor; boxes: ReturnType<SkiaRichParagraph["ranges"]> }[] = [];
  async prepareBackgrounds(signal: AbortSignal): Promise<void> {
    try {
      this.#backgroundBoxes = await Promise.all(
        this.backgrounds.map(async ({ start, end, color }) => ({
          color,
          boxes: await awaitEditingGeometry(
            () =>
              this.#geometry(
                () => this.#shapedRanges(start, end, true),
                () => [],
              ),
            signal,
          ),
        })),
      );
    } catch (error) {
      if (signal.aborted || !(error instanceof EditingUnavailable)) throw error;
      await awaitEditingGeometry(() => {
        this.#geometry(
          () => {
            throw error;
          },
          () => undefined,
        );
      }, signal);
      this.#backgroundBoxes = [];
    }
  }

  /** Inline highlights: each run's font box, ascent to descent. */
  drawBackground(kit: SkiaApi, canvas: SkiaCanvas, x: number, y: number): void {
    if (this.#replacement || !this.#backgroundBoxes.length) return;
    const paint = new kit.Paint();
    try {
      for (const { boxes, color } of this.#backgroundBoxes) {
        paint.setColor(color);
        for (const box of boxes)
          canvas.drawRect(
            kit.LTRBRect(
              x + box.left,
              y + box.top,
              x + box.left + box.width,
              y + box.top + box.height,
            ),
            paint,
          );
      }
    } finally {
      paint.delete();
    }
  }

  draw(canvas: SkiaCanvas, x: number, y: number): void {
    if (this.#replacement) {
      this.#replacement.draw(canvas, x, y);
      return;
    }
    for (const segment of this.segments)
      segment.shape.draw(canvas, x + segment.left, y + segment.top);
  }
  get paintReady(): boolean {
    if (this.#replacement) return this.#replacement.paintReady;
    return this.segments.every((segment) => editingPaintReady(segment.shape));
  }
  dispose(): void {
    if (--this.#references > 0) return;
    this.#replacementListeners?.clear();
    this.#lifetime.abort(new Error("Rich paragraph retired"));
    if (this.#replacement) {
      this.#replacement.dispose();
      return;
    }
    const errors: unknown[] = [];
    for (const segment of this.segments)
      try {
        segment.shape.dispose();
      } catch (error) {
        errors.push(error);
      }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Rich paragraph retirement failed");
  }
}

/** Shapes kept beside those of the document that is shown. */
const PARAGRAPH_CACHE_ENTRIES = 512;

/** Editor-owned reuse across immutable tree revisions. A cache lease is separate
 * from each document's lease; aborting an old presentation cannot retire a shape
 * used by the next one. Capacity refusals are cheap and are never retained.
 *
 * A document is laid out from its first paragraph to its last, so what was used
 * longest ago is what is asked for next: one of more paragraphs than are kept
 * would find none of them again. What the last layout used stays, therefore,
 * however many that is; its document holds the same shapes meanwhile. */
export class SkiaRichParagraphCache {
  readonly #entries = new Map<string, Map<string, SkiaRichParagraph>>();
  readonly #lru = new Map<
    SkiaRichParagraph,
    { source: string; key: string; cost: number; pass: number }
  >();
  #units = 0;
  #epoch = 0;
  #pass = 0;
  /** A layout of the whole document begins. */
  beginLayout(): void {
    this.#pass++;
    while (this.#hasSpare()) this.#removeOldest();
  }
  /** More than are kept, and the oldest is of neither this layout nor the last. */
  #hasSpare(): boolean {
    if (this.#lru.size < PARAGRAPH_CACHE_ENTRIES) return false;
    const oldest = this.#lru.values().next().value;
    return oldest !== undefined && (this.#pass === 0 || oldest.pass < this.#pass - 1);
  }
  #removeOldest(): void {
    const oldest = this.#lru.keys().next().value;
    if (!oldest) throw new Error("Rich paragraph cache has no eviction candidate");
    this.#remove(oldest);
  }
  async prepare(
    text: Pick<SkiaText, "editingLayoutAsync">,
    source: string,
    style: ParagraphTypography,
    width: number,
    color: InputColor,
    ranges: readonly ParagraphRangeState[],
    paint: StyledParagraphPaint | null,
    signal: AbortSignal,
    whitespace: "normal" | "pre-wrap" = "normal",
    hardBreaks: readonly number[] = [],
    backgrounds: readonly {
      readonly start: number;
      readonly end: number;
      readonly color: InputColor;
    }[] = [],
    bands: readonly WrapBand[] = [],
    outOfFlow: readonly number[] = [],
  ): Promise<SkiaRichParagraph> {
    const epoch = this.#epoch;
    if (signal.aborted) throw signal.reason;
    const prepare = () =>
      SkiaRichParagraph.prepare(
        text,
        source,
        style,
        width,
        color,
        ranges,
        paint,
        signal,
        whitespace,
        hardBreaks,
        backgrounds,
        bands,
        outOfFlow,
      );
    if (source.length >= TEXT_RASTER_NATIVE_UNIT_LIMIT) return prepare();
    const key = JSON.stringify([
      style,
      width,
      color,
      ranges,
      [whitespace, hardBreaks, backgrounds, bands, outOfFlow],
    ]);
    const hit = this.#entries.get(source)?.get(key);
    if (hit && !hit.unavailable) {
      const entry = this.#lru.get(hit);
      if (!entry) throw new Error("Rich paragraph cache lost its access-order entry");
      this.#lru.delete(hit);
      this.#lru.set(hit, { ...entry, pass: this.#pass });
      return hit.retain();
    }
    if (hit) this.#remove(hit);
    const value = await prepare();
    if (value.unavailable || epoch !== this.#epoch) return value;
    const cost = source.length + key.length;
    if (cost > TEXT_RASTER_NATIVE_UNIT_LIMIT) return value;
    while (
      this.#hasSpare() ||
      (this.#lru.size && this.#units + cost > TEXT_RASTER_NATIVE_UNIT_LIMIT)
    )
      this.#removeOldest();
    let entries = this.#entries.get(source);
    if (!entries) {
      entries = new Map();
      this.#entries.set(source, entries);
    }
    // Concurrent prepares may finish the same key; each caller keeps its lease.
    const previous = entries.get(key);
    if (previous) this.#remove(previous);
    if (!this.#entries.has(source)) this.#entries.set(source, entries);
    entries.set(key, value.retain());
    this.#lru.set(value, { source, key, cost, pass: this.#pass });
    this.#units += cost;
    return value;
  }
  #remove(value: SkiaRichParagraph): void {
    const entry = this.#lru.get(value);
    if (!entry) throw new Error("Rich paragraph cache lost its access-order entry");
    this.#lru.delete(value);
    const entries = this.#entries.get(entry.source);
    if (!entries) throw new Error("Rich paragraph cache lost its source index");
    entries.delete(entry.key);
    if (!entries.size) this.#entries.delete(entry.source);
    this.#units -= entry.cost;
    value.dispose();
  }
  dispose(): void {
    this.#epoch++;
    for (const value of this.#lru.keys()) this.#remove(value);
  }
}
