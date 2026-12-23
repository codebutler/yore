// A document's pages, drawn by the Skia renderer: the one way a native
// desktop makes a PDF, whether it is saved or printed. A rich document, a
// widget's print, a text or a sheet says how it draws (`PagedPicture`); this
// cuts it into pages and draws each. Text stays text, to be selected and
// searched, and shapes stay shapes; a kit that writes no PDF (CanvasKit, or a
// library built without it) is refused, unless pictures of the pages will do
// (`pictures`: a rich document on the browser's Skia desktop).

import type { SkiaApi, SkiaCanvas, SkiaPdfFile, SkiaPicture } from "./skia-api.ts";
import { encodePixels } from "../pixel-encoding.ts";
import {
  pageGeometry,
  pdfFromImagePages,
  pdfPageSlices,
  type PdfImagePage,
  type PdfPageSetup,
} from "./pdf-image-pages.ts";

/** A vertical span, CSS px from the document's top. */
export interface PageSpan {
  readonly top: number;
  readonly bottom: number;
}

/** A link's address and the boxes its text is drawn in, CSS px. */
export interface PageLink {
  readonly href: string;
  readonly rects: readonly (PageSpan & { readonly left: number; readonly right: number })[];
}

/** A document that draws itself, CSS px. It fills the page's width. */
export interface PagedPicture {
  readonly width: number;
  readonly height: number;
  /** Draws what `visible` reaches, the document's corner at (0, 0). */
  draw(canvas: SkiaCanvas, visible: PageSpan): void;
  /** Whether what `visible` reaches is all there; drawn again until it is. */
  ready?(visible: PageSpan): boolean;
  /** Spans a page does not end inside, where one fits on a page (a line). */
  readonly unbreakable?: readonly PageSpan[];
  /** Where a new page starts whatever fits (`pageBreakBefore`). */
  readonly breaks?: readonly number[];
  readonly links?: readonly PageLink[];
}

export interface DocumentPagesOptions {
  readonly page?: PdfPageSetup | undefined;
  readonly title?: string | undefined;
  /** Throws once the document is gone. */
  readonly check?: () => void;
  /** Runs one draw; a document whose geometry can be late waits here. */
  readonly drawing?: (draw: () => void) => Promise<void>;
  /** A kit that writes no PDF makes one of pictures of the pages. */
  readonly pictures?: boolean;
}

/** Pages are cut at half CSS px: 192 to the inch at the natural size. */
const SCALE = 2;
/** How long a page may wait for what it draws, ms. */
const READY_WAIT_MS = 5000;

/** A PDF to write pages to. */
export function makePdf(kit: SkiaApi, title = ""): SkiaPdfFile {
  if (!kit.MakePdf) throw new Error("PDF export is not available: this renderer writes no PDF");
  return kit.MakePdf(title);
}

/** One page is drawn per task, so a long document never holds the desktop
 *  for its whole length. */
export async function pdfOfPicture(
  kit: SkiaApi,
  picture: PagedPicture,
  options: DocumentPagesOptions = {},
): Promise<Uint8Array> {
  const width = Math.max(1, Math.ceil(picture.width * SCALE));
  const slices = pdfPageSlices(
    width,
    Math.ceil(picture.height * SCALE),
    options.page,
    (picture.unbreakable ?? []).map(({ top, bottom }) => ({
      top: top * SCALE,
      bottom: bottom * SCALE,
    })),
    (picture.breaks ?? []).map((at) => Math.round(at * SCALE)),
  );
  const spans = slices.map(({ top, height }) => ({
    top: top / SCALE,
    bottom: (top + Math.max(1, height)) / SCALE,
  }));
  if (!kit.MakePdf && options.pictures) return picturedPages(kit, picture, spans, options);
  return writtenPages(kit, makePdf(kit, options.title), picture, spans, options);
}

async function picturedPages(
  kit: SkiaApi,
  picture: PagedPicture,
  spans: readonly PageSpan[],
  options: DocumentPagesOptions,
): Promise<Uint8Array> {
  const width = Math.max(1, Math.ceil(picture.width * SCALE));
  const pages: PdfImagePage[] = [];
  for (const visible of spans) {
    await nextTask();
    const height = Math.max(1, Math.round((visible.bottom - visible.top) * SCALE));
    const surface = kit.MakeSurface(width, height);
    if (!surface) throw new Error("PDF export could not make a page to draw on");
    try {
      const canvas = surface.getCanvas();
      canvas.scale(SCALE, SCALE);
      canvas.translate(0, -visible.top);
      await drawnWhole(picture, visible, options, () => {
        canvas.clear(kit.WHITE);
        picture.draw(canvas, visible);
      });
      surface.flush();
      const pixels = canvas.readPixels(0, 0, {
        width,
        height,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      });
      if (!(pixels instanceof Uint8Array)) throw new Error("A page could not be read");
      // (By the host: the browser's kit is built without a JPEG encoder.)
      const jpeg = await encodePixels(
        { width, height, data: new Uint8ClampedArray(pixels) },
        { type: "image/jpeg", quality: 0.92 },
      );
      pages.push({ jpeg: new Uint8Array(await jpeg.arrayBuffer()), width, height });
    } finally {
      surface.dispose();
    }
  }
  return pdfFromImagePages(pages, options.page);
}

/** Draws `visible` with `draw` until all of it is there. */
async function drawnWhole(
  picture: PagedPicture,
  visible: PageSpan,
  { check = () => {}, drawing }: DocumentPagesOptions,
  draw: () => void,
) {
  const started = performance.now();
  for (;;) {
    check();
    if (drawing) await drawing(draw);
    else draw();
    if (picture.ready?.(visible) ?? true) return;
    if (performance.now() - started > READY_WAIT_MS)
      throw new Error("Part of the document could not be drawn for its PDF");
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function writtenPages(
  kit: SkiaApi,
  file: SkiaPdfFile,
  picture: PagedPicture,
  spans: readonly PageSpan[],
  options: DocumentPagesOptions,
): Promise<Uint8Array> {
  const { PictureRecorder } = kit;
  if (!PictureRecorder) throw new Error("PDF export needs a picture recorder");
  const paper = pageGeometry(options.page);
  const scale = (paper.width - paper.margin * 2) / Math.max(1, picture.width);
  try {
    for (const visible of spans) {
      await nextTask();
      const bounds = kit.LTRBRect(0, visible.top, picture.width, visible.bottom);
      // Recorded first: a page may be drawn more than once before it is whole.
      const drawn: { page: SkiaPicture | null } = { page: null };
      try {
        await drawnWhole(picture, visible, options, () => {
          drawn.page?.delete();
          drawn.page = null;
          const recorder = new PictureRecorder();
          try {
            recorder.keepText?.();
            const recording = recorder.beginRecording(bounds);
            picture.draw(recording, visible);
            drawn.page = recorder.finishRecordingAsPicture();
          } finally {
            recorder.delete();
          }
        });
        const canvas = file.beginPage(paper.width, paper.height);
        canvas.translate(paper.margin, paper.margin);
        canvas.scale(scale, scale);
        canvas.translate(0, -visible.top);
        canvas.clipRect(bounds, kit.ClipOp.Intersect, false);
        if (drawn.page) canvas.drawPicture?.(drawn.page);
        for (const { href, rects } of picture.links ?? [])
          for (const { left, right, top, bottom } of rects)
            // Where on the page it starts: a line belongs to one page.
            if (top >= visible.top && top < visible.bottom)
              file.link(kit.LTRBRect(left, top, right, bottom), href);
        file.endPage();
      } finally {
        drawn.page?.delete();
      }
    }
    return file.finish();
  } finally {
    file.delete();
  }
}
