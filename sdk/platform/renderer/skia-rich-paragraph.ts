import { RichTextWhitespace } from "./rich-text-whitespace.ts";
import type { SkiaText } from "./skia-text.ts";
import type { InputColor, SkiaCanvas } from "./skia-api.ts";
import type { StyledParagraphPaint } from "./skia-paragraph.ts";
import type { TextRangeState, TypographyState } from "./types.ts";

type Shape = ReturnType<SkiaText["editingLayout"]>;

/** One native rich paragraph's geometry, in authored UTF-16 offsets. The
 * admitted tree and its revision remain owned by the shared editing session.
 * Paragraph/block composition and source-tree boundaries belong to the caller. */
export class SkiaRichParagraph {
  private constructor(
    readonly offsets: RichTextWhitespace,
    private readonly shape: Shape,
  ) {}

  static async prepare(
    text: Pick<SkiaText, "editingLayoutAsync">,
    source: string,
    style: TypographyState,
    width: number,
    color: InputColor,
    ranges: readonly TextRangeState[],
    paint: StyledParagraphPaint | null,
    signal: AbortSignal,
    whitespace: "normal" | "pre-wrap" = "normal",
    hardBreaks: readonly number[] = [],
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
    return new SkiaRichParagraph(offsets, shape);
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

  ranges(from: number, to: number) {
    if (from === to) {
      this.offsets.toDisplay(from);
      return [];
    }
    return this.shape.ranges(this.offsets.toDisplay(from, -1), this.offsets.toDisplay(to, 1));
  }

  draw(canvas: SkiaCanvas, x: number, y: number): void {
    this.shape.draw(canvas, x, y);
  }
  dispose(): void {
    this.shape.dispose();
  }
}
