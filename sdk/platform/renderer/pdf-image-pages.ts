// A PDF of JPEG page images, laid out as the browser renderer's raster export
// lays them out (`dom/pdf-raster.ts`): US letter, 36pt margins, a tall picture
// cut into page-high slices at the page's width. A print chooses another
// orientation or margin (`PdfPageSetup`). Pure: the caller rasterizes and
// encodes; this writes the file.

/** A print's page: `Widget.print`'s orientation and margin, and the paper
 *  where the user chose one. */
export interface PdfPageSetup {
  /** Its size upright, in points; US letter without. */
  readonly paper?: { readonly width: number; readonly height: number };
  readonly orientation?: "portrait" | "landscape";
  readonly margin?: "normal" | "narrow" | "none";
}

const LETTER = { width: 612, height: 792 };
/** The export's margin, and a print's, in points: the DOM print sheet's
 *  `@page` margins (0.75in, 0.4in, none; `dom/print-styles.ts`). */
const EXPORT_MARGIN = 36;
const PRINT_MARGINS = { normal: 54, narrow: 28.8, none: 0 } as const;

/** A page and its margin, points: turned and spaced as `setup` says. */
export function pageGeometry(setup?: PdfPageSetup) {
  const { width, height } = setup?.paper ?? LETTER;
  const landscape = setup?.orientation === "landscape";
  return {
    width: landscape ? height : width,
    height: landscape ? width : height,
    margin: setup ? PRINT_MARGINS[setup.margin ?? "normal"] : EXPORT_MARGIN,
  };
}

/** Where a picture `width` × `height` pixels tall is cut: each slice's top
 *  and height in pixels, one per page. A page starts at each of `breaks`. */
export function pdfPageSlices(
  width: number,
  height: number,
  setup?: PdfPageSetup,
  unbreakable: readonly { readonly top: number; readonly bottom: number }[] = [],
  breaks: readonly number[] = [],
): readonly { readonly top: number; readonly height: number }[] {
  const page = pageGeometry(setup);
  const ratio = (page.width - page.margin * 2) / Math.max(1, width);
  const sliceMax = Math.max(1, Math.floor((page.height - page.margin * 2) / ratio));
  const slices: { top: number; height: number }[] = [];
  const spans = [...unbreakable].sort((a, b) => a.top - b.top);
  let next = 0;
  for (let top = 0; top < height; ) {
    const end = Math.min(height, ...breaks.filter((at) => at > top));
    let bottom = Math.min(end, top + sliceMax);
    // End the page above a span it would cut (a line, an object), unless the
    // span starts on this page's top: one taller than a page is cut anyway.
    // Rows are whole pixels: a span that crosses the row by under a pixel
    // (the line above one moved to) is not cut.
    while ((spans[next]?.top ?? Infinity) <= top) next++;
    for (let moved = true; moved && bottom < end; ) {
      moved = false;
      for (let at = next; at < spans.length; at++) {
        const span = spans[at];
        if (!span || span.top >= bottom) break;
        if (span.bottom - bottom > 1) {
          bottom = Math.floor(span.top);
          moved = true;
        }
      }
    }
    if (bottom <= top) bottom = Math.min(end, top + sliceMax);
    slices.push({ top, height: bottom - top });
    top = bottom;
  }
  return slices.length ? slices : [{ top: 0, height: 0 }];
}

/** The width a print's page leaves for its content, in CSS px (96 to the
 *  inch): the width a browser lays a printed document out at. */
export function pdfPrintableWidth(setup: PdfPageSetup): number {
  const page = pageGeometry(setup);
  return ((page.width - page.margin * 2) * 96) / 72;
}

/** The height a print's page leaves, CSS px. */
export function pdfPrintableHeight(setup: PdfPageSetup): number {
  const page = pageGeometry(setup);
  return ((page.height - page.margin * 2) * 96) / 72;
}

/** One page: a JPEG slice `width` × `height` pixels. */
export interface PdfImagePage {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** The PDF: each slice at the top margin, as wide as the page's margins allow. */
export function pdfFromImagePages(
  pages: readonly PdfImagePage[],
  setup?: PdfPageSetup,
): Uint8Array {
  const PAGE = pageGeometry(setup);
  const MARGIN = PAGE.margin;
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
    write(`${String(id)} 0 obj\n`);
    body.forEach(write);
    write("\nendobj\n");
  };
  const fixed = (value: number) => String(Math.round(value * 1000) / 1000);
  write("%PDF-1.4\n%\xff\xff\xff\xff\n");
  // 1 catalog, 2 pages, then per page: page, contents, image.
  const kids = pages.map((_, index) => `${String(3 + index * 3)} 0 R`).join(" ");
  object(1, ["<< /Type /Catalog /Pages 2 0 R >>"]);
  object(2, [`<< /Type /Pages /Kids [${kids}] /Count ${String(pages.length)} >>`]);
  const available = PAGE.width - MARGIN * 2;
  pages.forEach((page, index) => {
    const id = 3 + index * 3;
    const ratio = available / Math.max(1, page.width);
    const height = page.height * ratio;
    const content = `q ${fixed(available)} 0 0 ${fixed(height)} ${String(MARGIN)} ${fixed(
      PAGE.height - MARGIN - height,
    )} cm /Im0 Do Q`;
    object(id, [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${String(PAGE.width)} ${String(PAGE.height)}] ` +
        `/Resources << /XObject << /Im0 ${String(id + 2)} 0 R >> >> /Contents ${String(id + 1)} 0 R >>`,
    ]);
    object(id + 1, [`<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream`]);
    object(id + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${String(page.width)} /Height ${String(page.height)} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${String(page.jpeg.length)} >>\nstream\n`,
      page.jpeg,
      "\nendstream",
    ]);
  });
  const count = 3 + pages.length * 3;
  const xref = length;
  write(`xref\n0 ${String(count)}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) write(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  write(`trailer\n<< /Size ${String(count)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
