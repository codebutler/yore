// PdfThumbnails: the pages of a PdfPages, small. It names the PdfPages it
// shows; the renderer draws that document's pages into it.

import { Widget } from "./widget.ts";
import type { PdfPages } from "./pdf-pages.ts";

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
 * @wren-control icon=copy size=140x300 min=60x80
 * @wren-category Content
 */
export class PdfThumbnails extends Widget {
  #pages: PdfPages | null = null;

  /** A strip of thumbnails showing no pages yet. */
  constructor() {
    super("pdf-thumbnails");
    this.flexCol().items("center").gap(10).padX(8).padY(12).minH(0).scrollY().thinScrollbar();
    this.content({ pdfThumbnails: { pages: null } });
  }

  /** Shows the pages of a `PdfPages` (null: none). */
  pages(pages: PdfPages | null): this {
    this.#pages = pages;
    return this.content({ pdfThumbnails: { pages: pages?.id ?? null } });
  }

  /** The `PdfPages` whose pages it shows. */
  getPages(): PdfPages | null {
    return this.#pages;
  }
}
