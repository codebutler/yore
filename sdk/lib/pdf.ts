/**
 * PDF export for document apps: a text, a sheet or pictures as a file, made
 * by the host (`sdk/platform/pdf-export.ts`): jsPDF in the browser, the Skia
 * renderer's own pages on a native desktop.
 */

import {
  pdfFromImageSources as hostPdfFromImageSources,
  pdfFromSheet as hostPdfFromSheet,
  pdfFromText as hostPdfFromText,
  type PdfImageSource,
} from "../platform/pdf-export.ts";
import type { PrintableSheet } from "../platform/printable-sheet.ts";

/** `text` in a fixed-width face, wrapped to letter pages. */
export function pdfFromText(text: string): Promise<Blob> {
  return hostPdfFromText(text);
}

/** `sheet`'s cells with their column letters and row numbers. */
export function pdfFromSheet(sheet: PrintableSheet): Promise<Blob> {
  return hostPdfFromSheet(sheet);
}

/** Each picture (a `data:` address) on a page of its own. */
export function pdfFromImageSources(sources: readonly PdfImageSource[]): Promise<Blob> {
  return hostPdfFromImageSources(sources);
}
