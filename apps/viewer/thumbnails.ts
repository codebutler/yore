// Viewer's page strip. PdfPages supplies page sizes, navigation, and a
// renderable preview; this app owns the list and draws only pages near view.
import {
  Box,
  Color,
  Text,
  Widget,
  accentColor,
  effect,
  em,
  foregroundColor,
  type PdfPageSize,
  type PdfPages,
} from "../../sdk/gui/toolkit.ts";
import { itemAt } from "../../sdk/std/array.ts";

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
  readonly picture: Box;
  readonly label: Text;
}

/** The page navigation strip beside Viewer's PDF. */
export class PdfThumbnails extends Widget {
  readonly #pages: PdfPages;
  #thumbs: Thumb[] = [];
  #sizes: readonly PdfPageSize[] | null = null;
  #tops: number[] = [];
  #drawn = new Set<number>();
  #active = -1;
  /** The page in view, marked once its thumbnail exists. */
  #pageInView = 0;
  #viewHeight = 0;
  #scrollTop = 0;
  /** A strip of thumbnails showing no pages yet. */
  constructor(pages: PdfPages) {
    super("box");
    this.#pages = pages;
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
    // Enter or Space on a focused thumbnail turns to its page. The strip
    // names those two as its keys, so every other plain key (Zoom's `+`)
    // still reaches the window's commands.
    this.onKeyEvent((event) => {
      if (event.kind !== "down" || (event.key !== "Enter" && event.key !== " ")) return;
      const page = this.#thumbs.findIndex((thumb) => thumb.item.id === event.id);
      if (page < 0) return;
      this.#pages.page(page);
      return { type: "consume" };
    }).localKeys(["Enter", " "]);
    this.own(
      effect(() => {
        this.#rebuild(pages.pageSizes());
      }),
    );
    this.own(
      effect(() => {
        this.#setActive(pages.getPage());
      }),
    );
  }

  #rebuild(sizes: readonly PdfPageSize[] | null): void {
    this.#sizes = sizes;
    this.#tops = [];
    const old = this.#thumbs;
    this.#thumbs = [];
    this.#drawn.clear();
    this.#active = -1;
    for (const thumb of old) {
      this.remove(thumb.item);
      thumb.item.dispose();
    }
    if (!sizes) {
      return;
    }
    let top = PAD_Y;
    this.#thumbs = sizes.map((size, page) => {
      const height = Math.round(THUMB_WIDTH * (size.height / size.width));
      this.#tops.push(top);
      top += height + LABEL_GAP + LABEL_HEIGHT + THUMB_GAP;
      const picture = new Box()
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
        .lineHeight(`${String(LABEL_HEIGHT)}px`)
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
          this.#pages.page(page);
        })
        .role("button")
        .tabIndex(0);
      return { item, picture, label };
    });
    for (const thumb of this.#thumbs) this.child(thumb.item);
    this.#drawNear();
    this.#setActive(this.#pageInView);
  }

  #drawNear(): void {
    const sizes = this.#sizes;
    if (!sizes || !this.#viewHeight) return;
    const from = this.#scrollTop - this.#viewHeight * DRAW_AHEAD;
    const to = this.#scrollTop + this.#viewHeight * (DRAW_AHEAD + 1);
    for (let page = 0; page < sizes.length; page++) {
      const top = this.#tops[page];
      const size = sizes[page];
      const thumb = this.#thumbs[page];
      if (top === undefined || size === undefined || thumb === undefined)
        throw new Error(`Thumbnail layout is incomplete at page ${String(page)}`);
      if (top > to) break;
      const fullHeight =
        Math.round(THUMB_WIDTH * (size.height / size.width)) + LABEL_GAP + LABEL_HEIGHT;
      if (top + fullHeight < from) continue;
      if (this.#drawn.has(page)) continue;
      this.#drawn.add(page);
      thumb.picture.child(this.#pages.pagePreview(page, THUMB_WIDTH));
    }
  }

  #setActive(page: number): void {
    this.#pageInView = page;
    const before = itemAt(this.#thumbs, this.#active);
    if (before && this.#active !== page) {
      before.picture.border(foregroundColor(0.3)).noOutline();
      before.label.opacity(0.7).foreground(null);
    }
    this.#active = page;
    const thumb = itemAt(this.#thumbs, page);
    if (!thumb) return;
    thumb.picture.border(accentColor()).outline(accentColor(0.7), 2);
    thumb.label.opacity(1).foreground(accentColor());
    this.#revealActive();
  }

  #revealActive(): void {
    const thumb = itemAt(this.#thumbs, this.#active);
    if (thumb?.item.lifecycle === "mounted") thumb.item.scrollIntoView("nearest");
  }
}
