// Renderer-side raster PDF capability. Native elements and canvases never
// cross upward; callers receive bytes only.

import { jsPDF, html2canvas } from "../../../../vendor/pdf/pdf.mjs";

interface PdfDoc {
  addPage(format?: string, orientation?: string): void;
  addImage(
    image: HTMLCanvasElement,
    format: string,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;
  output(type: "arraybuffer"): ArrayBuffer;
  internal: { readonly pageSize: { getWidth(): number; getHeight(): number } };
}

interface PdfCtor {
  new (opts: { unit: string; format: string; orientation: string }): PdfDoc;
}

type Html2Canvas = (
  element: HTMLElement,
  opts: {
    backgroundColor: string;
    scale: number;
    useCORS: boolean;
    logging: boolean;
  },
) => Promise<HTMLCanvasElement>;

const JsPdf = jsPDF as unknown as PdfCtor;
const rasterize = html2canvas as unknown as Html2Canvas;
const PAGE = { width: 612, height: 792 };
const MARGIN = 36;

async function awaitImages(element: HTMLElement): Promise<void> {
  await Promise.all(
    [...element.querySelectorAll("img")].map((image) =>
      image.complete
        ? undefined
        : new Promise<void>((resolve) => {
            image.addEventListener("load", () => resolve(), { once: true });
            image.addEventListener("error", () => resolve(), { once: true });
          }),
    ),
  );
}

/** Rasterize each connected element as a separate letter-sized PDF page. */
export async function pdfBytesFromElementPages(
  elements: readonly HTMLElement[],
  opts: { readonly background?: string; readonly scale?: number } = {},
): Promise<Uint8Array> {
  let doc: PdfDoc | null = null;
  for (const element of elements) {
    await awaitImages(element);
    const canvas = await rasterize(element, {
      backgroundColor: opts.background ?? "#ffffff",
      scale: opts.scale ?? 2,
      useCORS: true,
      logging: false,
    });
    const landscape = canvas.width > canvas.height;
    if (!doc)
      doc = new JsPdf({
        unit: "pt",
        format: "letter",
        orientation: landscape ? "landscape" : "portrait",
      });
    else doc.addPage("letter", landscape ? "landscape" : "portrait");
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const availableWidth = pageWidth - MARGIN * 2;
    const availableHeight = pageHeight - MARGIN * 2;
    const ratio = Math.min(
      availableWidth / Math.max(1, canvas.width),
      availableHeight / Math.max(1, canvas.height),
    );
    const width = canvas.width * ratio;
    const height = canvas.height * ratio;
    doc.addImage(canvas, "JPEG", (pageWidth - width) / 2, (pageHeight - height) / 2, width, height);
  }
  if (!doc) doc = new JsPdf({ unit: "pt", format: "letter", orientation: "portrait" });
  return new Uint8Array(doc.output("arraybuffer"));
}

export async function pdfBytesFromTallElement(
  element: HTMLElement,
  opts: { readonly background?: string; readonly scale?: number } = {},
): Promise<Uint8Array> {
  await awaitImages(element);
  const canvas = await rasterize(element, {
    backgroundColor: opts.background ?? "#ffffff",
    scale: opts.scale ?? 2,
    useCORS: true,
    logging: false,
  });
  const doc = new JsPdf({ unit: "pt", format: "letter", orientation: "portrait" });
  const availableWidth = PAGE.width - MARGIN * 2;
  const availableHeight = PAGE.height - MARGIN * 2;
  const ratio = availableWidth / Math.max(1, canvas.width);
  const sliceMaxPixels = Math.max(1, Math.floor(availableHeight / ratio));
  let offset = 0;
  let first = true;
  while (offset < canvas.height) {
    const sliceHeight = Math.min(sliceMaxPixels, canvas.height - offset);
    const slice = document.createElement("canvas");
    slice.width = canvas.width;
    slice.height = sliceHeight;
    const context = slice.getContext("2d");
    if (!context) throw new Error("PDF raster canvas is unavailable");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, slice.width, slice.height);
    context.drawImage(
      canvas,
      0,
      offset,
      canvas.width,
      sliceHeight,
      0,
      0,
      canvas.width,
      sliceHeight,
    );
    if (!first) doc.addPage();
    doc.addImage(slice, "JPEG", MARGIN, MARGIN, availableWidth, sliceHeight * ratio);
    first = false;
    offset += sliceHeight;
  }
  return new Uint8Array(doc.output("arraybuffer"));
}
