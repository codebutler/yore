// The PDF engine: PDFium in a worker (sdk/platform/pdfium/), as on every
// host, so a PdfPages opens, draws and searches PDFs as on the full-screen
// desktop. The worker starts with the first PDF the app opens, from the
// workers binding (workerHost(), which the build gives every app it gives
// this one), and the release waits for it to exit. Given to an app whose
// code reaches the PdfPages widget.

import { bindSeam } from "../../seams.ts";
import { bindPdfEngine } from "../../../../sdk/platform/pdf.ts";
import { createPdfiumEngine } from "../../../../sdk/platform/pdfium/engine.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindPdf: SingleAppBinding = () => {
  const pdf = createPdfiumEngine();
  const unbind = bindSeam("bindPdfEngine", () => bindPdfEngine(pdf.engine));
  return async () => {
    unbind();
    await pdf.dispose();
  };
};
export default bindPdf;
