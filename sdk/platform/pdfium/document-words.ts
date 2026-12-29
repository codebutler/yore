// A PDF's text for whoever only wants its words: no places, no worker of its
// own (a process that reads files apart is one already).
import type { Pdfium } from "./wasm.ts";

/** Its text, at most `most` characters; null when it cannot be read, or wants a
 *  password. */
export function documentWords(p: Pdfium, bytes: Uint8Array, most: number): string | null {
  const { fn } = p;
  if (!bytes.length) return null;
  const buffer = p.allocBytes(bytes);
  try {
    const document = fn.FPDF_LoadMemDocument(buffer, bytes.length, 0);
    if (!document) return null;
    try {
      const pages = fn.FPDF_GetPageCount(document);
      let words = "";
      for (let nth = 0; nth < pages && words.length < most; nth++) {
        const page = fn.FPDF_LoadPage(document, nth);
        if (!page) continue;
        const text = fn.FPDFText_LoadPage(page);
        if (text) {
          const count = Math.min(fn.FPDFText_CountChars(text), most - words.length);
          for (let i = 0; i < count; i++) {
            const code = fn.FPDFText_GetUnicode(text, i);
            words += code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
          }
          fn.FPDFText_ClosePage(text);
        }
        fn.FPDF_ClosePage(page);
        words += "\n";
      }
      return words;
    } finally {
      fn.FPDF_CloseDocument(document);
    }
  } finally {
    fn.free(buffer);
  }
}
