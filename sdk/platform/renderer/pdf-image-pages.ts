// A PDF of JPEG page images, laid out as the browser renderer's raster export
// lays them out (`dom/pdf-raster.ts`): US letter, 36pt margins, a tall picture
// cut into page-high slices at the page's width. Pure: the caller rasterizes
// and encodes; this writes the file.

const PAGE = { width: 612, height: 792 };
const MARGIN = 36;

/** Where a picture `width` × `height` pixels tall is cut: each slice's top
 *  and height in pixels, one per page. */
export function pdfPageSlices(
  width: number,
  height: number,
): readonly { readonly top: number; readonly height: number }[] {
  const ratio = (PAGE.width - MARGIN * 2) / Math.max(1, width);
  const sliceMax = Math.max(1, Math.floor((PAGE.height - MARGIN * 2) / ratio));
  const slices: { top: number; height: number }[] = [];
  for (let top = 0; top < height; top += sliceMax)
    slices.push({ top, height: Math.min(sliceMax, height - top) });
  return slices.length ? slices : [{ top: 0, height: 0 }];
}

/** One page: a JPEG slice `width` × `height` pixels. */
export interface PdfImagePage {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** The PDF: each slice at the top margin, as wide as the page's margins allow. */
export function pdfFromImagePages(pages: readonly PdfImagePage[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const write = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: (string | Uint8Array)[]) => {
    offsets[id] = length;
    write(`${id} 0 obj\n`);
    body.forEach(write);
    write("\nendobj\n");
  };
  const fixed = (value: number) => String(Math.round(value * 1000) / 1000);
  write("%PDF-1.4\n%\xff\xff\xff\xff\n");
  // 1 catalog, 2 pages, then per page: page, contents, image.
  const kids = pages.map((_, index) => `${3 + index * 3} 0 R`).join(" ");
  object(1, ["<< /Type /Catalog /Pages 2 0 R >>"]);
  object(2, [`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`]);
  const available = PAGE.width - MARGIN * 2;
  pages.forEach((page, index) => {
    const id = 3 + index * 3;
    const ratio = available / Math.max(1, page.width);
    const height = page.height * ratio;
    const content = `q ${fixed(available)} 0 0 ${fixed(height)} ${MARGIN} ${fixed(
      PAGE.height - MARGIN - height,
    )} cm /Im0 Do Q`;
    object(id, [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] ` +
        `/Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`,
    ]);
    object(id + 1, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    object(id + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
      page.jpeg,
      "\nendstream",
    ]);
  });
  const count = 3 + pages.length * 3;
  const xref = length;
  write(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) write(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  write(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
