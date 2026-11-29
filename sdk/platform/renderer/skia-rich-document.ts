import { awaitRichEditingGeometry, EditingGeometryPending } from "./skia-editing-proxy.ts";
import { textMeasureTrace } from "./skia-text-measure-debug.ts";
import { textCaretCharacter } from "./text-caret.ts";
import { skiaRichParagraphPlan, type RichParagraphPlacement } from "./skia-rich-plan.ts";
import type { RichStyleFlow } from "./rich-style-flow.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";
import { SkiaRichParagraph, type SkiaRichParagraphCache } from "./skia-rich-paragraph.ts";
import { richTextStep } from "./rich-text-words.ts";
import type { SkiaText } from "./skia-text.ts";
import type { InputColor, SkiaApi, SkiaCanvas, SkiaSvgDocument } from "./skia-api.ts";
import type { WrapBand } from "./float-wrap.ts";
import type {
  StyledParagraphPaint,
  ParagraphTypography,
  ParagraphRangeState,
} from "./skia-paragraph.ts";
import type { Rect } from "./types.ts";
import { RichDocumentSource, type RichParagraphPosition } from "./rich-document-source.ts";
import type { RichTextTreePoint, RichTextTreeSelection } from "./rich-text-contract.ts";
import { skiaAt } from "./skia-values.ts";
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
  /** Source offsets of floated boxes' anchors, which white space collapses
   * across (rich-text-whitespace.ts). */
  readonly outOfFlow?: readonly number[];
  readonly gapBefore: number;
  readonly gapAfter?: number;
  /** Empty authored block boxes can have zero flow height while retaining a
   * structural caret. The host profile distinguishes these from BR lines. */
  readonly collapseEmpty?: boolean;
  readonly insetLeft: number;
  readonly insetRight: number;
  /** The paragraph's box width, when it is not the document's less the
   * insets: a table cell past the editor's right edge (a table whose columns'
   * min-content widths do not fit overflows, as in the browser). */
  readonly boxWidth?: number;
  /** Inline highlights, painted behind their runs' glyphs only (the font's
   * ascent to descent, as the browser paints an inline box's background). */
  readonly backgrounds?: readonly RichParagraphBackground[];
}
export interface RichParagraphBackground {
  readonly start: number;
  readonly end: number;
  readonly color: InputColor;
}

/** Box paint a document layout adds around its paragraphs: block
 * backgrounds and borders behind the text, list markers in front of it. */
export type RichBoxPaint =
  | {
      readonly kind: "rect";
      readonly layer: "background" | "foreground";
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
      readonly color: InputColor;
    }
  | {
      readonly kind: "oval";
      readonly layer: "foreground";
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
      readonly color: InputColor;
      /** A stroke width draws a ring centred on the rect's edge. */
      readonly stroke?: number;
    }
  | {
      readonly kind: "text";
      readonly layer: "foreground";
      readonly paragraph: SkiaRichParagraph;
      readonly left: number;
      readonly top: number;
    }
  | {
      /** Embedded art: an SVG document drawn into its box. The document
       * belongs to the editor's art cache, not to this layout. */
      readonly kind: "art";
      readonly layer: "foreground";
      readonly document: SkiaSvgDocument;
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    };

/** An embedded object as laid out: its tree path and its art's box. */
export interface RichObjectBox {
  readonly path: readonly number[];
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** One shaped paragraph as a layout sees it before placing it. */
export interface RichShapedParagraph {
  readonly paragraph: SkiaRichParagraph;
  readonly plan: RichParagraphPlan;
}

/** Where a layout put the shaped paragraphs (in plan order), the document's
 * height, and the box paint it adds. Text paints pass to the document, which
 * disposes them with itself. */
export interface RichArrangement {
  readonly tops: readonly number[];
  /** Per paragraph: false for an empty block with no line box (it keeps a
   * structural caret but takes no height). */
  readonly lineBoxes: readonly boolean[];
  readonly height: number;
  readonly paints: readonly RichBoxPaint[];
  /** Per paragraph, the box that reaches it (a table cell), or null. */
  readonly areas?: readonly (AreaRect | null)[];
  /** The embedded objects, in document order. */
  readonly objects?: readonly RichObjectBox[];
  /** How far right the arranged content reaches (a table wider than the
   * document), for the scrollable width. */
  readonly width?: number;
}

interface Block {
  readonly paragraph: SkiaRichParagraph;
  readonly left: number;
  readonly top: number;
  readonly end: number;
  readonly height: number;
  /** The width it was laid out in (its column, for a table cell's). */
  readonly width: number;
  /** The box a pointer inside reaches this paragraph from (a table cell's
   * row), when it is larger than the paragraph's own lines. */
  readonly area: AreaRect | null;
}
interface AreaRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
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
  readonly #lifetime = new AbortController();
  #geometryRevision = 0;
  #composedRevision = 0;
  #unwatchParagraphs: (() => void)[] = [];
  #recompose: ((signal: AbortSignal) => Promise<void>) | null = null;
  #reflow: EditingGeometryPending | null = null;
  #reflowError: unknown;
  #watchParagraphs(): void {
    for (const unwatch of this.#unwatchParagraphs) unwatch();
    this.#unwatchParagraphs = this.blocks.map(({ paragraph }) =>
      paragraph.onGeometryReplacement(() => {
        this.#geometryRevision++;
      }),
    );
  }
  #ensureGeometry(): void {
    this.#check();
    // Propagate the original asynchronous geometry failure identity to the matching caller.
    // oxlint-disable-next-line typescript/only-throw-error
    if (this.#reflowError) throw this.#reflowError;
    // The matching geometry/input catch recognizes this non-Error pending token and retries.
    // oxlint-disable-next-line typescript/only-throw-error
    if (this.#reflow) throw this.#reflow;
    if (this.#geometryRevision === this.#composedRevision || !this.#recompose) return;
    this.#composedRevision = this.#geometryRevision;
    // A reflow may reshape float neighbours. Keep the old paint alive until
    // the new placements commit, including when disposal interrupts the work.
    const retained = this.blocks.map(({ paragraph }) => paragraph.retain());
    const ready = this.#recompose(this.#lifetime.signal)
      .then(() => {
        textMeasureTrace("rich-reflow", { height: this.height });
      })
      .catch((error: unknown) => {
        this.#reflowError = error;
      })
      .finally(() => {
        for (const paragraph of retained) paragraph.dispose();
        this.#reflow = null;
        if (this.#disposed) this.#release();
      });
    this.#reflow = new EditingGeometryPending(ready);
    // The matching geometry/input catch recognizes this non-Error pending token and retries.
    // oxlint-disable-next-line typescript/only-throw-error
    throw this.#reflow;
  }

  /** Find is a decoration: failed prefetch must never reject document install. */
  async prepareRanges(
    selections: readonly RichTextTreeSelection[],
    signal: AbortSignal,
  ): Promise<readonly (readonly Rect[])[]> {
    const result: (readonly Rect[])[] = [];
    // Each worker reply yields a task. Bound both request construction and
    // retained replies when Find matches most words in a large paragraph.
    for (let start = 0; start < selections.length; start += 256) {
      result.push(
        ...(await Promise.all(
          selections.slice(start, start + 256).map(async (selection) => {
            try {
              return await awaitRichEditingGeometry(() => this.treeRanges(selection), signal);
            } catch (error) {
              if (signal.aborted) throw signal.reason;
              textMeasureTrace("rich-highlight-unavailable", { error: String(error) });
              return [];
            }
          }),
        )),
      );
    }
    return result;
  }

  paintReady(viewport: { top: number; bottom: number }): boolean {
    return (
      this.blocks.every(
        (block) =>
          block.height === 0 ||
          block.top > viewport.bottom ||
          block.top + block.height < viewport.top ||
          block.paragraph.paintReady,
      ) &&
      this.paints.every(
        (paint) =>
          paint.kind !== "text" ||
          paint.top > viewport.bottom ||
          paint.top + paint.paragraph.height < viewport.top ||
          paint.paragraph.paintReady,
      )
    );
  }

  private constructor(
    public width: number,
    public height: number,
    private blocks: readonly Block[],
    private readonly source?: RichDocumentSource,
    readonly missingFamilies: readonly string[] = Object.freeze([]),
    private paints: readonly RichBoxPaint[] = Object.freeze([]),
    /** The embedded objects' art boxes, in document order. */
    public objects: readonly RichObjectBox[] = Object.freeze([]),
  ) {
    this.#watchParagraphs();
  }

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
        item.children.forEach((child) => {
          visit(child, parents);
        });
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
    arrange?: (
      shaped: readonly RichShapedParagraph[],
      signal: AbortSignal,
      /** Shape a paragraph again wrapped beside floats (its old shape is
       * released); `shaped` then holds the new one. */
      reshape: (index: number, bands: readonly WrapBand[]) => Promise<SkiaRichParagraph>,
    ) => Promise<RichArrangement>,
    cache?: SkiaRichParagraphCache,
  ): Promise<SkiaRichDocument> {
    const isAborted = () => signal.aborted;
    if (signal.aborted) throw signal.reason;
    if (!Number.isFinite(width) || width < 0) throw new RangeError("Invalid rich document width");
    if (!plans.length) throw new Error("Rich document layout requires an empty paragraph");
    if (
      source &&
      (source.paragraphs.length !== plans.length ||
        plans.some((plan, index) => {
          const expected = skiaAt(source.paragraphs, index, "Rich source paragraph").source;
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
    const boxWidth = (plan: RichParagraphPlan) =>
      plan.boxWidth ?? Math.max(0, width - plan.insetLeft - plan.insetRight);
    const captured = plans.map((plan) => ({
      ...plan,
      style: {
        ...plan.style,
        fontFamilies: plan.style.fontFamilies && [...plan.style.fontFamilies],
      },
      hardBreaks: [...(plan.hardBreaks ?? [])],
      outOfFlow: [...(plan.outOfFlow ?? [])],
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
        [
          plan.gapBefore,
          plan.gapAfter ?? 0,
          plan.insetLeft,
          plan.insetRight,
          plan.boxWidth ?? 0,
        ].some((value) => !Number.isFinite(value) || value < 0)
      )
        throw new RangeError("Invalid rich paragraph placement");
    }
    const shaped: RichShapedParagraph[] = [];
    let paints: readonly RichBoxPaint[] = [];
    try {
      for (const plan of captured) {
        const paragraph = await (cache ?? SkiaRichParagraph).prepare(
          text,
          plan.source,
          plan.style,
          boxWidth(plan),
          plan.color,
          plan.ranges,
          paint,
          signal,
          plan.whitespace,
          plan.hardBreaks,
          plan.backgrounds,
          [],
          plan.outOfFlow,
        );
        shaped.push({ paragraph, plan });
      }
      if (isAborted()) throw signal.reason;
      const compose = async (layoutSignal: AbortSignal) => {
        let paints: readonly RichBoxPaint[] = [];
        try {
          let tops: number[];
          let heights: number[];
          let height: number;
          let areas: readonly (AreaRect | null)[] = [];
          let objects: readonly RichObjectBox[] = [];
          let arranged = 0;
          if (arrange) {
            const reshape = async (index: number, bands: readonly WrapBand[]) => {
              const { plan, paragraph: old } = skiaAt(shaped, index, "Shaped rich paragraph");
              if (old.unavailable) return old;
              const paragraph = await (cache ?? SkiaRichParagraph).prepare(
                text,
                plan.source,
                plan.style,
                boxWidth(plan),
                plan.color,
                plan.ranges,
                paint,
                layoutSignal,
                plan.whitespace,
                plan.hardBreaks,
                plan.backgrounds,
                bands,
                plan.outOfFlow,
              );
              shaped[index] = { paragraph, plan };
              old.dispose();
              return paragraph;
            };
            const arrangement = await arrange(shaped, layoutSignal, reshape);
            paints = arrangement.paints;
            if (layoutSignal.aborted) throw layoutSignal.reason;
            if (
              arrangement.tops.length !== shaped.length ||
              arrangement.lineBoxes.length !== shaped.length ||
              ![...arrangement.tops, arrangement.height].every(Number.isFinite)
            )
              throw new RangeError("Invalid rich document arrangement");
            tops = [...arrangement.tops];
            areas = arrangement.areas ?? [];
            objects = arrangement.objects ?? [];
            const arrangementWidth = arrangement.width;
            arranged =
              arrangementWidth !== undefined && Number.isFinite(arrangementWidth)
                ? arrangementWidth
                : 0;
            heights = shaped.map(({ paragraph }, index) =>
              skiaAt(arrangement.lineBoxes, index, "Rich paragraph line box")
                ? paragraph.height
                : 0,
            );
            height = arrangement.height;
          } else {
            tops = [];
            heights = [];
            let top = 0;
            for (const { paragraph, plan } of shaped) {
              top += plan.gapBefore;
              const value =
                plan.collapseEmpty && !paragraph.offsets.text.length ? 0 : paragraph.height;
              tops.push(top);
              heights.push(value);
              top += value + (plan.gapAfter ?? 0);
            }
            height = top;
          }
          let contentWidth = Math.max(width, arranged);
          const blocks = shaped.map(({ paragraph, plan }, index) => {
            contentWidth = Math.max(
              contentWidth,
              plan.insetLeft + Math.max(paragraph.width, boxWidth(plan)) + plan.insetRight,
            );
            return {
              paragraph,
              left: plan.insetLeft,
              top: skiaAt(tops, index, "Rich paragraph top"),
              end: plan.source.length,
              height: skiaAt(heights, index, "Rich paragraph height"),
              width: boxWidth(plan),
              area: areas[index] ?? null,
            };
          });
          return {
            width: contentWidth,
            height,
            blocks,
            paints: Object.freeze([...paints]),
            objects: Object.freeze([...objects]),
          };
        } catch (error) {
          for (const item of paints) if (item.kind === "text") item.paragraph.dispose();
          throw error;
        }
      };
      const initial = await compose(signal);
      paints = initial.paints;
      const document = new SkiaRichDocument(
        initial.width,
        initial.height,
        initial.blocks,
        source,
        capturedMissing,
        initial.paints,
        initial.objects,
      );
      document.#recompose = async (layoutSignal) => {
        const original = [...shaped];
        try {
          const next = await compose(layoutSignal);
          for (const item of document.paints) if (item.kind === "text") item.paragraph.dispose();
          document.width = next.width;
          document.height = next.height;
          document.blocks = next.blocks;
          document.paints = next.paints;
          document.objects = next.objects;
          document.#watchParagraphs();
        } catch (error) {
          for (let i = 0; i < shaped.length; i++) {
            const current = skiaAt(shaped, i, "Shaped rich paragraph");
            const prior = skiaAt(original, i, "Original rich paragraph");
            if (current.paragraph !== prior.paragraph) {
              current.paragraph.dispose();
              shaped[i] = { ...prior, paragraph: prior.paragraph.retain() };
            }
          }
          throw error;
        }
      };
      return document;
    } catch (error) {
      const errors: unknown[] = [error];
      for (const item of paints)
        if (item.kind === "text")
          try {
            item.paragraph.dispose();
          } catch (failure) {
            errors.push(failure);
          }
      release(
        shaped.map(({ paragraph }) => ({
          paragraph,
          left: 0,
          top: 0,
          end: 0,
          height: 0,
          width: 0,
          area: null,
        })),
        errors,
      );
      throw error;
    }
  }

  assertExportable(): void {
    this.#check();
    const index = this.blocks.findIndex(({ paragraph }) => paragraph.unavailable);
    if (index >= 0)
      throw new Error(
        `Cannot export: paragraph ${String(index + 1)} is displayed as an excerpt. The full source is preserved; reduce the paragraph or export its source instead.`,
      );
  }

  #check(): void {
    if (this.#disposed) throw this.#retired;
  }

  /** The spans a page must not end inside, in document coordinates: every
   *  line box and every embedded object (a printed page breaks between
   *  lines, as a browser's does). */
  unbreakable(): readonly { readonly top: number; readonly bottom: number }[] {
    this.#check();
    const spans: { top: number; bottom: number }[] = [];
    for (const block of this.blocks)
      for (let index = 0; index < block.paragraph.lineCount; index++) {
        const line = block.paragraph.lineBox(index);
        spans.push({
          top: block.top + line.top,
          bottom: block.top + line.bottom,
        });
      }
    for (const object of this.objects)
      spans.push({ top: object.top, bottom: object.top + object.height });
    return spans.sort((a, b) => a.top - b.top);
  }

  #block(position: RichParagraphPosition): Block {
    this.#ensureGeometry();
    const block = Number.isInteger(position.block) ? this.blocks[position.block] : undefined;
    if (!block) throw new RangeError("Rich paragraph position is outside the document");
    block.paragraph.offsets.toDisplay(position.offset);
    return block;
  }

  /** The caret's line box; `text` narrows it to the text's own box, which
   * is the caret a browser draws (navigation and selection keep the line). */
  caret(position: RichParagraphPosition, affinity: -1 | 1 = 1, text = false): Rect {
    const block = this.#block(position);
    const box = block.paragraph.caret(position.offset, affinity, text);
    return placedRect(box, block);
  }

  /** The paragraph a pointer reaches: one whose box (a table cell) holds the
   * point, else the nearest with a line box — beside it before above or
   * below it, so a point in a column reaches that column's paragraph. */
  #blockAt(x: number, y: number): number {
    const distance = (start: number, size: number, at: number) =>
      at < start ? start - at : at > start + size ? at - (start + size) : 0;
    let best = -1;
    let score: [number, number, number] = [Infinity, Infinity, Infinity];
    this.blocks.forEach((block, index) => {
      if (block.height === 0) return;
      const area = block.area;
      const inside =
        !!area &&
        distance(area.left, area.width, x) === 0 &&
        distance(area.top, area.height, y) === 0;
      const dx = distance(block.left, block.width, x);
      const dy = distance(block.top, block.height, y);
      const next: [number, number, number] = [inside ? 0 : dx > 0 ? 2 : 1, dy, dx];
      const order = next.findIndex((value, at) => value !== skiaAt(score, at, "Rich block score"));
      if (
        order < 0 ||
        skiaAt(next, order, "Rich block distance") > skiaAt(score, order, "Rich block score")
      )
        return;
      best = index;
      score = next;
    });
    return best < 0 ? 0 : best;
  }

  /** The paragraph a vertical move leaves a line for: the nearest one wholly
   * below (or above) it, and among those beside each other (a table row's
   * cells) the one under the desired x. */
  #blockBeyond(from: number, line: Rect, direction: -1 | 1, x: number): number | null {
    const candidates = this.blocks
      .map((block, index) => ({ block, index }))
      .filter(
        ({ block, index }) =>
          index !== from &&
          block.height > 0 &&
          (direction > 0
            ? block.top >= line.bottom - 0.5
            : block.top + block.height <= line.top + 0.5),
      );
    if (!candidates.length) return null;
    const gap = ({ block }: (typeof candidates)[number]) =>
      direction > 0 ? block.top - line.bottom : line.top - (block.top + block.height);
    const nearest = candidates.reduce((a, b) => (gap(b) < gap(a) ? b : a));
    const row = candidates.filter(({ block }) =>
      direction > 0
        ? block.top < nearest.block.top + nearest.block.height
        : block.top + block.height > nearest.block.top,
    );
    const dx = ({ block }: (typeof candidates)[number]) =>
      x < block.left
        ? block.left - x
        : x > block.left + block.width
          ? x - block.left - block.width
          : 0;
    return row.reduce((a, b) => (dx(b) < dx(a) || (dx(b) === dx(a) && gap(b) < gap(a)) ? b : a))
      .index;
  }

  hit(x: number, y: number, affinity: -1 | 1 = 1): RichParagraphPosition {
    this.#check();
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw new RangeError("Invalid rich pointer position");
    const index = this.#blockAt(x, y);
    const block = skiaAt(this.blocks, index, "Rich document block");
    return {
      block: index,
      offset: block.paragraph.hit(x - block.left, y - block.top, affinity),
    };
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
      const block = skiaAt(this.blocks, index, "Rich document block");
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
    this.#ensureGeometry();
    if (!this.source) throw new Error("Rich document layout has no tree source");
    return this.source;
  }

  treeCaret(point: RichTextTreePoint, affinity: -1 | 1 = 1, text = false): Rect {
    return this.caret(this.#treeSource().position(point, affinity), affinity, text);
  }

  /** The next character's painted cell, retaining the insertion caret's text height. */
  treeCaretCell(point: RichTextTreePoint, affinity: -1 | 1 = 1): Rect {
    const position = this.#treeSource().position(point, affinity);
    const block = this.#block(position);
    const caret = this.caret(position, affinity, true);
    const character = textCaretCharacter(block.paragraph.offsets.source, position.offset);
    const end = Math.min(block.end, position.offset + character.length);
    const range = block.paragraph.ranges(position.offset, end)[0];
    const width = range?.width || caret.height / 2;
    const left = range ? block.left + range.left : caret.left;
    return { ...caret, left, right: left + width, width };
  }

  treeHit(x: number, y: number, affinity: -1 | 1 = 1): RichTextTreePoint {
    return this.#treeSource().point(this.hit(x, y, affinity), affinity);
  }

  /** Move by one actual shaped row, preserving the desired document x through
   * short and empty paragraphs. The shared owner admits the returned point;
   * this geometry object never mutates selection or keeps a navigation cursor. */
  treeVertical(
    point: RichTextTreePoint,
    direction: number,
    desiredX?: number,
    affinity: -1 | 1 = 1,
  ): { readonly point: RichTextTreePoint; readonly x: number; readonly affinity: -1 | 1 } {
    const source = this.#treeSource();
    const position = source.position(point, affinity);
    const x = desiredX ?? this.caret(position, affinity).left;
    if (!Number.isFinite(x) || (direction !== -1 && direction !== 1))
      throw new RangeError("Invalid rich vertical navigation");
    let index = position.block;
    let block = skiaAt(this.blocks, index, "Rich document block");
    let line = block.paragraph.line(position.offset, affinity) + direction;
    if (line < 0 || line >= block.paragraph.lineCount) {
      const next = this.#blockBeyond(index, this.caret(position, affinity), direction, x);
      if (next === null) return { point: source.point(position, affinity), x, affinity };
      index = next;
      block = skiaAt(this.blocks, index, "Rich document block");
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
    const offset = direction > 0 ? 0 : skiaAt(this.blocks, index, "Rich document block").end;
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
    direction: number,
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
    const offset = direction < 0 ? 0 : skiaAt(this.blocks, block, "Rich document block").end;
    return { point: source.point({ block, offset }, direction), affinity: direction };
  }

  #drawPaints(
    kit: SkiaApi,
    canvas: SkiaCanvas,
    x: number,
    y: number,
    viewport: { top: number; bottom: number },
    layer: "background" | "foreground",
  ): void {
    const paint = new kit.Paint();
    try {
      for (const item of this.paints) {
        if (item.layer !== layer) continue;
        if (item.kind === "text") {
          if (item.top <= viewport.bottom && item.top + item.paragraph.height >= viewport.top)
            item.paragraph.draw(canvas, x + item.left, y + item.top);
          continue;
        }
        if (item.kind === "art") {
          if (item.top <= viewport.bottom && item.top + item.height >= viewport.top)
            item.document.render(canvas, x + item.left, y + item.top, item.width, item.height);
          continue;
        }
        if (item.top > viewport.bottom || item.top + item.height < viewport.top) continue;
        paint.setColor(item.color);
        const rect = kit.LTRBRect(
          x + item.left,
          y + item.top,
          x + item.left + item.width,
          y + item.top + item.height,
        );
        if (item.kind === "rect") {
          paint.setStyle(kit.PaintStyle.Fill);
          canvas.drawRect(rect, paint);
        } else {
          paint.setAntiAlias(true);
          if (item.stroke) {
            paint.setStyle(kit.PaintStyle.Stroke);
            paint.setStrokeWidth(item.stroke);
          } else paint.setStyle(kit.PaintStyle.Fill);
          canvas.drawOval(rect, paint);
          paint.setAntiAlias(false);
        }
      }
    } finally {
      paint.delete();
    }
  }

  /** Everything behind the selection: block backgrounds and borders, and the
   * inline highlights behind runs. */
  drawBackground(
    kit: SkiaApi,
    canvas: SkiaCanvas,
    x: number,
    y: number,
    viewport: { top: number; bottom: number },
  ): void {
    this.#check();
    this.#drawPaints(kit, canvas, x, y, viewport, "background");
    // Blocks are in document order, not vertical order (a table's cells), so
    // every one is checked.
    for (const block of this.blocks) {
      if (
        block.height > 0 &&
        block.top <= viewport.bottom &&
        block.top + block.height >= viewport.top
      )
        block.paragraph.drawBackground(kit, canvas, x + block.left, y + block.top);
    }
  }

  draw(
    canvas: SkiaCanvas,
    x: number,
    y: number,
    viewport: { top: number; bottom: number },
    kit?: SkiaApi,
  ): void {
    this.#check();
    // Blocks are in document order, not vertical order (a table's cells), so
    // every one is checked.
    for (const block of this.blocks) {
      if (
        block.height > 0 &&
        block.top <= viewport.bottom &&
        block.top + block.height >= viewport.top
      )
        block.paragraph.draw(canvas, x + block.left, y + block.top);
    }
    if (this.paints.length) {
      if (!kit) throw new Error("Rich document box paint requires the Skia API");
      this.#drawPaints(kit, canvas, x, y, viewport, "foreground");
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#lifetime.abort(this.#retired);
    if (!this.#reflow) this.#release();
  }

  #release(): void {
    for (const unwatch of this.#unwatchParagraphs) unwatch();
    this.#unwatchParagraphs = [];
    const errors: unknown[] = [];
    for (const item of this.paints)
      if (item.kind === "text")
        try {
          item.paragraph.dispose();
        } catch (error) {
          errors.push(error);
        }
    release(this.blocks, errors);
  }
}
