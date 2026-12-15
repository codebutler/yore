// The PDF engine: macOS PDFKit in a worker (sdk/platform/native/pdfkit/), over
// the bundle's native library, so a PdfPages opens, draws and searches PDFs
// as on the full-screen desktop. The worker starts with the first PDF the app
// opens, from the workers binding (workerHost(), which the build gives every
// app it gives this one), and the release waits for it to exit (it holds the
// native library, which the app closes after its bindings). `YORE_PDFKIT_DEBUG=1` logs its
// start and each page drawn as `[pdfkit]`. Given to an app whose code reaches
// the PdfPages widget.

import { bindSeam } from "../../seams.ts";
import { bindPdfEngine } from "../../../../sdk/platform/pdf.ts";
import { createPdfKitEngine } from "../../../../sdk/platform/native/pdfkit/engine.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindPdf: SingleAppBinding = ({ ffiLibrary }) => {
  // Only a Bun build carries this binding (service-bindings.ts), and its
  // launcher always names the library; without one the engine stays
  // unbound, and opening a PDF says it is not available in a standalone app.
  if (!ffiLibrary) return () => {};
  const pdf = createPdfKitEngine(ffiLibrary, {
    debug: process.env["YORE_PDFKIT_DEBUG"] === "1",
  });
  const unbind = bindSeam("bindPdfEngine", () => bindPdfEngine(pdf.engine));
  return async () => {
    unbind();
    await pdf.dispose();
  };
};
export default bindPdf;
