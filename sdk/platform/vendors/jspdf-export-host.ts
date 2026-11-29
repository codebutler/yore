import type { PdfExportHost } from "../pdf-export.ts";

/** Preserve the existing browser/Bun exporter and its lazy vendor loading. */
export const jsPdfExportHost: PdfExportHost = {
  async text(text) {
    return (await import("./pdf-export.ts")).pdfFromText(text);
  },
};
