import { bindPdfEngine } from "../sdk/platform/pdf.ts";
import { createPdfiumEngine } from "../sdk/platform/pdfium/engine.ts";

// The browser host's PDF engine is PDFium (sdk/platform/pdfium/), as on every
// host. Binding it loads nothing: its worker, and PDFium in it, start with the
// first document opened.
const pdf = createPdfiumEngine();
export const releasePdfEngine = bindPdfEngine(pdf.engine);
