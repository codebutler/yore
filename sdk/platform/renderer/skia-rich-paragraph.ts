import { RichTextWhitespace } from "./rich-text-whitespace.ts";
import type { SkiaText } from "./skia-text.ts";
import type { InputColor, SkiaApi, SkiaCanvas } from "./skia-api.ts";
import type {
  StyledParagraphPaint,
  ParagraphTypography,
  ParagraphRangeState,
} from "./skia-paragraph.ts";

type Shape = ReturnType<SkiaText["editingLayout"]>;

/** One native rich paragraph's geometry, in authored UTF-16 offsets. The
 * admitted tree and its revision remain owned by the shared editing session.
 * Paragraph/block composition and source-tree boundaries belong to the caller. */
export class SkiaRichParagraph {
  private constructor(
    readonly offsets: RichTextWhitespace,
    private readonly shape: Shape,
    /** The paragraph's base direction, which maps the Left and Right keys. */
    readonly direction: "ltr" | "rtl",
    /** Inline highlights in shaped offsets. */
    private readonly backgrounds: readonly {
      readonly start: number;
      readonly end: number;
      readonly color: InputColor;
    }[] = [],
  ) {}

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
  ): Promise<SkiaRichParagraph> {
    if (signal.aborted) throw signal.reason;
    const offsets = new RichTextWhitespace(source, whitespace, hardBreaks);
    const projected = ranges.flatMap((range) => {
      // A collapsed space keeps the style of its first authored code unit.
      const start = offsets.toDisplay(range.start, 1);
      const end = offsets.toDisplay(range.end, 1);
      return start < end ? [{ ...range, start, end }] : [];
    });
    const shape = await text.editingLayoutAsync(
      offsets.text,
      style,
      width,
      color,
      { state: { text: offsets.text + "\u200b", ranges: projected, links: [] } },
      paint,
      signal,
    );
    if (signal.aborted) {
      try {
        shape.dispose();
      } catch (error) {
        throw new AggregateError([signal.reason, error], "Rich paragraph cancellation failed");
      }
      throw signal.reason;
    }
    const shaped = backgrounds.flatMap((range) => {
      const start = offsets.toDisplay(range.start, 1);
      const end = offsets.toDisplay(range.end, 1);
      return start < end ? [{ start, end, color: range.color }] : [];
    });
    return new SkiaRichParagraph(offsets, shape, style.direction ?? "ltr", shaped);
  }

  get height(): number {
    return this.shape.height;
  }
  get width(): number {
    return this.shape.width;
  }

  caret(offset: number, affinity: -1 | 1 = 1) {
    return this.shape.caret(this.offsets.toDisplay(offset, affinity), affinity);
  }

  hit(x: number, y: number, affinity: -1 | 1 = 1): number {
    return this.offsets.toSource(this.shape.hit(x, y), affinity);
  }

  get lineCount(): number {
    return this.shape.getLineMetrics().length;
  }

  /** Line membership is determined in shaped offsets, including collapsed
   * whitespace and the affinity of a caret at a soft wrap. */
  line(offset: number, affinity: -1 | 1 = 1): number {
    const at = this.offsets.toDisplay(offset, affinity);
    const lines = this.shape.getLineMetrics();
    for (let index = 0; index < lines.length - 1; index++) {
      const next = lines[index + 1].startIndex;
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
    const line = Number.isInteger(index) ? this.shape.getLineMetrics()[index] : undefined;
    if (!line || !Number.isFinite(x)) throw new RangeError("Invalid rich visual line hit");
    const offset = this.hit(x, line.baseline + (line.descent - line.ascent) / 2, source);
    return { offset, affinity: this.line(offset, 1) === index ? 1 : -1 };
  }

  ranges(from: number, to: number) {
    if (from === to) {
      this.offsets.toDisplay(from);
      return [];
    }
    return this.shape.ranges(this.offsets.toDisplay(from, -1), this.offsets.toDisplay(to, 1));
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
  ): Promise<{ readonly min: number; readonly max: number }> {
    const shape = await SkiaRichParagraph.prepare(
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
    return this.shape.placeholders();
  }

  /** Min-content and max-content widths. */
  get intrinsic(): { readonly min: number; readonly max: number } {
    return this.shape.intrinsic();
  }

  /** The first line's baseline, from the paragraph's top. */
  get firstBaseline(): number {
    const line = this.shape.getLineMetrics()[0];
    if (!line) throw new Error("Rich paragraph has no line");
    return line.baseline;
  }

  /** The first line's font ascent (a paragraph shaped with a normal line
   * height reports its primary font's). */
  get firstAscent(): number {
    const line = this.shape.getLineMetrics()[0];
    if (!line) throw new Error("Rich paragraph has no line");
    return line.ascent;
  }

  /** Inline highlights: each run's font box, ascent to descent. */
  drawBackground(kit: SkiaApi, canvas: SkiaCanvas, x: number, y: number): void {
    if (!this.backgrounds.length) return;
    const paint = new kit.Paint();
    try {
      for (const { start, end, color } of this.backgrounds) {
        paint.setColor(color);
        for (const box of this.shape.ranges(start, end, true))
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
    this.shape.draw(canvas, x, y);
  }
  dispose(): void {
    this.shape.dispose();
  }
}
