// The closed contract between PdfPages / PdfThumbnails (sdk/gui) and their
// realization (sdk/platform/vendors/pdfjs.ts). Values only: the document's
// bytes, a zoom, a find query and navigation requests go down; the document's
// shape, the page in view, the zoom in effect and what Find found come back
// as events. pdf.js, its pages, canvases, text layers and observers never
// leave the renderer.

import type { WidgetId } from "./types.ts";

/** Thumbnails render at this CSS width, px. */
export const PDF_THUMB_WIDTH = 116;

/** How a zoom fits the pages to the view: a page's width, or the whole page. */
export type PdfFit = "width" | "page";

/** A one-shot request, told apart from the last by its revision. */
interface Revised {
  readonly revision: number;
}

/** What a PdfPages shows (ContentState.pdfPages). */
export interface PdfPagesState {
  /** The open document's bytes (null: none). A new revision reopens it. */
  readonly document: (Revised & { readonly bytes: Uint8Array }) | null;
  /** Fitted to the view, or a scale (1 = 100%) when `fit` is null. */
  readonly fit: PdfFit | null;
  readonly scale: number;
  /** What Find looks for ("" for nothing). */
  readonly find: string;
  /** The find match to show and mark as current. */
  readonly match: (Revised & { readonly index: number }) | null;
  /** The page to scroll to. */
  readonly navigation: (Revised & { readonly page: number; readonly smooth: boolean }) | null;
}

/** Which PdfPages a PdfThumbnails shows (ContentState.pdfThumbnails). */
export interface PdfThumbnailsState {
  readonly pages: WidgetId | null;
}

/** Answers to a password request: they only follow one, so they are
 *  commands rather than state. */
export type PdfPagesAction =
  | { readonly type: "password"; readonly value: string }
  | { readonly type: "cancel-password" };

/** One entry of a document's table of contents. */
export interface PdfOutlineEntry {
  /** What the entry says. */
  readonly title: string;
  /** The page it goes to (0-based), or null when it names none. */
  readonly page: number | null;
  /** The entries under it. */
  readonly children: readonly PdfOutlineEntry[];
}

/** A document that opened. */
export interface PdfDocumentInfo {
  /** How many pages it has. */
  readonly pages: number;
  /** Its table of contents (empty when it has none). */
  readonly outline: readonly PdfOutlineEntry[];
}

/** The zoom in effect: a fit's scale follows the view's size. */
export interface PdfZoom {
  readonly fit: PdfFit | null;
  readonly scale: number;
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
 *  could not be read (`message` says what pdf.js found wrong). */
export interface PdfLoadError {
  /** "password": no password was given; "invalid": the file is not a PDF it can read. */
  readonly reason: "password" | "invalid";
  /** What went wrong, when it was "invalid" ("" otherwise). */
  readonly message: string;
}

/** What the realization reports. */
export interface PdfViewerEvents {
  load(document: PdfDocumentInfo): void;
  loadError(error: PdfLoadError): void;
  password(request: PdfPasswordRequest): void;
  page(page: number): void;
  zoom(zoom: PdfZoom): void;
  find(results: PdfFindResults): void;
}

export const PDF_PAGES_DEFAULT: PdfPagesState = {
  document: null,
  fit: "width",
  scale: 1,
  find: "",
  match: null,
  navigation: null,
};
