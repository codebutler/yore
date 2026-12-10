export interface PdfImageSource {
  readonly img: string;
  readonly width: number;
  readonly height: number;
}

/** Value-only PDF export supplied by the host. Document policy never imports
 * a browser DOM rasterizer merely to export plain text. */
export interface PdfExportHost {
  text(text: string): Promise<Blob>;
  sheet?(sheet: unknown, opts?: unknown): Promise<Blob>;
  imageSources?(sources: readonly PdfImageSource[]): Promise<Blob>;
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

export async function pdfFromSheet(sheet: unknown, opts?: unknown): Promise<Blob> {
  if (!current?.sheet) throw new Error("unavailable: PDF sheet export host in this realm");
  return current.sheet(sheet, opts);
}

export async function pdfFromImageSources(sources: readonly PdfImageSource[]): Promise<Blob> {
  if (!current?.imageSources) throw new Error("unavailable: PDF image export host in this realm");
  return current.imageSources(sources);
}
