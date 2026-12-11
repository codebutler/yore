/**
 * Lazy PDF export helpers for document apps.
 *
 * When a host `PdfExportHost` is bound (including inside an app worker),
 * `pdfFromText` and `pdfFromSheet` route through that host so workers never
 * import the DOM/html2canvas vendor bundle.
 */

import {
  hasPdfExportHost,
  pdfFromImageSources as hostPdfFromImageSources,
  pdfFromSheet as hostPdfFromSheet,
  pdfFromText as hostPdfFromText,
} from "../platform/pdf-export.ts";

export async function pdfFromText(
  text: unknown,
  opts: Record<string, unknown> = {},
): Promise<Blob> {
  if (hasPdfExportHost()) {
    // oxlint-disable-next-line typescript/no-base-to-string -- Preserve public text-export coercion.
    return hostPdfFromText(String(text ?? ""));
  }
  const mod = await import("../platform/vendors/pdf-export.ts");
  return mod.pdfFromText(text, opts);
}

export async function pdfFromSheet(
  sheet: unknown,
  opts: { readonly background?: string } = {},
): Promise<Blob> {
  if (hasPdfExportHost()) return hostPdfFromSheet(sheet, opts);
  const mod = await import("../platform/vendors/pdf-export.ts");
  return mod.pdfFromSheet(sheet as Parameters<typeof mod.pdfFromSheet>[0], opts);
}

export async function pdfFromImageSources(
  sources: Array<{ img: string; width: number; height: number }>,
): Promise<Blob> {
  if (hasPdfExportHost()) return hostPdfFromImageSources(sources);
  const mod = await import("../platform/vendors/pdf-export.ts");
  return mod.pdfFromImageSources(sources);
}
