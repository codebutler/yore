import type { PdfExportHost } from "../pdf-export.ts";

/** Preserve the existing browser/Bun exporter and its lazy vendor loading. */
export const jsPdfExportHost: PdfExportHost = {
  async text(text) {
    return (await import("./pdf-export.ts")).pdfFromText(text);
  },
  async sheet(sheet, opts) {
    const mod = await import("./pdf-export.ts");
    return mod.pdfFromSheet(
      sheet as Parameters<typeof mod.pdfFromSheet>[0],
      opts as Parameters<typeof mod.pdfFromSheet>[1],
    );
  },
  async imageSources(sources) {
    const mod = await import("./pdf-export.ts");
    return mod.pdfFromImageSources(sources.map((s) => ({ ...s })));
  },
};
