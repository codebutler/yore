// PdfThumbnails: the pages of a PdfPages, small, built from toolkit widgets.
// It follows its PdfPages' document and page in view directly (any window),
// lays the thumbnails out itself and draws only those near its view; each
// picture is a PdfPageView without a text layer.

import { Color } from "../../../std/color.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import type { PdfDocument } from "../../../platform/pdf.ts";
import { pagesNear, stack, type ColumnLayout } from "../pdf-layout.ts";
import { Widget, accentColor, em, foregroundColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Box } from "./box.ts";
import { Text } from "./text.ts";
import { EmptyNote } from "./empty-note.ts";
import { PdfPageView } from "./pdf-page-view.ts";
import { pdfPagesFeed, type PdfPages } from "./pdf-pages.ts";

/** A thumbnail's picture is this wide, px, its border included (the page is
 *  drawn this wide inside it, so the border trims a pixel each side). */
const THUMB_WIDTH = 116;
/** Each thumbnail's page number line, px. */
const LABEL_HEIGHT = 18;
const LABEL_GAP = 3;
const THUMB_GAP = 10;
const PAD_Y = 12;
/** Thumbnails within this many views of the view are drawn ahead of scrolling. */
const DRAW_AHEAD = 2;

const PAPER = Color.hex("#ffffff");
const PAPER_SHADOW = Color.hex("#000000").withOpacity(0.25);

interface Thumb {
  readonly item: Box;
  readonly picture: PdfPageView;
  readonly label: Text;
}

/**
 * The pages of a `PdfPages`, small, one under another: the page in view is
 * marked, and pressing one scrolls the pages to it.
 *
 * @example
 * ```wren
 * import "gui/content" for PdfPages, PdfThumbnails
 * var pdf = PdfPages.new()
 * var thumbs = PdfThumbnails.new().pages(pdf)
 * ```
 *
 * @example
 * ```ts
 * import { PdfPages, PdfThumbnails } from "../../sdk/gui/toolkit.ts";
 * const pdf = new PdfPages();
 * const thumbs = new PdfThumbnails().pages(pdf);
 * ```
 *
 * @wren-control icon=copy size=140x300 min=60x80 toolbox=hidden
 * @wren-category Content
 */
export class PdfThumbnails extends Widget {
  readonly #source = signal<PdfPages | null>(null);
  /** "No document" while its PdfPages has none open (or it has none). */
  readonly #emptyNote = new EmptyNote(
    () => !this.#source.get()?.hasDocument(),
    (note) => this.relative().child(note),
  );
  #thumbs: Thumb[] = [];
  #document: PdfDocument | null = null;
  #layout: ColumnLayout = { tops: [], heights: [] };
  #drawn = new Set<number>();
  #active = -1;
  /** The page in view, marked once its thumbnail exists. */
  #pageInView = 0;
  #viewHeight = 0;
  #scrollTop = 0;
  #follow: (() => void) | null = null;

  /** A strip of thumbnails showing no pages yet. */
  constructor() {
    super("box");
    this.flexCol()
      .items("center")
      .gap(THUMB_GAP)
      .padX(8)
      .padY(PAD_Y)
      .minH(0)
      .scrollY()
      .thinScrollbar();
    this.onScroll((sample) => {
      this.#scrollTop = sample.top;
      this.#drawNear();
    });
    this.onResize((sample) => {
      if (sample.id !== this.id) return;
      this.#viewHeight = sample.height;
      this.#drawNear();
      // A strip that was hidden (another tab) could not follow the page in
      // view while it was: it catches up as it shows (a resize), and
      // "nearest" leaves it alone when the thumbnail already shows.
      this.#revealActive();
    });
    this.own(() => this.#follow?.());
  }

  /** Shows the pages of a `PdfPages` (null: none). */
  pages(pages: PdfPages | null): this {
    if (this.#source.get() === pages) return this;
    this.#source.set(pages);
    this.#follow?.();
    this.#follow = null;
    if (!pages) {
      this.#rebuild(null);
      return this;
    }
    const feed = pdfPagesFeed(pages);
    const stopDocument = effect(() => this.#rebuild(feed.document.get()));
    const stopPage = effect(() => this.#setActive(feed.page.get()));
    this.#follow = () => {
      stopDocument();
      stopPage();
    };
    return this;
  }

  /** The `PdfPages` whose pages it shows. */
  getPages(): PdfPages | null {
    return this.#source.get();
  }

  /**
   * The note shown while it has no document ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No document"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no document. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no document (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  #rebuild(document: PdfDocument | null): void {
    if (document === this.#document) return;
    this.#document = document;
    const old = this.#thumbs;
    this.#thumbs = [];
    this.#drawn.clear();
    this.#active = -1;
    for (const thumb of old) {
      this.remove(thumb.item);
      thumb.item.dispose();
    }
    if (!document) {
      this.#layout = { tops: [], heights: [] };
      return;
    }
    const heights: number[] = [];
    this.#thumbs = document.pageSizes.map((size, page) => {
      const height = Math.round(THUMB_WIDTH * (size.height / size.width));
      heights.push(height + LABEL_GAP + LABEL_HEIGHT);
      const picture = new PdfPageView()
        .textLayer(false)
        .boxBorder()
        .width(THUMB_WIDTH)
        .height(height)
        .overflow("hidden")
        .background(PAPER)
        .border(foregroundColor(0.3))
        .shadow(PAPER_SHADOW, 0, 1, 3);
      const label = new Text(String(page + 1))
        .style("inline")
        .size(em(0.85))
        .height(LABEL_HEIGHT)
        .lineHeight(`${LABEL_HEIGHT}px`)
        .opacity(0.7);
      const item = new Box()
        .flexCol()
        .items("center")
        .gap(LABEL_GAP)
        .flexNone()
        .cursor("pointer")
        .child(picture)
        .child(label)
        .onClick(() => {
          this.#source.get()?.page(page);
        })
        .onKeyStroke((key) => {
          if (key.kind !== "down" || (key.key !== "Enter" && key.key !== " ")) return;
          this.#source.get()?.page(page);
          return { type: "consume" };
        });
      widgetKernel(item).semantics({ role: "button", focusable: true, tabIndex: 0 });
      return { item, picture, label };
    });
    this.#layout = stack(heights, THUMB_GAP, PAD_Y);
    for (const thumb of this.#thumbs) this.child(thumb.item);
    this.#drawNear();
    this.#setActive(this.#pageInView);
  }

  #drawNear(): void {
    const document = this.#document;
    if (!document || !this.#viewHeight) return;
    const near = pagesNear(
      this.#layout,
      this.#scrollTop,
      this.#viewHeight,
      this.#viewHeight * DRAW_AHEAD,
    );
    if (!near) return;
    for (let page = near[0]; page <= near[1]; page++) {
      if (this.#drawn.has(page)) continue;
      this.#drawn.add(page);
      const size = document.pageSizes[page]!;
      this.#thumbs[page]!.picture.show(document.id, page, THUMB_WIDTH / size.width);
    }
  }

  #setActive(page: number): void {
    this.#pageInView = page;
    const before = this.#thumbs[this.#active];
    if (before && this.#active !== page) {
      before.picture.border(foregroundColor(0.3)).noOutline();
      before.label.opacity(0.7).foreground(null);
    }
    this.#active = page;
    const thumb = this.#thumbs[page];
    if (!thumb) return;
    thumb.picture.border(accentColor()).outline(accentColor(0.7), 2);
    thumb.label.opacity(1).foreground(accentColor());
    this.#revealActive();
  }

  #revealActive(): void {
    const thumb = this.#thumbs[this.#active];
    if (thumb?.item.lifecycle === "mounted") thumb.item.scrollIntoView("nearest");
  }
}
