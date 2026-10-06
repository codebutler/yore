import { SkiaRichParagraph } from "./skia-rich-paragraph.ts";
import type { SkiaText } from "./skia-text.ts";
import type { InputColor, SkiaCanvas } from "./skia-api.ts";
import type {
  StyledParagraphPaint,
  ParagraphTypography,
  ParagraphRangeState,
} from "./skia-paragraph.ts";
import type { Rect } from "./types.ts";

/** Host-resolved paragraph boxes, in the admitted tree's document order.
 * Gaps/insets are resolved layout values, not CSS margins to collapse here. */
export interface RichParagraphPlan {
  readonly source: string;
  readonly style: ParagraphTypography;
  readonly color: InputColor;
  readonly ranges: readonly ParagraphRangeState[];
  readonly whitespace: "normal" | "pre-wrap";
  readonly hardBreaks?: readonly number[];
  readonly gapBefore: number;
  readonly insetLeft: number;
  readonly insetRight: number;
}

/** Paragraph-local authored position. Empty paragraphs retain an identity even
 * when adjacent empty blocks share the same flat text offset. */
export interface RichParagraphPosition {
  readonly block: number;
  readonly offset: number;
}

interface Block {
  readonly paragraph: SkiaRichParagraph;
  readonly left: number;
  readonly top: number;
  readonly end: number;
}

function placedRect(
  box: { left: number; top: number; width: number; height: number },
  block: Block,
): Rect {
  const left = block.left + box.left,
    top = block.top + box.top;
  return {
    left,
    top,
    width: box.width,
    height: box.height,
    right: left + box.width,
    bottom: top + box.height,
  };
}

function release(blocks: readonly Block[], errors: unknown[] = []): void {
  for (const block of blocks) {
    try {
      block.paragraph.dispose();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "Rich document layout retirement failed");
}

/** Detached native geometry. No document mutation, history or independent
 * editing session lives here. The mounted owner commits or retires this layout
 * only after preparation completes. */
export class SkiaRichDocument {
  readonly #retired = new Error("Rich document layout is retired");
  #disposed = false;

  private constructor(
    readonly width: number,
    readonly height: number,
    private readonly blocks: readonly Block[],
  ) {}

  static async prepare(
    text: Pick<SkiaText, "editingLayoutAsync">,
    plans: readonly RichParagraphPlan[],
    width: number,
    paint: StyledParagraphPaint | null,
    signal: AbortSignal,
  ): Promise<SkiaRichDocument> {
    if (signal.aborted) throw signal.reason;
    if (!Number.isFinite(width) || width < 0) throw new RangeError("Invalid rich document width");
    if (!plans.length) throw new Error("Rich document layout requires an empty paragraph");
    const captured = plans.map((plan) => ({
      ...plan,
      style: {
        ...plan.style,
        fontFamilies: plan.style.fontFamilies && [...plan.style.fontFamilies],
      },
      hardBreaks: [...(plan.hardBreaks ?? [])],
      ranges: plan.ranges.map((range) => ({
        ...range,
        format: {
          ...range.format,
          lineHeight:
            typeof range.format.lineHeight === "object"
              ? { ...range.format.lineHeight }
              : range.format.lineHeight,
          fontFamilies: range.format.fontFamilies && [...range.format.fontFamilies],
        },
      })),
    }));
    for (const plan of captured) {
      if (
        [plan.gapBefore, plan.insetLeft, plan.insetRight].some(
          (value) => !Number.isFinite(value) || value < 0,
        )
      )
        throw new RangeError("Invalid rich paragraph placement");
    }
    const blocks: Block[] = [];
    let top = 0;
    let contentWidth = width;
    try {
      for (const plan of captured) {
        const paragraph = await SkiaRichParagraph.prepare(
          text,
          plan.source,
          plan.style,
          Math.max(0, width - plan.insetLeft - plan.insetRight),
          plan.color,
          plan.ranges,
          paint,
          signal,
          plan.whitespace,
          plan.hardBreaks,
        );
        top += plan.gapBefore;
        blocks.push({ paragraph, left: plan.insetLeft, top, end: plan.source.length });
        top += paragraph.height;
        contentWidth = Math.max(contentWidth, plan.insetLeft + paragraph.width + plan.insetRight);
      }
      if (signal.aborted) throw signal.reason;
      return new SkiaRichDocument(contentWidth, top, blocks);
    } catch (error) {
      release(blocks, [error]);
      throw error;
    }
  }

  #check(): void {
    if (this.#disposed) throw this.#retired;
  }

  #block(position: RichParagraphPosition): Block {
    this.#check();
    const block = Number.isInteger(position.block) ? this.blocks[position.block] : undefined;
    if (!block) throw new RangeError("Rich paragraph position is outside the document");
    block.paragraph.offsets.toDisplay(position.offset);
    return block;
  }

  caret(position: RichParagraphPosition, affinity: -1 | 1 = 1): Rect {
    const block = this.#block(position);
    const box = block.paragraph.caret(position.offset, affinity);
    return placedRect(box, block);
  }

  hit(x: number, y: number, affinity: -1 | 1 = 1): RichParagraphPosition {
    this.#check();
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw new RangeError("Invalid rich pointer position");
    let low = 0,
      high = this.blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.blocks[middle].top <= y) low = middle + 1;
      else high = middle;
    }
    let index = Math.max(0, low - 1);
    const current = this.blocks[index],
      next = this.blocks[index + 1];
    if (next && y > (current.top + current.paragraph.height + next.top) / 2) index++;
    const block = this.blocks[index];
    return { block: index, offset: block.paragraph.hit(x - block.left, y - block.top, affinity) };
  }

  ranges(anchor: RichParagraphPosition, focus: RichParagraphPosition): readonly Rect[] {
    this.#block(anchor);
    this.#block(focus);
    const forward =
      anchor.block < focus.block || (anchor.block === focus.block && anchor.offset <= focus.offset);
    const from = forward ? anchor : focus,
      to = forward ? focus : anchor;
    const rects: Rect[] = [];
    for (let index = from.block; index <= to.block; index++) {
      const block = this.blocks[index];
      const start = index === from.block ? from.offset : 0;
      const end = index === to.block ? to.offset : block.end;
      for (const rect of block.paragraph.ranges(start, end)) rects.push(placedRect(rect, block));
      // Crossing a structural paragraph boundary selects its trailing caret,
      // including empty paragraphs that have no glyph selection rectangle.
      if (index < to.block) rects.push(this.caret({ block: index, offset: block.end }));
    }
    return rects;
  }

  draw(canvas: SkiaCanvas, x: number, y: number, viewport: { top: number; bottom: number }): void {
    this.#check();
    for (const block of this.blocks) {
      if (block.top > viewport.bottom) break;
      if (block.top + block.paragraph.height >= viewport.top)
        block.paragraph.draw(canvas, x + block.left, y + block.top);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    release(this.blocks);
  }
}
