// PdfPages: a PDF document's pages, built from toolkit widgets. The host's
// PDF engine (sdk/platform/pdf.ts, offered by the `sessions` host service of
// the environment the view is mounted in) opens the document and answers its page
// sizes, table of contents and text; this widget lays the pages out, works out
// fits and the page in view, draws only the pages near the view, runs Find
// over the page text and marks what it found. Each page is a PdfPageView, the
// one renderer capability here: it rasterizes one page at a scale. Apps can
// read page dimensions and request a preview without handling PDF internals.

import { findMatches, snippet } from "../../../std/occurrences.ts";
import { Color } from "../../../std/color.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import {
  PdfOpenError,
  type PdfDocument,
  type PdfEngine,
  type PdfOutlineEntry,
} from "../../../platform/pdf.ts";
import type { UiHostServices } from "../host-services.ts";
import type { PdfTextRange } from "../../../platform/renderer/pdf-page-contract.ts";
import {
  clampScale,
  fitScale,
  layoutPages,
  pageAtCenter,
  pagesNear,
  scaledSize,
  PAGES_GAP,
  PAGES_PADDING,
  type ColumnLayout,
  type PdfFit,
} from "../pdf-layout.ts";
import { Widget, foregroundColor, percent } from "./widget.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { PdfPageView } from "./pdf-page-view.ts";
import { itemAt, requiredItem } from "../../../std/array.ts";
import { Listeners } from "../listeners.ts";

export type { PdfOutlineEntry } from "../../../platform/pdf.ts";
export type { PdfFit } from "../pdf-layout.ts";

/** The message on a provider failure, when it supplies one. */
function pdfFailureMessage(error: unknown): string {
  if (
    error === null ||
    (typeof error !== "object" && typeof error !== "function") ||
    !("message" in error)
  )
    return "";
  return typeof error.message === "string" ? error.message : "";
}

/** A PDF page's dimensions at 100% zoom, in PDF points. */
export interface PdfPageSize {
  /** The page's width at 100% zoom, in PDF points. */
  readonly width: number;
  /** The page's height at 100% zoom, in PDF points. */
  readonly height: number;
}

/** A document that opened. */
export interface PdfDocumentInfo {
  /** How many pages it has. */
  readonly pages: number;
  /** Its table of contents (empty when it has none). */
  readonly outline: readonly PdfOutlineEntry[];
}

/** One place Find found the query. */
export interface PdfFindMatch {
  /** The page (0-based). */
  readonly page: number;
  /** The text just before it ("…" first when it goes on). */
  readonly before: string;
  /** The text found, as the page spells it. */
  readonly match: string;
  /** The text just after it ("…" last when it goes on). */
  readonly after: string;
}

/** What Find found, in page order. */
export interface PdfFindResults {
  /** What was looked for. */
  readonly query: string;
  /** Every place it was found. */
  readonly matches: readonly PdfFindMatch[];
  /** The match shown as current (-1 when there are none). */
  readonly current: number;
}

/** The document asked for its password. */
export interface PdfPasswordRequest {
  /** The last password given was wrong. */
  readonly retry: boolean;
}

/** Why a document did not open: it wanted a password nobody gave, or it
 *  could not be read (`message` says what the engine found wrong). */
export interface PdfLoadError {
  /** "password": no password was given; "invalid": the file is not a PDF it can read. */
  readonly reason: "password" | "invalid";
  /** What went wrong, when it was "invalid" ("" otherwise). */
  readonly message: string;
}

/** A page's size when the document says nothing (US Letter). */
const LETTER: PdfPageSize = { width: 612, height: 792 };
/** Pages within this many views of the view are drawn ahead of scrolling. */
const DRAW_AHEAD = 1.5;
/** A fit follows the view's size this long after it settles, ms. */
const RESIZE_SETTLE_MS = 120;

const NO_RANGES: readonly PdfTextRange[] = [];

/** The paper look, the same in dark mode: white, with a black drop shadow. */
const PAPER = Color.hex("#ffffff");
const PAPER_SHADOW = Color.hex("#000000").withOpacity(0.35);

interface Match {
  readonly page: number;
  readonly range: PdfTextRange;
  readonly found: PdfFindMatch;
}

/** Where the view was in a document. */
interface Place {
  readonly page: number;
  /** How far below the page's top the view's is, at a zoom of 1. */
  readonly below: number;
  /** The match that was current. */
  readonly match: number;
}

/**
 * A PDF document's pages, one under another on a grey desk, each drawn as
 * it scrolls into view. Give it a file's bytes with `open`; it reports the
 * document (`onLoad`: its pages and table of contents), the page in view
 * (`onPageChange`), the zoom in effect (`onZoomChange`) and what `find` finds
 * (`onFindResults`). `pageSizes` and `pagePreview` let an app build its own
 * page navigation without access to the PDF engine's document handle.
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
 * import { folder, readBlob } from "../../sdk/system/files.ts";
 * const pdf = new PdfPages().onLoad((doc) => console.log(`${doc.pages} pages`));
 * pdf.open(new Uint8Array(await (await readBlob(`${folder("documents")}/welcome.pdf`)).arrayBuffer()));
 * ```
 *
 * @wren-control icon=file-text size=300x300 min=120x120 event=Load
 * @wren-category Content
 */
export class PdfPages extends Widget {
  /** The open document, once it has opened. */
  readonly #document = signal<PdfDocument | null>(null);
  /** The page in view. */
  readonly #page = signal(0);
  /** Whether a document is open (from `open` until `close`). */
  readonly #open = signal(false);
  /** "No document" while none is open. */
  readonly #emptyNote = new EmptyNote(
    () => !this.#open.get(),
    (note) => this.child(note),
  );
  /** The column the pages sit in. */
  readonly #column = new Box()
    .flexCol()
    .items("center")
    .gap(PAGES_GAP)
    .p(PAGES_PADDING)
    .minH(percent(100))
    .boxBorder();

  #views: PdfPageView[] = [];
  #layout: ColumnLayout = { tops: [], heights: [] };
  /** Pages drawn at the current scale (a page stays drawn once it has been). */
  #drawn = new Set<number>();
  #fit: PdfFit | null = "width";
  /** The scale asked for when there is no fit. */
  #scale = 1;
  /** The scale in effect (a fit's follows the view). */
  #zoomScale = 1;
  #view = { width: 0, height: 0 };
  #scrollTop = 0;
  #resizeTimer: ReturnType<typeof setTimeout> | undefined;
  #loadSeq = 0;
  /** Bytes opened before the view had a host: opened when it joins one. */
  #pendingOpen: Uint8Array | null = null;
  #hooked = false;
  #searchSeq = 0;
  /** The answer a password request waits for. */
  #password: { readonly seq: number; answer(password: string | null): void } | null = null;
  /** The password the open document took, if it has one. */
  #given: string | null = null;
  /** A navigation that arrived before its document was ready. */
  #pendingNavigation: { readonly page: number; readonly smooth: boolean } | null = null;
  #query = "";
  #matches: Match[] = [];
  readonly #rangesByPage = new Map<number, PdfTextRange[]>();
  #current = -1;
  /** The page whose current highlight is to be centred once it is placed. */
  #revealPage: number | null = null;

  readonly #loadHandlers = new Listeners<(document: PdfDocumentInfo) => void>();
  readonly #loadErrorHandlers = new Listeners<(error: PdfLoadError) => void>();
  readonly #passwordHandlers = new Listeners<(request: PdfPasswordRequest) => void>();
  readonly #pageHandlers = new Listeners<(page: number) => void>();
  readonly #zoomHandlers = new Listeners<(zoom: number, fit: PdfFit | null) => void>();
  readonly #findHandlers = new Listeners<(results: PdfFindResults) => void>();

  /** Pages with no document, fitted to their width. */
  constructor() {
    super("box");
    this.minW(0).minH(0).relative().scrollY().paintBackground(foregroundColor(0.1));
    this.child(this.#column);
    this.onScroll((sample) => {
      this.#scrollTop = sample.top;
      this.#followScroll();
    });
    this.onResize((sample) => {
      if (sample.id !== this.id) return;
      const first = this.#view.height === 0;
      this.#view = { width: sample.width, height: sample.height };
      if (first) {
        this.#applyScale();
        return;
      }
      clearTimeout(this.#resizeTimer);
      this.#resizeTimer = setTimeout(() => {
        if (this.#fit) this.#applyScale();
        else this.#drawNear();
      }, RESIZE_SETTLE_MS);
    });
    // Its children (the pages) are disposed with it; the document is not.
    this.own(() => {
      clearTimeout(this.#resizeTimer);
      this.#loadSeq++;
      this.#searchSeq++;
      this.#abandonPassword();
      const document = this.#document.get();
      this.#document.set(null);
      this.#open.set(false);
      document?.close();
    });
  }

  /** Opens a document: a `.pdf` file's bytes. A view not on a host yet (an
   *  app opens a file while it builds its window) opens it when it joins one. */
  open(bytes: Uint8Array): this {
    // The engine (a worker, the rasterizer) is the host's: a view mounted on
    // none (a design-time preview's recording mount) never reaches one.
    const services = this.hostServices;
    if (!services && this.lifecycle === "mounted") {
      this.#loadFailed("A PDF needs a desktop to open in.");
      return this;
    }
    const seq = ++this.#loadSeq;
    this.#given = null;
    this.#teardown();
    this.#open.set(true);
    if (services) this.#openWith(services, bytes, seq);
    else {
      this.#pendingOpen = bytes;
      if (!this.#hooked) {
        this.#hooked = true;
        this.whenHostServices(
          (joined) => {
            this.#hooked = false;
            const pending = this.#pendingOpen;
            this.#pendingOpen = null;
            if (pending) this.#openWith(joined, pending, this.#loadSeq);
          },
          // Mounted on a root with no host (a recording mount): the same
          // report as an open there.
          () => {
            if (!this.#pendingOpen) return;
            this.#pendingOpen = null;
            this.#loadFailed("A PDF needs a desktop to open in.");
          },
        );
      }
    }
    return this;
  }

  /** Shows another version of the open document, as when its file has changed:
   *  the place in it, the zoom and what `find` looks for stay, and `onLoad`
   *  reports it. Answers false, and goes on showing the version there was, when
   *  the bytes are no PDF it can read (a file that is still being written).
   *  With no document open it does what `open` does. */
  async reopen(bytes: Uint8Array): Promise<boolean> {
    const engine = this.hostServices?.sessions?.pdf() ?? null;
    if (!engine || !this.#ready()) {
      // (The user is typing its password.)
      if (this.#password) return false;
      this.open(bytes);
      return true;
    }
    const seq = ++this.#loadSeq;
    const given = this.#given;
    let document: PdfDocument | null = null;
    let outline: readonly PdfOutlineEntry[];
    try {
      document = await engine.open(bytes, {
        password: (retry) => Promise.resolve(retry ? null : given),
      });
      outline = await document.outline();
    } catch (error) {
      console.warn("[pdf] the other version is not shown:", error);
      document?.close();
      return false;
    }
    if (seq !== this.#loadSeq) {
      document.close();
      return false;
    }
    const page = this.#page.get();
    const place: Place = {
      page,
      below: (this.#scrollTop - (itemAt(this.#layout.tops, page) ?? 0)) / this.#zoomScale,
      match: this.#current,
    };
    this.#teardown();
    this.#document.set(document);
    this.#showPages(document, outline, place);
    return true;
  }

  #loadFailed(message: string): void {
    const failure: PdfLoadError = { reason: "invalid", message };
    for (const handler of this.#loadErrorHandlers.values()) handler(failure);
  }

  #openWith(services: UiHostServices, bytes: Uint8Array, seq: number): void {
    // The Skia realization rasterizes through the host-bound pdfEngine(): the
    // environment's engine must be that same one (skia-pdf-pages.ts).
    const engine: PdfEngine | null = services.sessions?.pdf() ?? null;
    if (!engine) {
      this.#loadFailed("This desktop has no PDF engine.");
      return;
    }
    engine
      .open(bytes, {
        password: (retry) =>
          new Promise<string | null>((resolve) => {
            if (seq !== this.#loadSeq) {
              resolve(null);
              return;
            }
            this.#password = { seq, answer: resolve };
            for (const handler of this.#passwordHandlers.values()) handler({ retry });
          }),
      })
      .then(
        (document) => {
          if (seq !== this.#loadSeq) document.close();
          else void this.#build(document, seq);
        },
        (error: unknown) => {
          if (seq !== this.#loadSeq) return;
          const refused = error instanceof PdfOpenError && error.reason === "password";
          if (!refused) console.warn("[pdf] open failed", error);
          const failure: PdfLoadError =
            error instanceof PdfOpenError
              ? { reason: error.reason, message: error.message }
              : { reason: "invalid", message: pdfFailureMessage(error) };
          for (const handler of this.#loadErrorHandlers.values()) handler(failure);
        },
      );
  }

  /** Closes the document. */
  close(): this {
    this.#loadSeq++;
    this.#pendingOpen = null;
    this.#teardown();
    this.#open.set(false);
    return this;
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
    this.#answerPassword(value);
    return this;
  }

  /** Answers `onPasswordRequest` with no password: the document does not
   *  open, and `onLoadError` says why (`reason` "password"). */
  cancelPassword(): this {
    this.#answerPassword(null);
    return this;
  }

  /** A load still waiting for its password is given up: answering null
   *  lets the engine release it (its failure is stale, so not reported). */
  #abandonPassword(): void {
    const asked = this.#password;
    this.#password = null;
    asked?.answer(null);
  }

  #answerPassword(value: string | null): void {
    const asked = this.#password;
    if (!asked || asked.seq !== this.#loadSeq) return;
    this.#password = null;
    this.#given = value;
    asked.answer(value);
  }

  /**
   * Fits the pages to the view: `"width"` (a page's width) or `"page"` (all
   * of a page). The scale follows the view's size.
   *
   * @wren-design
   */
  fit(mode: PdfFit): this {
    if (this.#fit === mode) return this;
    this.#fit = mode;
    this.#applyScale();
    return this;
  }

  /** How the zoom fits the pages to the view, or null for a fixed scale. */
  getFit(): PdfFit | null {
    return this.#fit;
  }

  /** Shows the pages at a zoom (1 is 100%; 0.1 to 10). */
  zoom(value: number): this {
    if (this.#fit === null && this.#scale === value) return this;
    this.#fit = null;
    this.#scale = value;
    this.#applyScale();
    return this;
  }

  /** The zoom the pages show at (a fit's, for a fit; 1 is 100%). */
  getZoom(): number {
    return this.#fit ? this.#zoomScale : this.#scale;
  }

  /** Scrolls smoothly to a page (0 is the first). */
  page(index: number): this {
    return this.#navigate(index, true);
  }

  /** The page in view (0 is the first). */
  getPage(): number {
    return this.#page.get();
  }

  /** Shows a page at once (0 is the first), without scrolling to it. */
  jumpToPage(index: number): this {
    return this.#navigate(index, false);
  }

  /** How many pages the open document has (0 before it opens). */
  pageCount(): number {
    return this.#document.get()?.pageSizes.length ?? 0;
  }

  /** Page dimensions of the loaded document, or null while none is ready.
   * A reactive caller follows document changes by reading this in an effect. */
  pageSizes(): readonly PdfPageSize[] | null {
    const document = this.#document.get();
    return document?.pageSizes.map(({ width, height }) => ({ width, height })) ?? null;
  }

  /** A page picture at `width` pixels, without selectable text. It goes blank
   * when this document closes. The caller owns the returned widget. */
  pagePreview(page: number, width: number): Widget {
    const document = this.#document.get();
    const size = document?.pageSizes[page];
    if (!document || !Number.isInteger(page) || !size || !Number.isFinite(width) || width <= 0)
      throw new RangeError("PDF page preview needs a loaded page and positive width");
    const preview = new PdfPageView()
      .textLayer(false)
      .width(width)
      .height(Math.round(width * (size.height / size.width)));
    const openedAt = this.#loadSeq;
    preview.own(
      effect(() =>
        preview.show(
          this.#document.get() === document && this.#loadSeq === openedAt ? document.id : null,
          page,
          width / size.width,
        ),
      ),
    );
    return preview;
  }

  /** Finds text in every page and marks it (case ignored; "" finds nothing).
   *  `onFindResults` lists what it found, and the first is shown. */
  find(query: string): this {
    void this.#runSearch(query);
    return this;
  }

  /** Shows a match `onFindResults` listed (its index) and marks it current. */
  showMatch(index: number): this {
    this.#showMatch(index);
    return this;
  }

  /**
   * The document opened: how many pages it has and its table of contents.
   *
   * @wren-design
   */
  onLoad(handler: (document: PdfDocumentInfo) => void): this {
    this.#loadHandlers.add(handler);
    return this;
  }

  /** The document did not open. */
  onLoadError(handler: (error: PdfLoadError) => void): this {
    this.#loadErrorHandlers.add(handler);
    return this;
  }

  /** The document wants a password: answer with `password` or
   *  `cancelPassword`. */
  onPasswordRequest(handler: (request: PdfPasswordRequest) => void): this {
    this.#passwordHandlers.add(handler);
    return this;
  }

  /**
   * Another page came into view (0 is the first).
   *
   * @wren-design
   */
  onPageChange(handler: (page: number) => void): this {
    this.#pageHandlers.add(handler);
    return this;
  }

  /** The zoom changed (1 is 100%): a new fit or zoom, or a fit's zoom
   *  after the view changed size. `fit` is null for a fixed zoom. */
  onZoomChange(handler: (zoom: number, fit: PdfFit | null) => void): this {
    this.#zoomHandlers.add(handler);
    return this;
  }

  /** `find` finished looking. */
  onFindResults(handler: (results: PdfFindResults) => void): this {
    this.#findHandlers.add(handler);
    return this;
  }

  // ── document ──

  async #build(document: PdfDocument, seq: number): Promise<void> {
    this.#document.set(document);
    const outline = await document.outline();
    if (seq === this.#loadSeq) this.#showPages(document, outline, null);
  }

  /** Lays the pages out, from the first one on or at `place`. */
  #showPages(
    document: PdfDocument,
    outline: readonly PdfOutlineEntry[],
    place: Place | null,
  ): void {
    const sizes = document.pageSizes;
    this.#views = sizes.map((_, page) => {
      const view = new PdfPageView().background(PAPER).shadow(PAPER_SHADOW, 0, 2, 8);
      view.onHighlight((placement) => {
        if (this.#revealPage !== page || !this.#view.height) return;
        this.#revealPage = null;
        const top = requiredItem(this.#layout.tops, page) + placement.top + placement.height / 2;
        this.#scrollTo(Math.max(0, top - this.#view.height / 2), false);
      });
      return view;
    });
    this.#column.replaceChildren(this.#views);
    const page = place ? Math.max(0, Math.min(sizes.length - 1, place.page)) : 0;
    this.#page.set(page);
    this.#applyScale(); // sizes the pages, draws those in view
    let top = 0;
    if (place) {
      top = itemAt(this.#layout.tops, page) ?? 0;
      if (page === place.page) top = Math.max(0, top + place.below * this.#zoomScale);
    }
    this.#scrollTo(top, false);
    this.#scrollTop = top;
    if (place) this.#drawNear();
    // The document first, so the page in view arrives with its page count.
    for (const handler of this.#loadHandlers.values()) handler({ pages: sizes.length, outline });
    this.#setPage(page, true);
    if (this.#query) void this.#runSearch(this.#query, place?.match);
    const pending = this.#pendingNavigation;
    this.#pendingNavigation = null;
    if (pending) this.#goToPage(pending.page, pending.smooth);
  }

  #teardown(): void {
    this.#abandonPassword();
    this.#pendingNavigation = null;
    this.#revealPage = null;
    this.#matches = [];
    this.#rangesByPage.clear();
    this.#current = -1;
    const views = this.#views;
    this.#views = [];
    this.#layout = { tops: [], heights: [] };
    this.#drawn.clear();
    this.#column.clearChildren();
    for (const view of views) view.dispose();
    this.#document.get()?.close();
    this.#document.set(null);
    this.#page.set(0);
  }

  /** The document once its pages are laid out. */
  #ready(): PdfDocument | null {
    const document = this.#document.get();
    return document && this.#views.length === document.pageSizes.length ? document : null;
  }

  // The pages follow the view's size: Fill never waits for them.
  protected override fillsWithoutContentFloor(): boolean {
    return true;
  }

  // ── zoom and drawing ──

  #applyScale(): void {
    const document = this.#ready();
    if (document && this.#fit && this.#view.height) {
      const sizes = document.pageSizes;
      const size = itemAt(sizes, this.#page.get()) ?? itemAt(sizes, 0) ?? LETTER;
      this.#zoomScale = fitScale(this.#fit, size, this.#view.width, this.#view.height);
    } else if (!this.#fit) this.#zoomScale = clampScale(this.#scale);
    if (document) {
      const sizes = document.pageSizes;
      this.#layout = layoutPages(sizes, this.#zoomScale);
      this.#drawn.clear();
      this.#views.forEach((view, page) => {
        const box = scaledSize(requiredItem(sizes, page), this.#zoomScale);
        view.width(box.width).height(box.height).show(null, page, this.#zoomScale);
      });
      this.#drawNear();
    }
    for (const handler of this.#zoomHandlers.values()) handler(this.#zoomScale, this.#fit);
  }

  /** Draws the pages near the view (a fit waits for the view's size). */
  #drawNear(): void {
    const document = this.#ready();
    if (!document || !this.#view.height) return;
    const near = pagesNear(
      this.#layout,
      this.#scrollTop,
      this.#view.height,
      this.#view.height * DRAW_AHEAD,
    );
    if (!near) return;
    for (let page = near[0]; page <= near[1]; page++) {
      if (this.#drawn.has(page)) continue;
      this.#drawn.add(page);
      requiredItem(this.#views, page).show(document.id, page, this.#zoomScale);
    }
  }

  #followScroll(): void {
    if (!this.#ready()) return;
    this.#drawNear();
    const page = pageAtCenter(this.#layout, this.#scrollTop, this.#view.height);
    if (page !== this.#page.get()) this.#setPage(page, false);
  }

  // ── the page in view ──

  #navigate(page: number, smooth: boolean): this {
    if (this.#ready()) this.#goToPage(page, smooth);
    else this.#pendingNavigation = { page, smooth };
    return this;
  }

  #goToPage(index: number, smooth: boolean): void {
    const count = this.#views.length;
    if (!count) return;
    const page = Math.max(0, Math.min(count - 1, index));
    const top = requiredItem(this.#layout.tops, page);
    this.#scrollTo(top, smooth);
    this.#setPage(page, false);
  }

  #scrollTo(top: number, smooth: boolean): void {
    if (this.lifecycle !== "mounted") return;
    if (smooth) this.scrollSmoothlyTo(0, top);
    else this.scrollTo(0, top);
  }

  #setPage(index: number, always: boolean): void {
    const page = Math.max(0, Math.min(this.#views.length - 1, index));
    const changed = page !== this.#page.get();
    this.#page.set(page);
    if (changed || always) for (const handler of this.#pageHandlers.values()) handler(page);
  }

  // ── find ──

  /** `kept`: the match that was current in another version of the document. The
   *  view stays where it is then. */
  async #runSearch(raw: string, kept?: number): Promise<void> {
    const query = raw.trim();
    const seq = ++this.#searchSeq;
    this.#query = query;
    this.#setMatches([], -1);
    const document = this.#ready();
    if (!query || !document) {
      if (document || !query) this.#reportFind();
      return;
    }
    const matches: Match[] = [];
    for (let page = 0; page < document.pageSizes.length; page++) {
      let text: string;
      try {
        text = await document.pageText(page);
      } catch {
        return; // the document closed under the search
      }
      if (seq !== this.#searchSeq) return;
      for (const at of findMatches(text, query))
        matches.push({
          page,
          range: { start: at, end: at + query.length },
          found: { page, ...snippet(text, at, query.length) },
        });
    }
    if (seq !== this.#searchSeq) return;
    this.#setMatches(matches, Math.min(Math.max(0, kept ?? 0), matches.length - 1));
    this.#reportFind();
    if (this.#current >= 0 && kept === undefined) this.#showMatch(0);
  }

  #reportFind(): void {
    const results: PdfFindResults = {
      query: this.#query,
      matches: this.#matches.map((m) => m.found),
      current: this.#current,
    };
    for (const handler of this.#findHandlers.values()) handler(results);
  }

  /** Hands each page its matches. */
  #setMatches(matches: Match[], current: number): void {
    this.#matches = matches;
    this.#current = current;
    this.#rangesByPage.clear();
    for (const m of matches) {
      let ranges = this.#rangesByPage.get(m.page);
      if (!ranges) this.#rangesByPage.set(m.page, (ranges = []));
      ranges.push(m.range);
    }
    this.#markCurrent();
  }

  /** Marks each page's matches, the current one on its page as current. */
  #markCurrent(): void {
    const current = itemAt(this.#matches, this.#current);
    this.#views.forEach((view, page) => {
      const ranges = this.#rangesByPage.get(page) ?? NO_RANGES;
      const index = current?.page === page ? ranges.indexOf(current.range) : -1;
      view.highlights(ranges, index);
    });
  }

  #showMatch(index: number): void {
    const count = this.#matches.length;
    if (!count) return;
    this.#current = ((index % count) + count) % count;
    this.#markCurrent();
    const match = requiredItem(this.#matches, this.#current);
    this.#goToPage(match.page, false);
    this.#revealPage = match.page;
    this.#views[match.page]?.reveal();
  }
}
