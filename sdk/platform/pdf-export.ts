import type { PrintableSheet } from "./printable-sheet.ts";

export interface PdfImageSource {
  readonly img: string;
  readonly width: number;
  readonly height: number;
}

/** Value-only PDF export supplied by the host. Document policy never imports
 * a browser DOM rasterizer merely to export plain text. */
export interface PdfExportHost {
  text(text: string): Promise<Blob>;
  sheet(sheet: PrintableSheet): Promise<Blob>;
  imageSources(sources: readonly PdfImageSource[]): Promise<Blob>;
}

let current: PdfExportHost | null = null;

export function hasPdfExportHost(): boolean {
  return current !== null;
}

export function bindPdfExportHost(host: PdfExportHost): () => void {
  if (current) throw new Error("PDF export host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

export async function pdfFromText(text: string): Promise<Blob> {
  if (!current) throw new Error("unavailable: PDF export host in this realm");
  return current.text(text);
}

export async function pdfFromSheet(sheet: PrintableSheet): Promise<Blob> {
  if (!current) throw new Error("unavailable: PDF export host in this realm");
  return current.sheet(sheet);
}

export async function pdfFromImageSources(sources: readonly PdfImageSource[]): Promise<Blob> {
  if (!current) throw new Error("unavailable: PDF export host in this realm");
  return current.imageSources(sources);
}
