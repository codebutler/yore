// The PDF engine a host binds: it opens a document and answers its shape (page
// sizes, table of contents), its text and the text's place on each page, and
// draws a page into pixels — all as values. It knows nothing of how pages are
// shown: PdfPages is shared toolkit code over this seam, and a renderer draws
// one page at a time from a document's id
// (renderer/pdf-page-contract.ts), both renderers from `rasterize` and
// `textRuns`.
//
// Every host binds the same engine, PDFium compiled to WebAssembly in a
// worker (pdfium/engine.ts): the browser at boot, the native desktops and a
// packaged app that reaches this seam. A host that binds none gets an error
// naming the missing binding, never a silent fallback.

import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

/** A document an engine opened, as a value: it names the document to a
 *  renderer's page surface and resolves nothing outside the engine. */
export type PdfDocumentId = number & { readonly __pdfDocument: unique symbol };

/** A page's size at 100%, in CSS pixels (a PDF point each). */
export interface PdfPageSize {
  readonly width: number;
  readonly height: number;
}

/** One entry of a document's table of contents. */
export interface PdfOutlineEntry {
  /** What the entry says. */
  readonly title: string;
  /** The page it goes to (0-based), or null when it names none. */
  readonly page: number | null;
  /** The entries under it. */
  readonly children: readonly PdfOutlineEntry[];
}

/** One run of a page's text and the box it occupies, in CSS pixels at 100%
 *  from the page's top left: `width` along its baseline, `height` across it,
 *  turned `angle` radians (clockwise on screen) about its corner at (`left`,
 *  `top`) — 0 for text that reads left to right. A page's runs, joined in
 *  order, spell exactly its `pageText`, so a character offset there is a
 *  place in one run. */
export interface PdfTextRun {
  readonly text: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly angle?: number;
  /** A line ends after this run (copied text breaks the line there). */
  readonly eol?: boolean;
  /** Where each character boundary falls, from the run's left (text.length
   *  + 1 values, 0 to `width`). Absent: the characters share the width
   *  equally. */
  readonly edges?: readonly number[];
}

/** An open document. Close it when it is no longer shown. */
export interface PdfDocument {
  readonly id: PdfDocumentId;
  /** Every page's size at 100%, in page order. */
  readonly pageSizes: readonly PdfPageSize[];
  /** Its table of contents (empty when it has none). */
  outline(): Promise<readonly PdfOutlineEntry[]>;
  /** A page's text (0-based), its runs joined in content order. A page
   *  surface's highlight ranges count characters of this text. */
  pageText(page: number): Promise<string>;
  /** Releases the document; its id resolves nothing afterwards. */
  close(): void;
}

/** What `open` asks of its caller while it opens a document. */
export interface PdfOpenOptions {
  /** The document wants a password (`retry`: the last one was wrong).
   *  Answer null to give up: `open` then fails with reason "password". */
  password(retry: boolean): Promise<string | null>;
}

/** Why a document did not open. */
export class PdfOpenError extends Error {
  /** "password": no password was given; "invalid": the engine cannot read it. */
  readonly reason: "password" | "invalid";

  constructor(reason: "password" | "invalid", message: string) {
    super(message);
    this.name = "PdfOpenError";
    this.reason = reason;
  }
}

export interface PdfEngine {
  /** Opens a document from a file's bytes (the caller keeps them). Fails
   *  with a `PdfOpenError`. */
  open(bytes: Uint8Array, options: PdfOpenOptions): Promise<PdfDocument>;
  /** A page (0-based) of an open document drawn at `scale` device pixels per
   *  CSS pixel, as straight RGBA. The drawing happens off the caller's thread.
   *  Fails when the document is closed or the page does not exist. */
  rasterize(document: PdfDocumentId, page: number, scale: number): Promise<CanvasPixels>;
  /** Where a page's text sits (see `PdfTextRun`). */
  textRuns(document: PdfDocumentId, page: number): Promise<readonly PdfTextRun[]>;
  /** Another engine, in a worker of its own, for work that may have to be
   *  ended: a file can be made to take for ever, and ending this engine would
   *  take every open document with it. Absent where there can be no other. */
  apart?(): PdfEngineApart;
}

/** An engine its owner can end (`PdfEngine.apart`). */
export interface PdfEngineApart {
  readonly engine: PdfEngine;
  /** Settles once its worker is up and waits for documents. */
  ready(): Promise<void>;
  /** Ends its worker; everything asked of it fails at once. A browser stops
   *  the worker whatever it is doing; Bun lets it finish the call into
   *  PDFium first, and this settles only then. */
  dispose(): Promise<void>;
}

let bound: PdfEngine | null = null;

/** Binds the host's PDF engine (PDFium, pdfium/engine.ts). */
export function bindPdfEngine(engine: PdfEngine): () => void {
  if (bound) throw new Error("A PDF engine is already bound");
  bound = engine;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (bound === engine) bound = null;
  };
}

/** Whether this host has bound a PDF engine. */
export function pdfEngineBound(): boolean {
  return bound !== null;
}

/** The host's PDF engine. Throws when this host has bound none. */
export function pdfEngine(): PdfEngine {
  if (!bound) throw new Error("No PDF engine is bound on this host (bindPdfEngine)");
  return bound;
}
