import { skiaRichParagraphPlan, type RichParagraphPlacement } from "./skia-rich-plan.ts";
import type { RichStyleFlow } from "./rich-style-flow.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { SkiaRichParagraph } from "./skia-rich-paragraph.ts";
import { richTextStep } from "./rich-text-words.ts";
import type { SkiaText } from "./skia-text.ts";
import type { InputColor, SkiaCanvas } from "./skia-api.ts";
import type {
  StyledParagraphPaint,
  ParagraphTypography,
  ParagraphRangeState,
} from "./skia-paragraph.ts";
import type { Rect } from "./types.ts";
import { RichDocumentSource, type RichParagraphPosition } from "./rich-document-source.ts";
import type { RichTextTreePoint, RichTextTreeSelection } from "./rich-text-contract.ts";
export type { RichParagraphPosition } from "./rich-document-source.ts";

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
  readonly gapAfter?: number;
  /** Empty authored block boxes can have zero flow height while retaining a
   * structural caret. The host profile distinguishes these from BR lines. */
  readonly collapseEmpty?: boolean;
  readonly insetLeft: number;
  readonly insetRight: number;
}

interface Block {
  readonly paragraph: SkiaRichParagraph;
  readonly left: number;
  readonly top: number;
  readonly end: number;
  readonly height: number;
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
    private readonly source?: RichDocumentSource,
    readonly missingFamilies: readonly string[] = Object.freeze([]),
  ) {}

  /** Compile an admitted styled tree before allocating shapes. Block placement
   * is supplied by document layout, with ancestry intact; there is no default
   * that flattens lists, tables or decorated block containers. */
  static async prepareTree(
    text: Pick<SkiaText, "editingLayoutAsync">,
    flow: RichStyleFlow,
    options: {
      readonly width: number;
      readonly paint: StyledParagraphPaint;
      readonly signal: AbortSignal;
      readonly fonts: Parameters<typeof skiaRichParagraphPlan>[2];
      readonly isEmbed: (node: RichTextTreeNode) => boolean;
      readonly place: (
        paragraph: Extract<RichStyleFlow, { kind: "paragraph" }>,
        ancestors: readonly Extract<RichStyleFlow, { kind: "block" }>[],
      ) => RichParagraphPlacement;
    },
  ): Promise<SkiaRichDocument> {
    if (options.signal.aborted) throw options.signal.reason;
    const source = new RichDocumentSource(flow, options.isEmbed);
    const plans: RichParagraphPlan[] = [];
    const missing = new Set<string>();
    const visit = (
      item: RichStyleFlow,
      ancestors: readonly Extract<RichStyleFlow, { kind: "block" }>[],
    ): void => {
      if (item.kind === "block") {
        const parents = Object.freeze([...ancestors, item]);
        item.children.forEach((child) => visit(child, parents));
      } else {
        const result = skiaRichParagraphPlan(
          item,
          options.place(item, ancestors),
          options.fonts,
          options.paint,
        );
        plans.push(result.plan);
        for (const name of result.missingFamilies) missing.add(name);
      }
    };
    visit(flow, []);
    return SkiaRichDocument.prepare(
      text,
      plans,
      options.width,
      options.paint,
      options.signal,
      source,
      Object.freeze([...missing]),
    );
  }

  static async prepare(
    text: Pick<SkiaText, "editingLayoutAsync">,
    plans: readonly RichParagraphPlan[],
    width: number,
    paint: StyledParagraphPaint | null,
    signal: AbortSignal,
    source?: RichDocumentSource,
    missingFamilies: readonly string[] = [],
  ): Promise<SkiaRichDocument> {
    if (signal.aborted) throw signal.reason;
    if (!Number.isFinite(width) || width < 0) throw new RangeError("Invalid rich document width");
    if (!plans.length) throw new Error("Rich document layout requires an empty paragraph");
    if (
      source &&
      (source.paragraphs.length !== plans.length ||
        plans.some((plan, index) => {
          const expected = source.paragraphs[index].source;
          const breaks = plan.hardBreaks ?? [];
          return (
            plan.source !== expected.text ||
            breaks.length !== expected.hardBreaks.length ||
            breaks.some((offset, index) => offset !== expected.hardBreaks[index])
          );
        }))
    )
      throw new Error("Rich layout plans do not match the document source");
    const capturedMissing = Object.freeze([...missingFamilies]);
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
        [plan.gapBefore, plan.gapAfter ?? 0, plan.insetLeft, plan.insetRight].some(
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
        const height = plan.collapseEmpty && !paragraph.offsets.text.length ? 0 : paragraph.height;
        blocks.push({ paragraph, left: plan.insetLeft, top, end: plan.source.length, height });
        top += height + (plan.gapAfter ?? 0);
        contentWidth = Math.max(contentWidth, plan.insetLeft + paragraph.width + plan.insetRight);
      }
      if (signal.aborted) throw signal.reason;
      return new SkiaRichDocument(contentWidth, top, blocks, source, capturedMissing);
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
    if (next && y > (current.top + current.height + next.top) / 2) index++;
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
      if (index < to.block && block.height > 0)
        rects.push(this.caret({ block: index, offset: block.end }));
    }
    return rects;
  }

  #treeSource(): RichDocumentSource {
    this.#check();
    if (!this.source) throw new Error("Rich document layout has no tree source");
    return this.source;
  }

  treeCaret(point: RichTextTreePoint, affinity: -1 | 1 = 1): Rect {
    return this.caret(this.#treeSource().position(point, affinity), affinity);
  }

  treeHit(x: number, y: number, affinity: -1 | 1 = 1): RichTextTreePoint {
    return this.#treeSource().point(this.hit(x, y, affinity), affinity);
  }

  /** Move by one actual shaped row, preserving the desired document x through
   * short and empty paragraphs. The shared owner admits the returned point;
   * this geometry object never mutates selection or keeps a navigation cursor. */
  treeVertical(
    point: RichTextTreePoint,
    direction: -1 | 1,
    desiredX?: number,
    affinity: -1 | 1 = 1,
  ): { readonly point: RichTextTreePoint; readonly x: number; readonly affinity: -1 | 1 } {
    const source = this.#treeSource();
    const position = source.position(point, affinity);
    const x = desiredX ?? this.caret(position, affinity).left;
    if (!Number.isFinite(x) || (direction !== -1 && direction !== 1))
      throw new RangeError("Invalid rich vertical navigation");
    let index = position.block;
    let block = this.blocks[index];
    let line = block.paragraph.line(position.offset, affinity) + direction;
    if (line < 0 || line >= block.paragraph.lineCount) {
      do {
        index += direction;
      } while (this.blocks[index]?.height === 0);
      if (index < 0 || index >= this.blocks.length)
        return { point: source.point(position, affinity), x, affinity };
      block = this.blocks[index];
      line = direction > 0 ? 0 : block.paragraph.lineCount - 1;
    }
    const hit = block.paragraph.hitLine(line, x - block.left);
    return {
      point: source.point({ block: index, offset: hit.offset }, hit.affinity),
      x,
      affinity: hit.affinity,
    };
  }

  /** The logical step (-1 back, 1 forward) the Left or Right key takes from a
   * point. As in Chromium, the paragraph's base direction decides: Left moves
   * forward in a right-to-left paragraph, including through runs of the other
   * direction, which keep logical order. */
  #logical(position: RichParagraphPosition, physical: "left" | "right"): -1 | 1 {
    const rtl = this.#block(position).paragraph.direction === "rtl";
    return (physical === "right") !== rtl ? 1 : -1;
  }

  /** Move by one grapheme or word in the paragraph's displayed text (collapsed
   * white space is one step, as in the browser), or across to the next
   * paragraph with a line box: a step off an edge lands on the neighbour's
   * near edge, skipping collapsed empty blocks. Left and Right are resolved by
   * the paragraph's direction. */
  treeHorizontal(
    point: RichTextTreePoint,
    physical: "left" | "right",
    granularity: "character" | "word",
    affinity: -1 | 1 = 1,
  ): { readonly point: RichTextTreePoint; readonly affinity: -1 | 1 } {
    const source = this.#treeSource();
    const position = source.position(point, affinity);
    const block = this.#block(position);
    const direction = this.#logical(position, physical);
    const offsets = block.paragraph.offsets;
    const next = richTextStep(
      offsets.text,
      offsets.toDisplay(position.offset, affinity),
      direction,
      granularity,
    );
    if (next !== null) {
      const offset = offsets.toSource(next, direction);
      return { point: source.point({ block: position.block, offset }, 1), affinity: 1 };
    }
    let index = position.block;
    do {
      index += direction;
    } while (this.blocks[index]?.height === 0);
    if (index < 0 || index >= this.blocks.length)
      return { point: source.point(position, affinity), affinity };
    const offset = direction > 0 ? 0 : this.blocks[index].end;
    return { point: source.point({ block: index, offset }, direction), affinity: 1 };
  }

  treeRanges({ anchor, focus }: RichTextTreeSelection): readonly Rect[] {
    const source = this.#treeSource();
    const order = source.compare(anchor, focus);
    if (!order) return [];
    const from = source.position(order < 0 ? anchor : focus, 1);
    const to = source.position(order < 0 ? focus : anchor, -1);
    // A range entirely between paragraph subtrees contains no painted content.
    if (from.block > to.block || (from.block === to.block && from.offset > to.offset)) return [];
    return this.ranges(from, to);
  }

  /** The line edge the Left or Right key reaches with the line modifier: the
   * paragraph's direction decides which logical end that is. */
  treeLineEdge(
    point: RichTextTreePoint,
    physical: "left" | "right",
    affinity: -1 | 1 = 1,
  ): { readonly point: RichTextTreePoint; readonly affinity: -1 | 1 } {
    const position = this.#treeSource().position(point, affinity);
    return this.treeBoundary(point, "line", this.#logical(position, physical), affinity);
  }

  /** Visual line edges use shaping; paragraph/document edges retain structural
   * positions, including empty paragraphs. No selection is mutated here. */
  treeBoundary(
    point: RichTextTreePoint,
    kind: "line" | "paragraph" | "document",
    direction: -1 | 1,
    affinity: -1 | 1 = 1,
  ): { readonly point: RichTextTreePoint; readonly affinity: -1 | 1 } {
    const source = this.#treeSource();
    const position = source.position(point, affinity);
    if (direction !== -1 && direction !== 1)
      throw new RangeError("Invalid rich boundary navigation");
    if (kind === "line") {
      const paragraph = this.#block(position).paragraph;
      // The logical start is the left edge of a left-to-right line and the
      // right edge of a right-to-left one (aligned anywhere in its box).
      const left = direction < 0 !== (paragraph.direction === "rtl");
      const hit = paragraph.hitLine(
        paragraph.line(position.offset, affinity),
        left ? -1e9 : 1e9,
        // Inside the line's shown text: after hidden leading white space at
        // its start, before hidden trailing white space at its end.
        direction < 0 ? 1 : -1,
      );
      return {
        point: source.point({ block: position.block, offset: hit.offset }, hit.affinity),
        affinity: hit.affinity,
      };
    }
    const block =
      kind === "document" ? (direction < 0 ? 0 : this.blocks.length - 1) : position.block;
    const offset = direction < 0 ? 0 : this.blocks[block].end;
    return { point: source.point({ block, offset }, direction), affinity: direction };
  }

  draw(canvas: SkiaCanvas, x: number, y: number, viewport: { top: number; bottom: number }): void {
    this.#check();
    for (const block of this.blocks) {
      if (block.top > viewport.bottom) break;
      if (block.height > 0 && block.top + block.height >= viewport.top)
        block.paragraph.draw(canvas, x + block.left, y + block.top);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    release(this.blocks);
  }
}
