// The closed contract between a PDF page surface (sdk/gui's internal
// PdfPageView) and its realization: one page of an open document, drawn at a
// scale. Which pages to draw, when, how they are laid out and what Find found
// are the viewer's (sdk/gui PdfPages/PdfThumbnails); the realization only
// rasterizes the page, lays its text out for selection and marks the ranges it
// is given. The document is named by its engine id (sdk/platform/pdf.ts).

import type { PdfDocumentId } from "../pdf.ts";

/** Characters `[start, end)` of a page's text (`PdfDocument.pageText`). */
export interface PdfTextRange {
  readonly start: number;
  readonly end: number;
}

/** What a page surface shows (ContentState.pdfPage). */
export interface PdfPageState {
  /** The document (null: nothing — a page not drawn yet, or released). */
  readonly document: PdfDocumentId | null;
  /** Which page (0-based). */
  readonly page: number;
  /** The scale it is drawn at (1 = 100%). The surface's size is the
   *  caller's: page size × scale. */
  readonly scale: number;
  /** Whether its text is laid out over it for selection and highlights. */
  readonly text: boolean;
  /** Ranges of its text to mark (Find's matches on this page). */
  readonly highlights: readonly PdfTextRange[];
  /** Which highlight is the current one (-1: none). */
  readonly current: number;
  /** A new value asks where the current highlight is again (the event
   *  `pdf-page-highlight`), even when nothing else changed. */
  readonly reveal: number;
}

/** Where the current highlight came out on the page, in CSS pixels from the
 *  page's top (the event `pdf-page-highlight`): a viewer centres it. */
export interface PdfHighlightPlacement {
  readonly top: number;
  readonly height: number;
}

export const PDF_PAGE_DEFAULT: PdfPageState = {
  document: null,
  page: 0,
  scale: 1,
  text: true,
  highlights: [],
  current: -1,
  reveal: 0,
};
