// A document's pages, drawn by the Skia renderer: the one way a native
// desktop makes a PDF, whether it is saved or printed. A rich document, a
// widget's print, a text or a sheet says how it draws (`PagedPicture`); this
// cuts it into pages and draws each. Text stays text, to be selected and
// searched, and shapes stay shapes; a kit that writes no PDF (CanvasKit, or a
// library built without it) is refused, unless pictures of the pages will do
// (`pictures`: a rich document on the browser's Skia desktop).

import type { PrintOptions } from "./types.ts";
import type { SkiaApi, SkiaCanvas, SkiaPdfFile, SkiaPicture } from "./skia-api.ts";
import { encodePixels } from "../pixel-encoding.ts";
import type { CanvasPixels } from "./canvas-values-contract.ts";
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
  const spans = pageSpans(picture, options.page);
  if (!kit.MakePdf && options.pictures) return picturedPages(kit, picture, spans, options);
  return writtenPages(kit, makePdf(kit, options.title), picture, spans, options);
}

/** Where `picture` is cut into pages. */
function pageSpans(picture: PagedPicture, page: PdfPageSetup | undefined): PageSpan[] {
  const slices = pdfPageSlices(
    Math.max(1, Math.ceil(picture.width * SCALE)),
    Math.ceil(picture.height * SCALE),
    page,
    (picture.unbreakable ?? []).map(({ top, bottom }) => ({
      top: top * SCALE,
      bottom: bottom * SCALE,
    })),
    (picture.breaks ?? []).map((at) => Math.round(at * SCALE)),
  );
  return slices.map(({ top, height }) => ({
    top: top / SCALE,
    bottom: (top + Math.max(1, height)) / SCALE,
  }));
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
      // (By the host: the browser's kit is built without a JPEG encoder.)
      const jpeg = await encodePixels(pixelsOf(kit, canvas, width, height), {
        type: "image/jpeg",
        quality: 0.92,
      });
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

/** What a page is drawn with: a recording of it, its text kept as text. */
async function recordedPage(
  kit: SkiaApi,
  picture: PagedPicture,
  visible: PageSpan,
  options: DocumentPagesOptions,
): Promise<SkiaPicture> {
  const { PictureRecorder } = kit;
  if (!PictureRecorder) throw new Error("PDF export needs a picture recorder");
  // A page may be drawn more than once before it is whole.
  const drawn: { page: SkiaPicture | null } = { page: null };
  try {
    await drawnWhole(picture, visible, options, () => {
      drawn.page?.delete();
      drawn.page = null;
      const recorder = new PictureRecorder();
      try {
        recorder.keepText?.();
        const recording = recorder.beginRecording(
          kit.LTRBRect(0, visible.top, picture.width, visible.bottom),
        );
        picture.draw(recording, visible);
        drawn.page = recorder.finishRecordingAsPicture();
      } finally {
        recorder.delete();
      }
    });
  } catch (error) {
    drawn.page?.delete();
    throw error;
  }
  if (!drawn.page) throw new Error("A page of the document was not drawn");
  return drawn.page;
}

interface PageLayout {
  readonly width: number;
  readonly links: readonly PageLink[];
  readonly paper: ReturnType<typeof pageGeometry>;
}

const layoutOf = (picture: PagedPicture, options: DocumentPagesOptions): PageLayout => ({
  width: picture.width,
  links: picture.links ?? [],
  paper: pageGeometry(options.page),
});

/** Draws a page of the document on `canvas`, whose units are points and whose
 *  corner is the paper's. */
function placePage(
  kit: SkiaApi,
  canvas: SkiaCanvas,
  { width, paper }: PageLayout,
  visible: PageSpan,
  page: SkiaPicture,
) {
  const scale = (paper.width - paper.margin * 2) / Math.max(1, width);
  canvas.translate(paper.margin, paper.margin);
  canvas.scale(scale, scale);
  canvas.translate(0, -visible.top);
  canvas.clipRect(kit.LTRBRect(0, visible.top, width, visible.bottom), kit.ClipOp.Intersect, false);
  canvas.drawPicture?.(page);
}

function writePage(
  kit: SkiaApi,
  file: SkiaPdfFile,
  layout: PageLayout,
  visible: PageSpan,
  page: SkiaPicture,
) {
  placePage(kit, file.beginPage(layout.paper.width, layout.paper.height), layout, visible, page);
  for (const { href, rects } of layout.links)
    for (const { left, right, top, bottom } of rects)
      // Where on the page it starts: a line belongs to one page.
      if (top >= visible.top && top < visible.bottom)
        file.link(kit.LTRBRect(left, top, right, bottom), href);
  file.endPage();
}

async function writtenPages(
  kit: SkiaApi,
  file: SkiaPdfFile,
  picture: PagedPicture,
  spans: readonly PageSpan[],
  options: DocumentPagesOptions,
): Promise<Uint8Array> {
  const layout = layoutOf(picture, options);
  try {
    for (const visible of spans) {
      await nextTask();
      const page = await recordedPage(kit, picture, visible, options);
      try {
        writePage(kit, file, layout, visible, page);
      } finally {
        page.delete();
      }
    }
    return file.finish();
  } finally {
    file.delete();
  }
}

/** A document laid out for one kind of page, whole and of itself: what it was
 *  made of may change or go. */
export interface DocumentPages {
  readonly count: number;
  /** A page's size, points. */
  readonly width: number;
  readonly height: number;
  /** Page `index` (from 0), `width` px wide. */
  picture(index: number, width: number): CanvasPixels;
  /** A PDF of the pages `wanted` (from 0, in order), or of all. */
  pdf(wanted?: (index: number) => boolean): Promise<Uint8Array>;
  /** Lets go of it. A PDF being made fails. */
  release(): void;
}

/** Prints what `layOut` lays out for a page. */
export type PrintDocument = (
  layOut: (page: PdfPageSetup) => Promise<DocumentPages>,
  options: PrintOptions,
) => Promise<void>;

/** The pages of `picture`, to be looked at and then written. */
export async function pagesOfPicture(
  kit: SkiaApi,
  picture: PagedPicture,
  options: DocumentPagesOptions = {},
): Promise<DocumentPages> {
  const layout = layoutOf(picture, options);
  const { paper } = layout;
  const pages: { readonly visible: PageSpan; readonly page: SkiaPicture }[] = [];
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    for (const { page } of pages) page.delete();
  };
  try {
    for (const visible of pageSpans(picture, options.page)) {
      await nextTask();
      pages.push({ visible, page: await recordedPage(kit, picture, visible, options) });
    }
  } catch (error) {
    release();
    throw error;
  }
  const check = () => {
    if (released) throw new Error("The document's pages are gone");
  };
  return {
    count: pages.length,
    width: paper.width,
    height: paper.height,
    picture(index, across) {
      check();
      const at = pages[index];
      if (!at) throw new Error(`The document has no page ${String(index + 1)}`);
      const width = Math.max(1, Math.round(across));
      const scale = width / paper.width;
      const height = Math.max(1, Math.round(paper.height * scale));
      const surface = kit.MakeSurface(width, height);
      if (!surface) throw new Error("There is nothing to draw a page on");
      try {
        const canvas = surface.getCanvas();
        canvas.clear(kit.WHITE);
        canvas.scale(scale, scale);
        placePage(kit, canvas, layout, at.visible, at.page);
        surface.flush();
        return pixelsOf(kit, canvas, width, height);
      } finally {
        surface.dispose();
      }
    },
    async pdf(wanted = () => true) {
      check();
      const file = makePdf(kit, options.title);
      try {
        for (const [index, { visible, page }] of pages.entries()) {
          if (!wanted(index)) continue;
          await nextTask();
          check();
          writePage(kit, file, layout, visible, page);
        }
        return file.finish();
      } finally {
        file.delete();
      }
    },
    release,
  };
}

function pixelsOf(kit: SkiaApi, canvas: SkiaCanvas, width: number, height: number): CanvasPixels {
  const pixels = canvas.readPixels(0, 0, {
    width,
    height,
    colorType: kit.ColorType.RGBA_8888,
    alphaType: kit.AlphaType.Unpremul,
    colorSpace: kit.ColorSpace.SRGB,
  });
  if (!(pixels instanceof Uint8Array)) throw new Error("A page could not be read");
  return { width, height, data: new Uint8ClampedArray(pixels) };
}
