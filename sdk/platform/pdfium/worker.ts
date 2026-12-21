// The PDF engine's worker: it owns PDFium (wasm.ts) and every open document,
// so parsing, text extraction and page drawing never block the thread that
// shows them (engine.ts is its client). The same module runs as a browser
// module worker and as a Bun worker (the native desktops, iOS included).
//
// A request PDFium refuses (a page that is not there) is answered with an
// error. A trap inside PDFium leaves its heap in an unknown state, so the
// worker answers the request and then dies; the client starts a fresh one,
// and the documents the dead one held say they are no longer open.

import { engineWasmHost } from "../engine-wasm.ts";
import { bindWasmHost, hasWasmHost, wasmHost } from "../wasm.ts";
import type { PdfOutlineEntry, PdfPageSize, PdfTextRun } from "../pdf.ts";
import { loadPdfium, type Pdfium } from "./wasm.ts";
import { textRunsOf, type PdfChar } from "./text-runs.ts";

export type PdfiumRequest =
  | { id: number; type: "init" }
  | { id: number; type: "open"; bytes: Uint8Array; password: string | null }
  | { id: number; type: "outline"; document: number }
  | { id: number; type: "close"; document: number }
  | { id: number; type: "pageText"; document: number; page: number }
  | { id: number; type: "textRuns"; document: number; page: number }
  | { id: number; type: "rasterize"; document: number; page: number; scale: number };

export type PdfiumOpenReply =
  | { readonly status: "open"; readonly document: number; readonly pageSizes: PdfPageSize[] }
  | { readonly status: "password" }
  | { readonly status: "invalid" };

export interface PdfiumRaster {
  readonly width: number;
  readonly height: number;
  readonly data: ArrayBuffer;
  /** How long PDFium took to draw it. */
  readonly ms: number;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PdfiumRequest>) => void) | null;
  postMessage(value: unknown, transfer?: Transferable[]): void;
};

if (!hasWasmHost()) bindWasmHost(engineWasmHost);

/** A request PDFium answered by refusing it; the worker carries on. */
class Refused extends Error {}

// FPDF_GetLastError's password error.
const FPDF_ERR_PASSWORD = 4;
const FPDFBitmap_BGRA = 4;
const FPDF_ANNOT = 0x01;
// Writes RGBA, not BGRA.
const FPDF_REVERSE_BYTE_ORDER = 0x10;
const PDFACTION_GOTO = 1;
/** The most pixels one page is drawn with (64 MB of RGBA); past it the page
 *  is drawn coarser rather than not at all. */
const MAX_RASTER_PIXELS = 16_000_000;
/** How deep, and how many entries, an outline is read (a malformed one can
 *  loop or be huge). */
const MAX_OUTLINE_DEPTH = 32;
const MAX_OUTLINE_ENTRIES = 10_000;

interface OpenDocument {
  readonly handle: number;
  /** The bytes PDFium reads the document from, until it is closed. */
  readonly buffer: number;
  readonly pages: number;
}

let pdfium: Pdfium | null = null;
const documents = new Map<number, OpenDocument>();
let nextDocument = 0;

function engine(): Pdfium {
  if (!pdfium) throw new Error("PDFium worker is not initialized");
  return pdfium;
}

function documentOf(id: number, page?: number): OpenDocument {
  const doc = documents.get(id);
  if (!doc) throw new Refused(`PDF document ${String(id)} is not open`);
  if (page !== undefined && (!Number.isInteger(page) || page < 0 || page >= doc.pages))
    throw new Refused(`PDF document ${String(id)} has no page ${String(page)}`);
  return doc;
}

/** Runs `use` with page `index` of `doc` loaded. */
function withPage<T>(doc: OpenDocument, index: number, use: (page: number) => T): T {
  const { fn } = engine();
  const page = fn.FPDF_LoadPage(doc.handle, index);
  if (!page) throw new Refused(`PDFium cannot load page ${String(index)}`);
  try {
    return use(page);
  } finally {
    fn.FPDF_ClosePage(page);
  }
}

/** Runs `use` with `size` bytes of scratch memory. */
function withScratch<T>(size: number, use: (ptr: number) => T): T {
  const p = engine();
  const ptr = p.alloc(size);
  try {
    return use(ptr);
  } finally {
    p.fn.free(ptr);
  }
}

/** The page's size at 100%, as it is shown (its rotation applied). */
function pageSize(page: number): PdfPageSize {
  const { fn } = engine();
  return { width: fn.FPDF_GetPageWidthF(page), height: fn.FPDF_GetPageHeightF(page) };
}

/** Maps page space (PDF points, y up, before the page's rotation) to CSS
 *  pixels at 100% from the shown page's top left. */
type PageMap = (x: number, y: number) => readonly [number, number];

function pageMap(page: number): PageMap {
  const { fn, view } = engine();
  const { width, height } = pageSize(page);
  // FPDF_PageToDevice answers whole device pixels: map onto a page drawn
  // this many times larger, then divide.
  const K = 64;
  const size = [Math.max(1, Math.round(width * K)), Math.max(1, Math.round(height * K))] as const;
  const device = (x: number, y: number): [number, number] =>
    withScratch(8, (out) => {
      if (!fn.FPDF_PageToDevice(page, 0, 0, size[0], size[1], 0, x, y, out, out + 4))
        throw new Refused("PDFium cannot map the page");
      const data = view();
      return [data.getInt32(out, true) / K, data.getInt32(out + 4, true) / K];
    });
  const span = 1000;
  const [ox, oy] = device(0, 0);
  const [xx, xy] = device(span, 0);
  const [yx, yy] = device(0, span);
  const a = (xx - ox) / span,
    b = (xy - oy) / span,
    c = (yx - ox) / span,
    d = (yy - oy) / span;
  return (x, y) => [ox + a * x + c * y, oy + b * x + d * y];
}

function textOf(code: number): string {
  if (code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff))
    return String.fromCodePoint(code);
  return "\uFFFD";
}

function charsOf(page: number): PdfChar[] {
  const { fn, view } = engine();
  const map = pageMap(page);
  const textPage = fn.FPDFText_LoadPage(page);
  if (!textPage) throw new Refused("PDFium cannot read the page's text");
  try {
    const count = fn.FPDFText_CountChars(textPage);
    return withScratch(16, (rect) => {
      const chars: PdfChar[] = [];
      for (let i = 0; i < count; i++) {
        const text = textOf(fn.FPDFText_GetUnicode(textPage, i));
        const generated = fn.FPDFText_IsGenerated(textPage, i) === 1;
        let corners: PdfChar["corners"] = null;
        if (fn.FPDFText_GetLooseCharBox(textPage, i, rect)) {
          const data = view();
          const left = data.getFloat32(rect, true),
            top = data.getFloat32(rect + 4, true),
            right = data.getFloat32(rect + 8, true),
            bottom = data.getFloat32(rect + 12, true);
          if (right > left && top > bottom)
            corners = [map(left, bottom), map(right, bottom), map(right, top), map(left, top)];
        }
        // The baseline's direction, from page space (counterclockwise, y
        // up) to the screen (clockwise, y down).
        const turn = fn.FPDFText_GetCharAngle(textPage, i);
        const [x0, y0] = map(0, 0);
        const [x1, y1] = map(Math.cos(turn), Math.sin(turn));
        chars.push({ text, generated, corners, angle: Math.atan2(y1 - y0, x1 - x0) });
      }
      return chars;
    });
  } finally {
    fn.FPDFText_ClosePage(textPage);
  }
}

function textRuns(doc: OpenDocument, index: number): PdfTextRun[] {
  return withPage(doc, index, (page) => textRunsOf(charsOf(page)));
}

function utf16(ptr: number, bytes: number): string {
  const units: number[] = [];
  const data = engine().view();
  for (let at = 0; at + 1 < bytes; at += 2) {
    const unit = data.getUint16(ptr + at, true);
    if (!unit) break;
    units.push(unit);
  }
  return String.fromCharCode(...units);
}

function outline(doc: OpenDocument): PdfOutlineEntry[] {
  const { fn } = engine();
  const seen = new Set<number>();
  const walk = (parent: number, depth: number): PdfOutlineEntry[] => {
    const entries: PdfOutlineEntry[] = [];
    for (
      let mark = fn.FPDFBookmark_GetFirstChild(doc.handle, parent);
      mark && !seen.has(mark) && seen.size < MAX_OUTLINE_ENTRIES;
      mark = fn.FPDFBookmark_GetNextSibling(doc.handle, mark)
    ) {
      seen.add(mark);
      const length = fn.FPDFBookmark_GetTitle(mark, 0, 0);
      const title =
        length > 0
          ? withScratch(length, (buf) => {
              fn.FPDFBookmark_GetTitle(mark, buf, length);
              return utf16(buf, length);
            })
          : "";
      let dest = fn.FPDFBookmark_GetDest(doc.handle, mark);
      if (!dest) {
        const action = fn.FPDFBookmark_GetAction(mark);
        if (action && fn.FPDFAction_GetType(action) === PDFACTION_GOTO)
          dest = fn.FPDFAction_GetDest(doc.handle, action);
      }
      const index = dest ? fn.FPDFDest_GetDestPageIndex(doc.handle, dest) : -1;
      entries.push({
        title,
        page: index >= 0 && index < doc.pages ? index : null,
        children: depth < MAX_OUTLINE_DEPTH ? walk(mark, depth + 1) : [],
      });
    }
    return entries;
  };
  return walk(0, 0);
}

function rasterize(doc: OpenDocument, index: number, requested: number): PdfiumRaster {
  if (!Number.isFinite(requested) || requested <= 0) throw new Refused("Invalid PDF raster scale");
  const p = engine();
  const { fn } = p;
  return withPage(doc, index, (page) => {
    const size = pageSize(page);
    const pixels = size.width * size.height * requested * requested;
    const scale =
      pixels > MAX_RASTER_PIXELS ? requested * Math.sqrt(MAX_RASTER_PIXELS / pixels) : requested;
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    const began = performance.now();
    const bitmap = fn.FPDFBitmap_CreateEx(width, height, FPDFBitmap_BGRA, 0, 0);
    if (!bitmap) throw new Refused("PDFium cannot make a bitmap that large");
    try {
      fn.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
      fn.FPDF_RenderPageBitmap(
        bitmap,
        page,
        0,
        0,
        width,
        height,
        0,
        FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER,
      );
      const buffer = fn.FPDFBitmap_GetBuffer(bitmap);
      const stride = fn.FPDFBitmap_GetStride(bitmap);
      const out = new Uint8Array(width * height * 4);
      const heap = p.bytes();
      for (let y = 0; y < height; y++)
        out.set(heap.subarray(buffer + y * stride, buffer + y * stride + width * 4), y * width * 4);
      return { width, height, data: out.buffer, ms: performance.now() - began };
    } finally {
      fn.FPDFBitmap_Destroy(bitmap);
    }
  });
}

function open(bytes: Uint8Array, password: string | null): PdfiumOpenReply {
  const p = engine();
  const { fn } = p;
  if (bytes.length === 0) return { status: "invalid" };
  const buffer = p.allocBytes(bytes);
  const secret = password === null ? 0 : p.allocString(password);
  let handle = 0;
  try {
    handle = fn.FPDF_LoadMemDocument(buffer, bytes.length, secret);
  } finally {
    if (secret) fn.free(secret);
  }
  if (!handle) {
    const error = fn.FPDF_GetLastError();
    fn.free(buffer);
    return { status: error === FPDF_ERR_PASSWORD ? "password" : "invalid" };
  }
  const pages = fn.FPDF_GetPageCount(handle);
  const pageSizes: PdfPageSize[] = [];
  const sizes = withScratch(8, (out) => {
    for (let i = 0; i < pages; i++) {
      if (!fn.FPDF_GetPageSizeByIndexF(handle, i, out)) return null;
      const data = p.view();
      pageSizes.push({ width: data.getFloat32(out, true), height: data.getFloat32(out + 4, true) });
    }
    return pageSizes;
  });
  if (!sizes || pages <= 0) {
    fn.FPDF_CloseDocument(handle);
    fn.free(buffer);
    return { status: "invalid" };
  }
  const document = ++nextDocument;
  documents.set(document, { handle, buffer, pages });
  return { status: "open", document, pageSizes };
}

function close(id: number): void {
  const doc = documents.get(id);
  if (!doc) return;
  documents.delete(id);
  const { fn } = engine();
  fn.FPDF_CloseDocument(doc.handle);
  fn.free(doc.buffer);
}

async function answer(
  request: PdfiumRequest,
): Promise<{ result: unknown; transfer?: Transferable[] }> {
  if (request.type === "init") {
    if (!pdfium) pdfium = await loadPdfium(wasmHost());
    return { result: true };
  }
  switch (request.type) {
    case "open":
      return { result: open(request.bytes, request.password) };
    case "close":
      close(request.document);
      return { result: true };
    case "outline":
      return { result: outline(documentOf(request.document)) };
    case "textRuns":
      return { result: textRuns(documentOf(request.document, request.page), request.page) };
    case "pageText": {
      const runs = textRuns(documentOf(request.document, request.page), request.page);
      return { result: runs.map((run) => run.text).join("") };
    }
    case "rasterize": {
      const raster = rasterize(
        documentOf(request.document, request.page),
        request.page,
        request.scale,
      );
      return { result: raster, transfer: [raster.data] };
    }
  }
}

// One request at a time: PDFium is single-threaded, and so is its heap.
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event) => {
  const request = event.data;
  queue = queue.then(async () => {
    try {
      const { result, transfer } = await answer(request);
      scope.postMessage({ id: request.id, result }, transfer ?? []);
    } catch (error) {
      scope.postMessage({
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      });
      // Anything but a refusal came out of PDFium itself: a trap, or memory
      // it could not have. Its heap is not to be trusted again.
      if (!(error instanceof Refused)) {
        scope.onmessage = null;
        setTimeout(() => {
          throw error instanceof Error ? error : new Error(String(error));
        });
      }
    }
  });
};
