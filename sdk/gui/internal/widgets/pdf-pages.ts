// PdfPages: a PDF document's pages. Its state (the document, zoom, find and
// navigation requests) is values; the renderer reports the document, the page
// in view, the zoom in effect and what Find found as events. pdf.js and every
// native node stay below sdk/platform (vendors/pdfjs.ts).

import {
  PDF_PAGES_DEFAULT,
  type PdfDocumentInfo,
  type PdfFindResults,
  type PdfFit,
  type PdfLoadError,
  type PdfPagesAction,
  type PdfPagesState,
  type PdfPasswordRequest,
} from "../../../platform/renderer/pdf-viewer-contract.ts";
import { Widget, foregroundColor } from "./widget.ts";
import { EmptyNote } from "./empty-note.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";

export type {
  PdfDocumentInfo,
  PdfFindMatch,
  PdfFindResults,
  PdfFit,
  PdfLoadError,
  PdfOutlineEntry,
  PdfPasswordRequest,
} from "../../../platform/renderer/pdf-viewer-contract.ts";

/**
 * A PDF document's pages, one under another on a grey desk, each drawn as
 * it scrolls into view. Give it a file's bytes with `open`; it reports the
 * document (`onLoad`: its pages and table of contents), the page in view
 * (`onPageChange`), the zoom in effect (`onZoomChange`) and what `find` finds
 * (`onFindResults`). A `PdfThumbnails` beside it shows the same pages small.
 *
 * @example
 * ```wren
 * import "gui/content" for PdfPages
 * var pdf = PdfPages.new().fit("page")
 * pdf.onLoad {|doc| System.print("%(doc.pages) pages") }
 * pdf.onPageChange {|page| System.print("page %(page + 1)") }
 * ```
 *
 * @example
 * ```ts
 * import { PdfPages } from "../../sdk/gui/toolkit.ts";
 * import { readBlob } from "../../sdk/system/files.ts";
 * const pdf = new PdfPages().onLoad((doc) => console.log(`${doc.pages} pages`));
 * pdf.open(new Uint8Array(await (await readBlob("/Home/Documents/welcome.pdf")).arrayBuffer()));
 * ```
 *
 * @wren-control icon=file-text size=300x300 min=120x120 event=Load
 * @wren-category Content
 */
export class PdfPages extends Widget {
  #state: PdfPagesState = PDF_PAGES_DEFAULT;
  #revision = 0;
  #page = 0;
  #pageCount = 0;
  /** The scale a fit last came to (the renderer works it out). */
  #zoomScale = 1;

  /** Whether a document is open. */
  readonly #open = signal(false);
  /** "No document" while none is open. */
  readonly #emptyNote = new EmptyNote(
    () => !this.#open.get(),
    (note) => this.child(note),
  );

  /** Pages with no document, fitted to their width. */
  constructor() {
    super("pdf-pages");
    this.minW(0).minH(0).relative().scrollY().paintBackground(foregroundColor(0.1));
    this.#commit({});
    this.onPdfPageEvent((event) => {
      this.#page = event.page;
    });
    this.onPdfLoadEvent((event) => {
      this.#pageCount = event.document.pages;
    });
    this.onPdfZoomEvent((event) => {
      this.#zoomScale = event.zoom.scale;
    });
  }

  #commit(changes: Partial<PdfPagesState>): this {
    this.#state = { ...this.#state, ...changes };
    return this.content({ pdfPages: this.#state });
  }

  #command(action: PdfPagesAction): this {
    if (this.lifecycle !== "mounted") return this;
    const response = this.invokeRenderer({ type: "pdf-pages", id: this.id, action });
    if (response.type !== "none") throw new Error("renderer returned a PDF pages value");
    return this;
  }

  /** Opens a document: a `.pdf` file's bytes. */
  open(bytes: Uint8Array): this {
    this.#page = 0;
    this.#pageCount = 0;
    this.#open.set(true);
    return this.#commit({ document: { bytes, revision: ++this.#revision } });
  }

  /** Closes the document. */
  close(): this {
    this.#page = 0;
    this.#pageCount = 0;
    this.#open.set(false);
    return this.#commit({ document: null });
  }

  /** Whether a document is open (from `open` until `close`). */
  hasDocument(): boolean {
    return this.#open.get();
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

  /** Answers `onPasswordRequest` with the document's password. */
  password(value: string): this {
    return this.#command({ type: "password", value });
  }

  /** Answers `onPasswordRequest` with no password: the document does not
   *  open, and `onLoadError` says why (`reason` "password"). */
  cancelPassword(): this {
    return this.#command({ type: "cancel-password" });
  }

  /**
   * Fits the pages to the view: `"width"` (a page's width) or `"page"` (all
   * of a page). The scale follows the view's size.
   *
   * @wren-design
   */
  fit(mode: PdfFit): this {
    return this.#commit({ fit: mode });
  }

  /** How the zoom fits the pages to the view, or null for a fixed scale. */
  getFit(): PdfFit | null {
    return this.#state.fit;
  }

  /** Shows the pages at a zoom (1 is 100%; 0.1 to 10). */
  zoom(value: number): this {
    return this.#commit({ fit: null, scale: value });
  }

  /** The zoom the pages show at (a fit's, for a fit; 1 is 100%). */
  getZoom(): number {
    return this.#state.fit ? this.#zoomScale : this.#state.scale;
  }

  /** Scrolls smoothly to a page (0 is the first). */
  page(index: number): this {
    return this.#navigate(index, true);
  }

  /** The page in view (0 is the first). */
  getPage(): number {
    return this.#page;
  }

  /** Shows a page at once (0 is the first), without scrolling to it. */
  jumpToPage(index: number): this {
    return this.#navigate(index, false);
  }

  #navigate(page: number, smooth: boolean): this {
    return this.#commit({ navigation: { page, smooth, revision: ++this.#revision } });
  }

  /** How many pages the open document has (0 before it opens). */
  pageCount(): number {
    return this.#pageCount;
  }

  /** Finds text in every page and marks it (case ignored; "" finds nothing).
   *  `onFindResults` lists what it found, and the first is shown. */
  find(query: string): this {
    return this.#commit({ find: query });
  }

  /** Shows a match `onFindResults` listed (its index) and marks it current. */
  showMatch(index: number): this {
    return this.#commit({ match: { index, revision: ++this.#revision } });
  }

  /**
   * The document opened: how many pages it has and its table of contents.
   *
   * @wren-design
   */
  onLoad(handler: (document: PdfDocumentInfo) => void): this {
    return this.onPdfLoadEvent((event) => handler(event.document));
  }

  /** The document did not open. */
  onLoadError(handler: (error: PdfLoadError) => void): this {
    return this.onPdfLoadErrorEvent((event) => handler(event.error));
  }

  /** The document wants a password: answer with `password` or
   *  `cancelPassword`. */
  onPasswordRequest(handler: (request: PdfPasswordRequest) => void): this {
    return this.onPdfPasswordEvent((event) => handler(event.request));
  }

  /**
   * Another page came into view (0 is the first).
   *
   * @wren-design
   */
  onPageChange(handler: (page: number) => void): this {
    return this.onPdfPageEvent((event) => handler(event.page));
  }

  /** The zoom changed (1 is 100%): a new fit or zoom, or a fit's zoom
   *  after the view changed size. `fit` is null for a fixed zoom. */
  onZoomChange(handler: (zoom: number, fit: PdfFit | null) => void): this {
    return this.onPdfZoomEvent((event) => handler(event.zoom.scale, event.zoom.fit));
  }

  /** `find` finished looking. */
  onFindResults(handler: (results: PdfFindResults) => void): this {
    return this.onPdfFindEvent((event) => handler(event.results));
  }
}
