import { bindPdfEngine } from "../sdk/platform/pdf.ts";
import { pdfjsEngine } from "../sdk/platform/vendors/pdfjs.ts";

// The browser host's PDF engine is pdf.js. Binding it loads nothing: pdf.js
// itself loads with the first document opened.
export const releasePdfEngine = bindPdfEngine(pdfjsEngine);
