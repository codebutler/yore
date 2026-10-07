// The PDF engine a host binds: it opens a document and answers its shape (page
// sizes, table of contents) and its text, as values. It knows nothing of how
// pages are shown: the viewer (PdfPages, PdfThumbnails) is shared toolkit code
// over this seam, and a renderer draws one page at a time from a document's
// id (renderer/pdf-page-contract.ts).
//
// The browser host binds pdf.js (vendors/pdfjs.ts) at boot. A host that binds
// none gets an error naming the missing binding, never a silent fallback.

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
}

let bound: PdfEngine | null = null;

/** Binds the host's PDF engine (the browser host binds pdf.js at boot). */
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

/** The host's PDF engine. Throws when this host has bound none. */
export function pdfEngine(): PdfEngine {
  if (!bound) throw new Error("No PDF engine is bound on this host (bindPdfEngine)");
  return bound;
}
