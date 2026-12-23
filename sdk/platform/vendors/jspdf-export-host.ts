import type { PdfExportHost } from "../pdf-export.ts";

/** The browser's exporter: jsPDF, loaded at the first export. */
export const jsPdfExportHost: PdfExportHost = {
  async text(text) {
    return (await import("./pdf-export.ts")).pdfFromText(text);
  },
  async sheet(sheet) {
    return (await import("./pdf-export.ts")).pdfFromSheet(sheet);
  },
  async imageSources(sources) {
    const mod = await import("./pdf-export.ts");
    return mod.pdfFromImageSources(sources.map((source) => ({ ...source })));
  },
};
