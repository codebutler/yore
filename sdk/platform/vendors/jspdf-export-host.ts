import type { PdfExportHost, PdfImageSource } from "../pdf-export.ts";

/** Preserve the existing browser/Bun exporter and its lazy vendor loading. */
export const jsPdfExportHost = {
  async text(text: string) {
    return (await import("./pdf-export.ts")).pdfFromText(text);
  },
  async sheet(sheet: unknown, opts?: unknown) {
    const mod = await import("./pdf-export.ts");
    return mod.pdfFromSheet(
      sheet as Parameters<typeof mod.pdfFromSheet>[0],
      opts as Parameters<typeof mod.pdfFromSheet>[1],
    );
  },
  async imageSources(sources: readonly PdfImageSource[]) {
    const mod = await import("./pdf-export.ts");
    return mod.pdfFromImageSources(sources.map((s) => ({ ...s })));
  },
} satisfies PdfExportHost;
