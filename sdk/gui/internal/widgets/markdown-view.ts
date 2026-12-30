// MarkdownView: renders a StyledDocument (sdk/gui/styled-document.ts) as
// retained toolkit widgets — paragraphs and headings are styled-text widgets,
// lists are rows, code a CodeBlock, tables the Table family — so it needs no
// HTML, no stylesheet and no renderer of its own: every renderer that draws
// the widgets draws the document.
//
// The look is a closed value (`DocumentLook`). The default is the desktop's
// document look (Help): Cairo prose, Chakra Petch headings in the accent,
// a comfortable measure. A reader passes its own metrics.
//
// Links inside the text bubble to `onLink`; without a handler a link opens
// through the desktop's URL handler. Images name a source or a resource key
// the host resolves (`resources`); an `embed` block is a place the host fills
// with its own widget (`embed`).
//
// Vertical rhythm follows block layout: each block carries its own space
// below it, and a rule's larger space above it absorbs the space the block
// before it left (margin collapsing, done here as one margin per gap), so
// both renderers space it the same.
//
// Floating images (Omnia's Factbook flag and map) float right in a `flow`
// box: the text beside them wraps around them and runs the full width below
// them, as a browser float does, in both renderers.

import { Color } from "../../../std/color.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { Length } from "../../../platform/renderer/types.ts";
import {
  markdownDocument,
  type Block,
  type InlineImage,
  documentInlines,
  type ListItem,
  type StyledDocument,
} from "../../styled-document.ts";
import type { Run, RunFont } from "../../styled-text.ts";
import { Box } from "./box.ts";
import { Checkbox } from "./checkbox.ts";
import { Text, type TextStyle } from "./text.ts";
import { HEADING_SIZES } from "../type-scale.ts";
import { Link } from "./link.ts";
import { Image } from "./image.ts";
import { Table } from "./table.ts";
import { makeTableBody } from "./table-body.ts";
import { makeTableCell } from "./table-cell.ts";
import { makeTableHead } from "./table-head.ts";
import { makeTableHeaderCell } from "./table-header-cell.ts";
import { makeTableRow } from "./table-row.ts";
import { isWebAddress } from "../../../platform/web-address.ts";
import { hasWebPictures, WebPictures } from "../web-pictures.ts";
import type { Notice } from "./notice.ts";
import { accentColor, foregroundColor, Widget, widgetDesignMode } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

const HEADING_STYLES: Record<1 | 2 | 3 | 4 | 5 | 6, TextStyle> = {
  1: "heading1",
  2: "heading2",
  3: "heading3",
  4: "heading4",
  5: "heading5",
  6: "heading6",
};

function requiredAt<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];
  if (item === undefined) throw new RangeError(`${label} ${String(index)} is missing`);
  return item;
}

/** Some of a document's look: the fields given replace the default's. */
export type DocumentLookOverrides = Partial<DocumentLook>;

/** How a document looks. Every length is CSS pixels. */
export interface DocumentLook {
  /** The body face; null keeps the host's. */
  readonly font: RunFont | null;
  /** The body size; null keeps the host's (headings and code then scale
   *  from `size` fallbacks of 16). */
  readonly size: number | null;
  /** The document's line height (headings, captions and anything else
   *  without its own). */
  readonly lineHeight: number | "normal";
  /** Paragraphs' line height; null keeps the document's. */
  readonly textLineHeight: number | null;
  /** The text colour; null keeps the host's. */
  readonly color: Color | null;
  /** Letter spacing in em; null keeps the host's. */
  readonly tracking: number | null;
  /** The widest the whole document gets, padding included; null for the
   *  full width. */
  readonly maxWidth: number | null;
  /** The widest a line of body text runs; null for the document's width. */
  readonly measure: Length | null;
  readonly padX: number;
  readonly padY: number;
  readonly headingFont: RunFont | null;
  readonly headingColor: Color | null;
  /** h1…h6 sizes. */
  readonly headingSizes: readonly number[];
  /** Heading letter spacing in em; null keeps the body's. */
  readonly headingTracking: number | null;
  /** Space under h1–h3 and under h4–h6. */
  readonly headingGap: readonly number[];
  /** A rule under h1 (a reader's title). */
  readonly titleRule: boolean;
  /** Space under a paragraph, list, table, code block or quote. */
  readonly blockGap: number;
  /** Space under a list item. */
  readonly itemGap: number;
  /** A list's indent (the marker sits inside it). */
  readonly listIndent: number;
  /** Space between list items. */
  readonly itemSpacing: number;
  /** A list item's line height; null keeps the body's. */
  readonly itemLineHeight: number | null;
  /** A callout's padding: top, right, bottom, left (the left includes a
   *  list's marker indent). */
  readonly calloutPad: readonly number[];
}

/** The desktop's document look: Help's articles. */
export const DOCUMENT_LOOK: DocumentLook = {
  font: "prose",
  size: 16,
  lineHeight: 1.55,
  textLineHeight: null,
  color: Color.foreground,
  tracking: 0,
  // 680px of text inside 40px of padding each side.
  maxWidth: 760,
  measure: null,
  padX: 40,
  padY: 32,
  headingFont: "heading",
  headingColor: Color.accent,
  headingSizes: [...HEADING_SIZES],
  headingTracking: 0.04,
  headingGap: [16, 12],
  titleRule: false,
  blockGap: 14,
  itemGap: 4,
  listIndent: 28,
  itemSpacing: 4,
  itemLineHeight: null,
  calloutPad: [10, 14, 10, 42],
};

/** A resource-keyed image's state (`MarkdownView.resources`): ready with
 *  its source, still loading, missing, or hidden. */
export interface DocumentResource {
  /** The key an image block names as its source. */
  readonly key: string;
  /** Whether the image is ready, still loading, missing or hidden. */
  readonly state: "ready" | "loading" | "missing" | "hidden";
  /** The address to show once `ready`. */
  readonly source?: string;
}

function typeface<W extends Widget>(widget: W, family: RunFont): W {
  widgetKernel(widget).paint({
    typography: {
      ...widgetKernel(widget).state.paint.typography,
      family,
      ...(family === "mono" || family === "code" ? { letterSpacing: 0 } : {}),
    },
  });
  return widget;
}

/**
 * A styled document, rendered: headings, lists, tables, code, quotes and
 * images, in a readable look (Help's by default).
 *
 * @example
 * ```wren
 * import "gui/content" for MarkdownView
 * import "gui/styled-document" for StyledDocument
 * var page = MarkdownView.new(StyledDocument.markdown("# Hello\n\nSome *text*."))
 * ```
 *
 * @wren-control icon=notebook size=320x200 min=80x60
 * @wren-category Content
 */
export class MarkdownView extends Widget {
  #look: DocumentLook = DOCUMENT_LOOK;
  #lookChanges: DocumentLookOverrides = {};
  #document: StyledDocument = { blocks: [] };
  #resources = new Map<string, DocumentResource>();
  /** The host's widgets for `embed` blocks, by key; the view owns them. */
  #embeds = new Map<string, Widget>();
  /** The embed keys the current document places. */
  #embedKeys = new Set<string>();
  /** Rebuilt images, by resource key, so a resource change patches in place. */
  #images = new Map<string, { image: Image; missing: Text | null }[]>();

  /** Which pictures from the web wait for the user (`pictureBar`). */
  readonly #web = new WebPictures();

  #markdown = "";
  #scroller: Widget | null = null;
  #scrollTop = 0;
  #viewportHeight = 0;
  #viewportWidth = 0;
  #offsets: number[] = [0];
  #corrections: number[] = [];
  #measured = new Map<number, number>();
  #anchorDelta = 0;
  #measureScheduled = false;
  #range = { start: 0, end: 0 };
  #windowable = false;

  /** A view of a document (none: empty until `document`). */
  constructor(document?: StyledDocument) {
    super("box");
    this.flexCol().items("stretch").minW(0);
    // An embed not placed by the current document is out of the tree: the
    // children's dispose would not reach it.
    this.own(() => {
      for (const widget of this.#embeds.values()) widget.dispose();
      this.#embeds.clear();
    });
    this.#applyLook();
    if (document) this.document(document);
  }

  /** A document reflows to the width it is given, so Fill sets no floor at
   *  its widest picture or code line (the minW(0) above, kept under Fill). */
  protected override fillsWithoutContentFloor(axis: "width" | "height"): boolean {
    return axis === "width";
  }

  /** Window top-level blocks in an owning scroll viewport. The scroller must
   * wrap this view and be the only vertical scroller between them. Pass null
   * to detach; a detached view returns to full document layout.
   * Offscreen blocks are absent from native selection/copy and browser Find.
   * Short documents and float/embed layouts retain the full document tree. */
  virtualizeIn(scroller: Widget | null): this {
    if (this.#scroller === scroller) return this;
    if (scroller === null) {
      this.#scroller = null;
      this.#rebuild();
      return this;
    }
    const overflowY = widgetKernel(scroller).state.layout.overflowY;
    if (overflowY !== "auto" && overflowY !== "scroll")
      throw new Error("MarkdownView viewport must scroll vertically");
    this.#scroller = scroller;
    scroller.onOwnScroll(({ top }) => {
      if (this.lifecycle === "disposed" || this.#scroller !== scroller) return;
      this.#scrollTop = Math.max(0, top);
      this.#renderWindow();
    });
    scroller.onResize(({ id, width, height }) => {
      if (id !== scroller.id || this.lifecycle === "disposed" || this.#scroller !== scroller)
        return;
      if (width !== this.#viewportWidth) {
        this.#viewportWidth = width;
        this.#rebuildOffsets();
      }
      this.#viewportHeight = height;
      this.#renderWindow();
    });
    this.#rebuild();
    return this;
  }

  /** The document to show. */
  document(document: StyledDocument): this {
    this.#document = document;
    this.#web.shows(() => hasWebPictures(document));
    this.#markdown = "";
    this.#rebuild();
    return this;
  }

  /** The document shown. */
  getDocument(): StyledDocument {
    return this.#document;
  }

  /**
   * Shows Markdown text — headings, lists, emphasis, code, links, tables — as
   * the document.
   *
   * @wren-design label=Markdown row=multiline
   * @wren-default NAME
   */
  markdown(text: string): this {
    this.document(markdownDocument(text));
    this.#markdown = text;
    return this;
  }

  /** The Markdown text given to `markdown` ("" once a document is given instead). */
  getMarkdown(): string {
    return this.#markdown;
  }

  /** `document()` that follows a signal. */
  bindDocument(document: ReadSignal<StyledDocument>): this {
    return this.own(effect(() => this.document(document.get())));
  }

  /** Change the look; unspecified fields keep the default document look. */
  look(look: DocumentLookOverrides): this {
    this.#lookChanges = { ...look };
    this.#look = { ...DOCUMENT_LOOK, ...look };
    this.#applyLook();
    this.#rebuild();
    return this;
  }

  /**
   * The fields `look` replaced in the default look (none where it was never called).
   *
   * @wren-after-release A look's changes are a partial record (Partial of DocumentLook), which a
   * reader cannot give Wren yet; Wren sets the look with look().
   */
  getLook(): DocumentLookOverrides {
    return { ...this.#lookChanges };
  }

  /** Resolve resource-keyed images: a ready source shows, loading and hidden
   *  images take no space, a missing one says so. */
  resources(resources: readonly DocumentResource[]): this {
    this.#resources = new Map(resources.map((resource) => [resource.key, resource]));
    this.#showImages();
    return this;
  }

  /** The resources the document's resource-keyed images resolve to. */
  getResources(): DocumentResource[] {
    return [...this.#resources.values()];
  }

  /**
   * For a document somebody else wrote: from now on its pictures from the web
   * are not loaded, and this is the bar that says so. It shows only while the
   * document has some; its Show Pictures loads them in this view from then on
   * (`documentFrom`: whose). Place it above the view.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box
   * import "gui/content" for MarkdownView
   * var page = MarkdownView.new().markdown("![A map](https://example.com/map.png)")
   * var pane = Box.new().flow("column").children([page.pictureBar(), page])
   * ```
   */
  pictureBar(): Notice {
    const bar = this.#web.bar(hasWebPictures(this.#document), () => {
      this.#showImages();
    });
    this.#showImages();
    return bar;
  }

  /**
   * Whose the documents given from now on are, for the picture bar: `key`
   * tells people apart and `name` is shown. A yes there covers the documents
   * of that one only. Say it before the document.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box
   * import "gui/content" for MarkdownView
   * var page = MarkdownView.new()
   * var pane = Box.new().flow("column").children([page.pictureBar(), page])
   * page.documentFrom("ada", "Ada").markdown("![A map](https://example.com/map.png)")
   * ```
   */
  documentFrom(key: string, name: string): this {
    this.#web.next(key, name);
    return this;
  }

  /** A designer loads nothing from the web: the program does when it runs. */
  protected override designModeChanged(value: boolean): void {
    super.designModeChanged(value);
    this.#showImages();
  }

  #showImages(): void {
    for (const [key, placed] of this.#images) for (const one of placed) this.#showImage(key, one);
  }

  /** Fills the `embed` blocks with `key` with a widget (null leaves them
   *  empty). The view owns the widget from then on: it disposes the one a
   *  key held before, and every one when it is itself disposed. */
  embed(key: string, widget: Widget | null): this {
    const before = this.#embeds.get(key);
    if (before === widget) return this;
    if (before) {
      before.parent?.remove(before);
      before.dispose();
    }
    if (widget) this.#embeds.set(key, widget);
    else this.#embeds.delete(key);
    if (this.#embedKeys.has(key)) this.#rebuild();
    return this;
  }

  /** Disposes every embedded widget (a new page brings its own). */
  clearEmbeds(): this {
    const had = this.#embeds.size > 0;
    for (const widget of this.#embeds.values()) {
      widget.parent?.remove(widget);
      widget.dispose();
    }
    this.#embeds.clear();
    if (had && this.#embedKeys.size) this.#rebuild();
    return this;
  }

  #applyLook(): void {
    const look = this.#look;
    // A null field inherits the host's: clear whatever an earlier look set.
    if (look.font) typeface(this, look.font);
    else this.paint({ typography: { ...this.state.paint.typography, family: undefined } });
    this.letterSpacing(look.tracking ?? "inherit");
    this.size(look.size ?? "inherit");
    if (look.color) this.paintForeground(look.color);
    else this.paint({ foreground: undefined });
    this.lineHeight(look.lineHeight).padX(look.padX).padY(look.padY);
    if (look.maxWidth !== null) this.maxW(look.maxWidth);
  }

  #rebuild(): void {
    // Embeds are the host's widgets: take them out before the old blocks
    // are disposed, so a rebuild moves them rather than destroying them.
    for (const widget of this.#embeds.values()) widget.parent?.remove(widget);
    this.#embedKeys.clear();
    const old = this.childNodes.slice();
    this.#images.clear();
    this.#windowable =
      this.#document.blocks.length > 80 &&
      !this.#document.blocks.some(
        (block) => block.kind === "embed" || (block.kind === "image" && block.float),
      );
    this.#rebuildOffsets();
    if (this.#isWindowed()) {
      this.#range = { start: -1, end: -1 };
      this.#renderWindow();
    } else {
      this.#range = { start: 0, end: this.#document.blocks.length };
      this.replaceChildren(this.#body(this.#document.blocks));
    }
    for (const child of old) if (child.lifecycle !== "disposed") child.dispose();
  }

  #isWindowed(): boolean {
    return this.#scroller !== null && this.#windowable;
  }

  #validateViewport(): void {
    if (this.lifecycle !== "mounted" || !this.#scroller) return;
    let ancestor = this.parent;
    while (ancestor && ancestor !== this.#scroller) {
      const overflowY = widgetKernel(ancestor).state.layout.overflowY;
      if (overflowY === "auto" || overflowY === "scroll")
        throw new Error("MarkdownView viewport must be its nearest vertical scroller");
      ancestor = ancestor.parent;
    }
    if (ancestor !== this.#scroller) throw new Error("MarkdownView viewport must contain the view");
  }

  #estimate(block: Block): number {
    const width = Math.max(220, (this.#viewportWidth || 420) - this.#look.padX * 2);
    const charsPerLine = Math.max(20, Math.floor(width / 8));
    switch (block.kind) {
      case "paragraph":
      case "heading": {
        const lines = block.text.text
          .split("\n")
          .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
        return (
          lines * (block.kind === "heading" ? 34 : 25) +
          (block.spacing?.after ?? this.#look.blockGap)
        );
      }
      case "code":
        return block.code.split("\n").length * 22 + this.#look.blockGap;
      case "list":
        return block.items.length * 32 + this.#look.blockGap;
      case "quote":
        return block.blocks.length * 40 + this.#look.blockGap;
      case "table":
        return (block.rows.length + 1) * 32 + this.#look.blockGap;
      case "image":
        return 260;
      case "rule":
        return 36;
      case "embed":
        return 40;
    }
  }

  #rebuildOffsets(): void {
    this.#offsets = [0];
    this.#document.blocks.forEach((block, index) => {
      this.#offsets.push(
        requiredAt(this.#offsets, index, "Markdown offset") + this.#estimate(block),
      );
    });
    this.#corrections = Array<number>(this.#document.blocks.length + 1).fill(0);
    this.#measured.clear();
    this.#anchorDelta = 0;
  }

  #offsetAt(index: number): number {
    let offset = requiredAt(this.#offsets, index, "Markdown offset");
    for (let i = index; i > 0; i -= i & -i)
      offset += requiredAt(this.#corrections, i, "Markdown offset correction");
    return offset;
  }

  #recordHeight(index: number, height: number): void {
    if (!this.#isWindowed() || height <= 0) return;
    const previous =
      this.#measured.get(index) ??
      requiredAt(this.#offsets, index + 1, "Markdown offset") -
        requiredAt(this.#offsets, index, "Markdown offset");
    const delta = height - previous;
    if (Math.abs(delta) < 0.5) return;
    const aboveViewport = index < this.#indexAt(this.#scrollTop);
    this.#measured.set(index, height);
    for (let i = index + 1; i < this.#corrections.length; i += i & -i)
      this.#corrections[i] = requiredAt(this.#corrections, i, "Markdown offset correction") + delta;
    if (aboveViewport) this.#anchorDelta += delta;
    if (this.#measureScheduled) return;
    this.#measureScheduled = true;
    queueMicrotask(() => {
      this.#measureScheduled = false;
      if (this.lifecycle === "disposed" || !this.#isWindowed()) return;
      const adjustment = this.#anchorDelta;
      this.#anchorDelta = 0;
      if (adjustment && this.#scroller) {
        this.#scrollTop = Math.max(0, this.#scrollTop + adjustment);
        this.#scroller.scrollTo(0, this.#scrollTop);
      }
      this.#renderWindow();
    });
  }

  #indexAt(offset: number): number {
    let low = 0;
    let high = this.#document.blocks.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.#offsetAt(mid + 1) <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  #renderWindow(): void {
    if (!this.#isWindowed()) return;
    this.#validateViewport();
    const count = this.#document.blocks.length;
    const start = Math.max(0, this.#indexAt(Math.max(0, this.#scrollTop - 600)));
    const end = Math.min(
      count,
      this.#indexAt(this.#scrollTop + (this.#viewportHeight || 600) + 600) + 1,
    );
    if (this.#range.start === start && this.#range.end === end && this.childNodes.length) {
      const before = this.childNodes[0];
      const after = this.childNodes.at(-1);
      if (before instanceof Box) before.h(this.#offsetAt(start));
      if (after instanceof Box) after.h(this.#offsetAt(count) - this.#offsetAt(end));
      return;
    }
    this.#range = { start, end };
    const before = new Box().flexNone().h(this.#offsetAt(start));
    const after = new Box().flexNone().h(this.#offsetAt(count) - this.#offsetAt(end));
    const blocks = this.#blocks(
      this.#document.blocks.slice(start, end),
      "body",
      false,
      start ? this.#spaceAbove(requiredAt(this.#document.blocks, start, "Markdown block")) : 0,
    );
    if (end < count && blocks.length) {
      const last = blocks.at(-1);
      const nextBlock = this.#document.blocks[end];
      if (last && nextBlock)
        last.mB(
          Math.max(
            widgetKernel(last).state.layout.margin?.bottom ?? 0,
            this.#spaceAbove(nextBlock),
          ),
        );
    }
    blocks.forEach((widget, local) => {
      const index = start + local;
      widget.onResize(({ id, height }) => {
        if (id !== widget.id || widget.lifecycle === "disposed") return;
        const margin = widgetKernel(widget).state.layout.margin;
        this.#recordHeight(index, height + (margin?.top ?? 0) + (margin?.bottom ?? 0));
      });
    });
    const old = this.childNodes.slice();
    this.replaceChildren([before, ...blocks, after]);
    for (const child of old) child.dispose();
    for (const [key, placed] of this.#images) {
      const live = placed.filter((item) => item.image.lifecycle !== "disposed");
      if (live.length) this.#images.set(key, live);
      else this.#images.delete(key);
    }
  }

  #spaceAbove(block: Block): number {
    if (block.kind === "rule") return 20;
    if (block.kind === "paragraph" || block.kind === "heading") return block.spacing?.before ?? 0;
    return 0;
  }

  /** The top level. From the first floating image on, the blocks sit in a
   *  `flow` box: each run of floating images is a column on the right, the
   *  text after it wraps beside it and runs the full width once it ends, and
   *  a table, list, quote or rule beside it is narrowed to the room left. A
   *  document with no floats is laid out exactly as before. */
  #body(blocks: readonly Block[]): Widget[] {
    const first = blocks.findIndex((block) => block.kind === "image" && block.float);
    if (first < 0) return this.#blocks(blocks, "body");
    const before = this.#blocks(blocks.slice(0, first), "body");
    // The flow's first block collapses its space with the block above.
    const last = before.at(-1);
    const above = (last && widgetKernel(last).state.layout.margin?.bottom) ?? 0;
    const flow = new Box()
      .textFlow()
      .minW(0)
      .children(this.#blocks(blocks.slice(first), "body", false, above));
    return [...before, flow];
  }

  /** Widgets for blocks, with block spacing. `context` says where they sit:
   *  a tight list item's text has no space of its own.
   *
   *  Each gap is ONE margin, below the upper block: a block's larger space
   *  above (a rule's) raises the space below the block before it, which is
   *  what collapsing the two margins gives — in a column, and in a `flow`
   *  box whether or not a renderer collapses margins. */
  #blocks(
    blocks: readonly Block[],
    context: "body" | "tight" | "loose" | "quote",
    lastItem = false,
    spaceAbove = 0,
  ): Widget[] {
    const order: Widget[] = [];
    const out: { widget: Widget; below: number }[] = [];
    // The open run of floating images (the top level's flow only).
    let side: Box | null = null;
    let floats = 0;
    blocks.forEach((block, index) => {
      if (context === "body" && block.kind === "image" && block.float) {
        // A run of floats is one column; a later run stacks under it.
        if (!side) {
          side = new Box().flexCol().items("stretch").gap(8).mL(16).mB(12).floatSide("right");
          if (floats++) side.clearFloats("right");
          order.push(side);
        }
        side.child(this.#image(block));
        return;
      }
      const last = index === blocks.length - 1;
      const built = this.#block(block, context);
      if (!built) return;
      side = null;
      let { widget, below } = built;
      // Space above collapses with the space the previous block left.
      const above =
        block.kind === "rule"
          ? 20
          : block.kind === "paragraph" || block.kind === "heading"
            ? (block.spacing?.before ?? 0)
            : 0;
      const previous = out.at(-1);
      if (above && previous) previous.below = Math.max(previous.below, above);
      else if (above) widget.mT(Math.max(0, above - spaceAbove));
      if (
        (block.kind === "paragraph" || block.kind === "heading") &&
        block.spacing?.after !== undefined
      )
        below = block.spacing.after;
      if (context === "tight" && block.kind === "paragraph") below = 0;
      // A list item's last block: its space collapses into the item's (a
      // loose item keeps its paragraph space, except the list's last item,
      // whose space the list itself carries). A quote's padding stops the
      // collapse, so its last block keeps its space.
      if (last && (context === "tight" || (context === "loose" && lastItem))) below = 0;
      out.push({ widget, below });
      order.push(widget);
    });
    for (const { widget, below } of out) if (below) widget.mB(below);
    return order;
  }

  #text<W extends Widget>(widget: W, text: Run): W {
    // A document is read and copied: its text selects (and a double-click
    // finds the word under it).
    widget.minW(0).wordBreak("break-word").selectable();
    const inlines = documentInlines(text);
    if (inlines.every((part) => part.kind === "text")) widget.text(text);
    else {
      // Inline Text spans participate in one line flow; images are replaced
      // inline boxes. Do not turn prose fragments into flex items.
      for (const part of inlines) {
        if (part.kind === "text") widget.child(new Text(part.text).style("inline"));
        else {
          const image = this.#inlineImage(part);
          widget.child(part.href ? new Link(part.href, "").child(image) : image);
        }
      }
    }
    // The measure is body text's; headings run the document's width.
    if (this.#look.measure !== null && widget instanceof Text && widget.getStyle() === "body")
      widget.maxW(this.#look.measure);
    return widget;
  }

  #block(block: Block, context: string): { widget: Widget; below: number } | null {
    const look = this.#look;
    switch (block.kind) {
      case "paragraph": {
        const paragraph = this.#text(new Text(), block.text);
        // A tight list item's text is the item's, at the item's line height.
        if (look.textLineHeight !== null && context !== "tight")
          paragraph.lineHeight(look.textLineHeight);
        return {
          widget: paragraph,
          below: context === "tight" ? 0 : look.blockGap,
        };
      }
      case "heading": {
        const index = block.level - 1;
        const heading = this.#text(new Text().style(HEADING_STYLES[block.level]), block.text)
          .size(requiredAt(look.headingSizes, index, "Markdown heading size"))
          .weight("bold");
        if (look.headingTracking !== null) heading.letterSpacing(look.headingTracking);
        if (look.headingFont) typeface(heading, look.headingFont);
        if (look.headingColor) heading.foreground(look.headingColor);
        if (block.level === 6) heading.opacity(0.8);
        if (block.level === 1 && look.titleRule) heading.borderBottom(foregroundColor(0.2)).padB(6);
        return {
          widget: heading,
          below: requiredAt(look.headingGap, block.level <= 3 ? 0 : 1, "Markdown heading gap"),
        };
      }
      case "list": {
        // A nested list sits 4px under its item's text and adds nothing below.
        const nested = context === "tight" || context === "loose";
        const list = this.#list(block);
        if (nested) list.mT(look.itemGap);
        return { widget: list, below: nested ? 0 : look.blockGap };
      }
      case "code":
        return {
          widget: typeface(new Text(block.code).style("codeBlock"), "code")
            .selectable()
            .pre()
            .size((look.size ?? 16) * 0.88)
            // The block's own body-text line box sets the spacing (the code
            // is smaller than the line it sits on).
            .lineHeight({
              unit: "px",
              value:
                (look.size ?? 16) * (typeof look.lineHeight === "number" ? look.lineHeight : 1.2),
            })
            .background(accentColor(0.08))
            .rounded(4)
            .padY(12)
            .padX(14)
            .scrollX()
            .minW(0),
          below: look.blockGap,
        };
      case "quote": {
        const box = new Box().flexCol().items("stretch").minW(0);
        const children = this.#blocks(block.blocks, "quote");
        if (block.callout) {
          // A panel: its padding holds its content, so the last block adds
          // no space, and a list's outer item margins sit inside it.
          const [top, right, bottom, left] = look.calloutPad;
          if (
            top === undefined ||
            right === undefined ||
            bottom === undefined ||
            left === undefined
          )
            throw new Error("Markdown callout padding must have four sides");
          const listEdge = (index: number) =>
            block.blocks.at(index)?.kind === "list" ? look.itemSpacing : 0;
          box
            .background(accentColor(0.07))
            .borderLeft(accentColor(0.5), 3)
            .padT(top + listEdge(0))
            .padR(right)
            .padB(bottom + listEdge(-1))
            .padL(left);
          children.at(-1)?.mB(0);
          // A list's markers hang in the left padding, as a list's outside
          // markers do, so its text starts at the panel's content edge.
          block.blocks.forEach((child, index) => {
            if (child.kind === "list") children[index]?.mL(-look.listIndent);
          });
          // The measure is the panel's text width; padding sits outside it.
          if (look.measure !== null) box.boxContent().maxW(look.measure);
        } else {
          box.borderLeft(accentColor(0.5), 3).padY(2).padX(16).foreground(foregroundColor(0.8));
          if (look.measure !== null) box.maxW(look.measure);
        }
        for (const widget of children) box.child(widget);
        return { widget: box, below: look.blockGap };
      }
      case "table":
        return { widget: this.#table(block), below: look.blockGap };
      case "rule":
        return {
          // A column, not a plain block: beside a float it stops short of
          // it (in a browser, only a box that is its own formatting context
          // does), rather than running under the picture.
          widget: new Box().flexCol().h(0).borderTop(foregroundColor(0.2)).flexNone(),
          below: 20,
        };
      case "image":
        return { widget: this.#image(block), below: look.blockGap };
      case "embed": {
        this.#embedKeys.add(block.key);
        const widget = this.#embeds.get(block.key) ?? null;
        return widget ? { widget, below: 0 } : null;
      }
    }
  }

  #list(block: Extract<Block, { kind: "list" }>): Widget {
    const look = this.#look;
    const list = new Box().flexCol().items("stretch").minW(0);
    const last = block.items.length - 1;
    block.items.forEach((item: ListItem, index) => {
      // The marker sits in the indent, its right edge a space short of the
      // text, like a list's outside marker. Discs and squares are shapes,
      // centred on the first line.
      const line =
        (look.size ?? 16) * (typeof look.lineHeight === "number" ? look.lineHeight : 1.2);
      // A disc is a little larger than a square at the same size.
      const dot = Math.round((look.size ?? 16) * (block.marker === "square" ? 0.3 : 0.36));
      const marker = new Box()
        .flexNone()
        .w(look.listIndent)
        .flexRow()
        .items("start")
        .justify("end")
        .padR(
          item.checked !== undefined
            ? 4
            : block.ordered
              ? 5
              : Math.min(Math.round((look.size ?? 16) * 0.9), look.listIndent - dot),
        );
      if (item.checked !== undefined) {
        marker.child(new Checkbox(undefined, item.checked).enabled(false));
      } else if (block.ordered) {
        marker.child(new Text(`${String((block.start ?? 1) + index)}.`).flexNone());
      } else {
        const shape = new Box()
          .flexNone()
          .w(dot)
          .h(dot)
          .mT(Math.round((line - dot) / 2))
          .background(foregroundColor());
        if (block.marker !== "square") shape.rounded(dot);
        marker.child(shape);
      }
      const body = new Box().flexCol().items("stretch").grow().minW(0);
      const context = block.loose ? "loose" : "tight";
      for (const widget of this.#blocks(item.blocks, context, index === last)) body.child(widget);
      const row = new Box().flexRow().items("start").minW(0).child(marker).child(body);
      // Space between items; a loose item's paragraph space absorbs it.
      if (index < last && !block.loose) row.mB(look.itemSpacing);
      if (look.itemLineHeight !== null) row.lineHeight(look.itemLineHeight);
      list.child(row);
    });
    return list;
  }

  #table(block: Extract<Block, { kind: "table" }>): Widget {
    const border = foregroundColor(0.2);
    const cell = <W extends Widget>(widget: W, column: number): W => {
      widget
        .selectable()
        .border(border)
        .padY(5)
        .padX(10)
        .textAlign(block.align[column] ?? "left")
        .lineAlign("middle");
      return widget;
    };
    const head = makeTableRow();
    block.header.forEach((text, column) =>
      head.child(
        this.#text(cell(makeTableHeaderCell(), column), text)
          .background(accentColor(0.1))
          .weight("bold"),
      ),
    );
    const body = makeTableBody();
    for (const row of block.rows) {
      const tr = makeTableRow();
      row.forEach((text, column) => tr.child(this.#text(cell(makeTableCell(), column), text)));
      body.child(tr);
    }
    return new Table()
      .size((this.#look.size ?? 16) * 0.95)
      .alignSelf("start")
      .child(makeTableHead().child(head))
      .child(body);
  }

  #inlineImage(part: InlineImage): Image {
    // A replaced inline widget must size against its paragraph/cell, not
    // an auto-width wrapper (percentage-sized SVGs otherwise collapse).
    const image = new Image(undefined, part.alt).maxW("100%");
    const placed = { image, missing: null };
    const list = this.#images.get(part.source) ?? [];
    list.push(placed);
    this.#images.set(part.source, list);
    this.#showImage(part.source, placed);
    return image;
  }

  #image(block: Extract<Block, { kind: "image" }>): Widget {
    const frame = new Box().flexCol().items("center").minW(0);
    if (this.#look.measure !== null) frame.maxW(this.#look.measure);
    // Sized like a document image: the border sits outside the picture.
    const image = new Image(undefined, block.alt)
      .boxContent()
      .maxW("100%")
      .border(foregroundColor(0.25))
      .background(foregroundColor(0.04));
    frame.child(image);
    if (block.caption)
      frame.child(
        new Text(block.caption)
          .selectable()
          .mT(4)
          .size(13)
          .italic()
          .foreground(foregroundColor(0.7))
          .textAlign("center"),
      );
    const missing = new Text().mT(4).size(12).italic().foreground(foregroundColor(0.5)).hidden();
    frame.child(missing);
    const placed = { image, frame, missing };
    const list = this.#images.get(block.source) ?? [];
    list.push(placed);
    this.#images.set(block.source, list);
    this.#showImage(block.source, placed);
    if (block.float) {
      frame.w(block.float.width).flexNone();
      image.w("100%");
      if (block.float.maxHeight !== undefined) image.maxH(block.float.maxHeight).fit("contain");
    }
    return frame;
  }

  #showImage(key: string, placed: { image: Image; missing: Text | null }): void {
    const resource = this.#resources.get(key);
    // No resource entry: the key is itself the address.
    const held = !resource && (widgetDesignMode(this) || this.#web.holds()) && isWebAddress(key);
    const address = resource ? (resource.source ?? null) : key;
    const source = held || (resource && resource.state !== "ready") ? null : address;
    placed.image.source(source).hidden(source === null);
    placed.missing
      ?.text(
        held
          ? placed.image.getAlt() || "Picture from the web"
          : "Figure not available on this disc.",
      )
      .hidden(!held && resource?.state !== "missing");
  }
}
