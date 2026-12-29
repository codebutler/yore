// A PDF's page as pixels, on whichever thread PDFium is loaded.
import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import type { Pdfium } from "./wasm.ts";

const FPDFBitmap_BGRA = 4;
const FPDF_ANNOT = 0x01;
// Writes RGBA, not BGRA.
const FPDF_REVERSE_BYTE_ORDER = 0x10;
/** The most pixels one page is drawn with (64 MB of RGBA); past it the page
 *  is drawn coarser rather than not at all. */
const MAX_RASTER_PIXELS = 16_000_000;

/** The loaded `page` at `requested` times its size, on white; null when
 *  PDFium cannot make a bitmap that large. */
export function rasterPage(
  p: Pdfium,
  page: number,
  requested: number,
): { width: number; height: number; data: Uint8Array<ArrayBuffer> } | null {
  const { fn } = p;
  const [pageWidth, pageHeight] = [fn.FPDF_GetPageWidthF(page), fn.FPDF_GetPageHeightF(page)];
  const pixels = pageWidth * pageHeight * requested * requested;
  const scale =
    pixels > MAX_RASTER_PIXELS ? requested * Math.sqrt(MAX_RASTER_PIXELS / pixels) : requested;
  const width = Math.max(1, Math.round(pageWidth * scale));
  const height = Math.max(1, Math.round(pageHeight * scale));
  const bitmap = fn.FPDFBitmap_CreateEx(width, height, FPDFBitmap_BGRA, 0, 0);
  if (!bitmap) return null;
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
    const data = new Uint8Array(width * height * 4);
    const heap = p.bytes();
    for (let y = 0; y < height; y++)
      data.set(heap.subarray(buffer + y * stride, buffer + y * stride + width * 4), y * width * 4);
    return { width, height, data };
  } finally {
    fn.FPDFBitmap_Destroy(bitmap);
  }
}

/** The first page of the document in `bytes`, its long side `px` pixels, with no
 *  worker of its own (a process that draws files apart is one already); null
 *  when it cannot be read, or wants a password. */
export function firstPage(p: Pdfium, bytes: Uint8Array, px: number): CanvasPixels | null {
  const { fn } = p;
  if (!bytes.length) return null;
  const buffer = p.allocBytes(bytes);
  const document = fn.FPDF_LoadMemDocument(buffer, bytes.length, 0);
  const page = document && fn.FPDF_LoadPage(document, 0);
  if (!page) return null;
  const longest = Math.max(fn.FPDF_GetPageWidthF(page), fn.FPDF_GetPageHeightF(page), 1);
  const drawn = rasterPage(p, page, px / longest);
  return drawn && { ...drawn, data: new Uint8ClampedArray(drawn.data.buffer) };
}
