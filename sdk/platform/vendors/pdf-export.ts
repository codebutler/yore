import { propertyAt } from "../../std/record.ts";
// PDF generation for the document-window Export feature. Thin wrappers
// over the vendored jsPDF (document model) + html2canvas (DOM → raster
// snapshot). This module statically imports the ~1 MB vendored bundle, so
// it is itself only ever pulled in via dynamic import() from an app's
// exporter.build() — i.e. the first time the user actually exports a PDF.
// Nothing here runs on the boot path.
//
// Five entry points, one per content shape:
//   pdfFromText        plain text → crisp, selectable monospace pages (Text)
//   pdfFromImageSources one image → one fitted page (Paint)
//   pdfFromElementPages each element → its own fitted page (Slide cards)
//   pdfFromTallElement  one tall element, sliced across letter pages (Sheet)
//   pdfFromHost         pdfFromTallElement behind an OPAQUE host handle, for
//                       DOM-free callers (Page's no-DOM lifecycle)
//   pdfFromSheet        sheet values → a detached printable table → pages
//
// All produce a Blob (application/pdf). pdfFromText and pdfFromImageSources
// return the Blob synchronously; the html2canvas-backed helpers
// (pdfFromElementPages, pdfFromTallElement, pdfFromHost) return Promise<Blob>.

import { jsPDF, html2canvas } from "../../../vendor/pdf/pdf.mjs";

// The vendored bundle ships with `// @ts-nocheck`, so its exports carry no
// usable type info — describe the slice of the jsPDF/html2canvas surface
// this module actually calls and cast through that instead of `any`.
interface JsPdfCtor {
  new (opts: { unit: string; format: string; orientation: string }): PdfDoc;
}
type Html2Canvas = (
  el: HTMLElement,
  opts: { backgroundColor?: string; scale?: number; useCORS?: boolean; logging?: boolean },
) => Promise<HTMLCanvasElement>;

// The vendored class's own inferred shape (from the un-type-checked source)
// doesn't structurally overlap our minimal surface, so TS requires routing
// the cast through `unknown` — the standard escape hatch for "I know more
// about this value's shape than the inferred type says."
const JsPdf = jsPDF as unknown as JsPdfCtor;
const toCanvas = html2canvas as unknown as Html2Canvas;

// Letter, in points. jsPDF is created with unit:'pt' so 1 unit == 1 pt.
const PAGE = { w: 612, h: 792 };
const MARGIN = 36; // 0.5" — used for image fitting + text body
const RASTER_SCALE = 2; // html2canvas oversample for legible text

// ── Plain text (Text) ────────────────────────────────────────────────
// Lays out the text as real PDF text (Courier) with word-wrap +
// pagination. Output is selectable + tiny, unlike a rasterized capture.
export function pdfFromText(text: unknown, _opts = {}) {
  const doc = new JsPdf({ unit: "pt", format: "letter", orientation: "portrait" });
  doc.setFont("courier", "normal");
  doc.setFontSize(11);
  const lineH = 15;
  const maxW = PAGE.w - MARGIN * 2;
  const bottom = PAGE.h - MARGIN;
  // splitTextToSize honours existing newlines AND wraps long lines.
  // Public text exports retain JavaScript coercion of foreign values.
  // oxlint-disable-next-line typescript/no-base-to-string
  const lines = doc.splitTextToSize(String(text ?? ""), maxW);
  let y = MARGIN + lineH;
  for (const line of lines) {
    if (y > bottom) {
      doc.addPage();
      y = MARGIN + lineH;
    }
    doc.text(line, MARGIN, y);
    y += lineH;
  }
  return doc.output("blob");
}

// A page image source: either a canvas already sized to its content, or a
// pre-encoded dataURL string (jsPDF's addImage accepts both directly).
interface ImageSourceSpec {
  img: HTMLCanvasElement | string;
  width: number;
  height: number;
}
type RasterOpts = { background?: string; scale?: number };

// ── Pre-rendered images (Paint) ──────────────────────────────────────
// sources: [{ img: HTMLCanvasElement | dataURL string, width, height }].
// One fitted page per source.
export function pdfFromImageSources(sources: ImageSourceSpec[]) {
  let doc: PdfDoc | null = null;
  for (const s of sources) doc = addImagePage(doc, s.img, s.width, s.height);
  return finalize(doc).output("blob");
}

// ── One element per page (Slide cards) ───────────────────────────────
// Each element is rasterized to its own fitted page. Elements should
// already be laid out (connected to the document) so html2canvas can read
// their geometry + styling; callers that need scoped CSS render them
// inside their own window off-screen.
export async function pdfFromElementPages(els: HTMLElement[], opts: RasterOpts = {}) {
  let doc: PdfDoc | null = null;
  for (const el of els) {
    const canvas = await rasterize(el, opts);
    // JPEG keeps rasterized captures small; the white html2canvas
    // background means no transparency is lost.
    doc = addImagePage(doc, canvas, canvas.width, canvas.height, "JPEG");
  }
  return finalize(doc).output("blob");
}

// ── One tall element, paginated (Sheet; Page via pdfFromHost) ────────
// Rasterizes the whole element to one tall canvas, then slices it into
// page-height strips so long documents flow across multiple pages.
export async function pdfFromTallElement(el: HTMLElement, opts: RasterOpts = {}) {
  const canvas = await rasterize(el, opts);
  const doc = new JsPdf({ unit: "pt", format: "letter", orientation: "portrait" });
  const availW = PAGE.w - MARGIN * 2;
  const availH = PAGE.h - MARGIN * 2;
  // pt-per-pixel when the capture is scaled to the printable width.
  const ratio = availW / canvas.width;
  const sliceMaxPx = Math.max(1, Math.floor(availH / ratio));
  let y = 0;
  let first = true;
  while (y < canvas.height) {
    const sliceH = Math.min(sliceMaxPx, canvas.height - y);
    const slice = document.createElement("canvas");
    slice.width = canvas.width;
    slice.height = sliceH;
    const ctx = slice.getContext("2d");
    if (!ctx) throw new Error("No 2D context for PDF export");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, slice.width, slice.height);
    ctx.drawImage(canvas, 0, y, canvas.width, sliceH, 0, 0, canvas.width, sliceH);
    if (!first) doc.addPage();
    // White-filled opaque slice → JPEG, which is far smaller than jsPDF's
    // PNG path for text/line content while staying perfectly legible.
    doc.addImage(slice, "JPEG", MARGIN, MARGIN, availW, sliceH * ratio);
    first = false;
    y += sliceH;
  }
  return doc.output("blob");
}

// ── One tall element, via a platform node handle (Page) ──────────────
// The narrow door for DOM-free program code (#627 Phase 5 — design doc
// Decision 7, "Page's PDF export"): a caller compiled without the `dom` lib
// cannot name `HTMLElement`, so it hands over the `HTMLElement` its rich-text surface
// exposes (`RichTextSurface.contentHost()`) and the one `.raw` read lives
// HERE, inside this fenced DOM-typed module (itself on #876's tail).
//
// It took `unknown` when stage 0 opened the door and Page still had a DOM
// driver to hand an element from. `HTMLElement` is the same opacity for the CALLER —
// it can hold and pass the handle, never inspect it — without being a hole
// any value at all can be poured into. Same contract as pdfFromTallElement in
// every other respect.
export function pdfFromHost(host: HTMLElement, opts: RasterOpts = {}) {
  return pdfFromTallElement(host, opts);
}

interface PrintableSheetCell {
  readonly v?: string | number | boolean | null;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly align?: "left" | "center" | "right";
  readonly fmt?: "number" | "currency" | "percent";
}

interface PrintableSheet {
  readonly cells: Readonly<Record<string, PrintableSheetCell>>;
}

function sheetColumnName(column: number): string {
  let result = "";
  for (let value = column; value > 0; value = Math.floor((value - 1) / 26)) {
    result = String.fromCharCode(65 + ((value - 1) % 26)) + result;
  }
  return result;
}

function sheetCellText(cell: PrintableSheetCell | undefined): string {
  if (!cell || cell.v == null) return "";
  if (typeof cell.v === "boolean") return cell.v ? "TRUE" : "FALSE";
  if (typeof cell.v !== "number" || !Number.isFinite(cell.v)) return String(cell.v);
  if (cell.fmt === "currency") {
    return (
      "$" + cell.v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
  }
  if (cell.fmt === "percent") {
    return (cell.v * 100).toLocaleString(undefined, { maximumFractionDigits: 2 }) + "%";
  }
  if (cell.fmt === "number") {
    return cell.v.toLocaleString(undefined, { maximumFractionDigits: 10 });
  }
  return String(cell.v);
}

function printableSheetBounds(sheet: PrintableSheet): { maxColumn: number; maxRow: number } {
  let maxColumn = 0;
  let maxRow = 0;
  for (const address of Object.keys(sheet.cells)) {
    const match = /^([A-Z]+)(\d+)$/i.exec(address);
    if (!match) continue;
    const [, letters = "", digits = ""] = match;
    let column = 0;
    for (const character of letters.toUpperCase())
      column = column * 26 + character.charCodeAt(0) - 64;
    maxColumn = Math.max(maxColumn, column);
    maxRow = Math.max(maxRow, Number(digits));
  }
  return { maxColumn, maxRow };
}

function styleSheetExportCell(element: HTMLElement, styles: Record<string, string>): void {
  for (const [property, value] of Object.entries(styles))
    element.style.setProperty(property, value);
}

function sheetHeaderCell(text: string): HTMLTableCellElement {
  const cell = document.createElement("th");
  cell.textContent = text;
  styleSheetExportCell(cell, {
    border: "1px solid #999",
    padding: "3px 8px",
    background: "#eee",
    color: "#111",
    "font-weight": "bold",
    "text-align": "center",
  });
  return cell;
}

/** Render a value-only sheet document to the same printable table used by Sheet. */
export function pdfFromSheet(sheet: PrintableSheet, opts: RasterOpts = {}) {
  const normalizedSheet: PrintableSheet = {
    cells: Object.fromEntries(
      Object.entries(sheet.cells).map(([address, cell]) => [address.toUpperCase(), cell]),
    ),
  };
  const bounds = printableSheetBounds(normalizedSheet);
  const table = document.createElement("table");
  styleSheetExportCell(table, {
    "border-collapse": "collapse",
    "font-family": "Arial,Helvetica,sans-serif",
    "font-size": "12px",
    color: "#111",
    background: "#fff",
  });
  if (bounds.maxColumn === 0 || bounds.maxRow === 0) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.textContent = "(empty sheet)";
    styleSheetExportCell(cell, {
      border: "1px solid #ccc",
      padding: "6px 10px",
      color: "#777",
    });
    row.append(cell);
    table.append(row);
    return pdfFromTallElement(table, opts);
  }
  const header = document.createElement("tr");
  header.append(sheetHeaderCell(""));
  for (let column = 1; column <= bounds.maxColumn; column++) {
    header.append(sheetHeaderCell(sheetColumnName(column)));
  }
  table.append(header);
  for (let rowNumber = 1; rowNumber <= bounds.maxRow; rowNumber++) {
    const row = document.createElement("tr");
    row.append(sheetHeaderCell(String(rowNumber)));
    for (let column = 1; column <= bounds.maxColumn; column++) {
      const cell = propertyAt(normalizedSheet.cells, sheetColumnName(column) + String(rowNumber));
      const element = document.createElement("td");
      const styles: Record<string, string> = {
        border: "1px solid #ccc",
        padding: "3px 8px",
        "white-space": "nowrap",
      };
      if (cell) {
        styles["text-align"] = cell.align || (typeof cell.v === "number" ? "right" : "left");
        if (cell.bold) styles["font-weight"] = "bold";
        if (cell.italic) styles["font-style"] = "italic";
        element.textContent = sheetCellText(cell);
      }
      styleSheetExportCell(element, styles);
      row.append(element);
    }
    table.append(row);
  }
  return pdfFromTallElement(table, opts);
}

// ── internals ─────────────────────────────────────────────────────────

// Add `img` (canvas or dataURL) as a new page, fitted + centred. Page
// orientation follows the image aspect. Creates the doc on first call.
// `fmt` is the embed codec: 'PNG' for crisp line-art (Paint), 'JPEG' for
// rasterized captures (Slide) where size matters more than exactness.
interface PdfDoc {
  setFont: (family: string, style: string) => void;
  setFontSize: (size: number) => void;
  splitTextToSize: (text: string, maxWidth: number) => string[];
  text: (text: string, x: number, y: number) => void;
  addPage: (format?: string, orientation?: string) => void;
  internal: { pageSize: { getWidth: () => number; getHeight: () => number } };
  addImage: (
    img: HTMLCanvasElement | string,
    format: string,
    x: number,
    y: number,
    w: number,
    h: number,
  ) => void;
  output: (type: string) => Blob;
}

function addImagePage(
  doc: PdfDoc | null,
  img: HTMLCanvasElement | string,
  imgW: number,
  imgH: number,
  fmt = "PNG",
): PdfDoc {
  if (img instanceof HTMLCanvasElement) {
    imgW = img.width;
    imgH = img.height;
  }
  imgW = imgW || 1;
  imgH = imgH || 1;
  const landscape = imgW > imgH;
  if (!doc) {
    doc = new JsPdf({
      unit: "pt",
      format: "letter",
      orientation: landscape ? "landscape" : "portrait",
    });
  } else {
    doc.addPage("letter", landscape ? "landscape" : "portrait");
  }
  const d = doc;
  const pageW = d.internal.pageSize.getWidth();
  const pageH = d.internal.pageSize.getHeight();
  const availW = pageW - MARGIN * 2;
  const availH = pageH - MARGIN * 2;
  const scale = Math.min(availW / imgW, availH / imgH);
  const w = imgW * scale;
  const h = imgH * scale;
  const x = (pageW - w) / 2;
  const y = (pageH - h) / 2;
  d.addImage(img, fmt, x, y, w, h);
  return d;
}

// A doc may be null if the caller passed zero sources/elements — hand
// back a single blank page rather than throwing.
function finalize(doc: PdfDoc | null) {
  return doc || new JsPdf({ unit: "pt", format: "letter", orientation: "portrait" });
}

// Rasterize a DOM element to a canvas. Detached elements are briefly
// attached off-screen so html2canvas can measure them; elements already
// in the document (e.g. rendered inside their app window for scoped CSS)
// are captured in place.
async function rasterize(el: HTMLElement, opts: { background?: string; scale?: number } = {}) {
  let holder: HTMLDivElement | null = null;
  if (!el.isConnected) {
    holder = document.createElement("div");
    holder.style.cssText = "position:fixed;left:-100000px;top:0;opacity:0;pointer-events:none;";
    holder.appendChild(el);
    document.body.appendChild(holder);
  }
  try {
    await awaitImages(el);
    return await toCanvas(el, {
      backgroundColor: opts.background ?? "#ffffff",
      scale: opts.scale ?? RASTER_SCALE,
      useCORS: true,
      logging: false,
    });
  } finally {
    if (holder) holder.remove();
  }
}

// Wait for every <img> under `el` to settle (load or error) so the
// capture doesn't race ahead of slow inline images.
function awaitImages(el: HTMLElement) {
  const imgs = [...el.querySelectorAll("img")];
  return Promise.all(
    imgs.map((img) =>
      img.complete
        ? Promise.resolve(null)
        : new Promise((res) => {
            img.addEventListener("load", res, { once: true });
            img.addEventListener("error", res, { once: true });
          }),
    ),
  );
}
