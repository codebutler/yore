// The DOM realization of `pdf-page` (renderer/pdf-page-contract.ts): one page
// of an open document at a scale. Like the Skia realization
// (skia-pdf-pages.ts) it asks the host engine (`pdfEngine()`) for the page's
// pixels (drawn off this thread) and its text runs. The pixels go into a
// canvas through an ImageBitmap; the runs become a layer of transparent text
// over it, which the browser selects and copies; Find's ranges are boxes
// painted into a canvas between the two from the same runs (pdf-text-geometry.ts), so where a
// match is marked, and where the current one is reported, is what Skia says.
// Which pages are drawn, when, how they are laid out, zoom, fit and Find are
// the shared viewer's (sdk/gui PdfPages and app-owned previews).

import { pdfEngine, type PdfTextRun } from "../../pdf.ts";
import type { CanvasPixels } from "../canvas-values-contract.ts";
import {
  PDF_PAGE_DEFAULT,
  type PdfHighlightPlacement,
  type PdfPageState,
} from "../pdf-page-contract.ts";
import { boxBounds, rangeBoxes, type TextBox } from "../pdf-text-geometry.ts";
import { onThemeChange } from "./terminal-theme.ts";

/** The canvas backing scale is capped to bound memory. */
const MAX_DPR = 2;

/** The font the text layer lays its runs out in: each run is then scaled to
 *  the width PDFium measured, so its glyphs land near the page's. */
const TEXT_FONT = "sans-serif";

// Selection colours the text layer's spans cannot carry inline, and its
// line breaks made selectable (the base sheet makes chrome unselectable, and
// a break a selection skips copies two lines as one). Adopted once per root
// (a window body's shadow root) by the first page that lays its text out
// there.
const TEXT_LAYER_CSS = `
.yore-pdf-text ::selection { background: rgb(var(--c-accent) / 0.3); }
.yore-pdf-text br { user-select: text; -webkit-user-select: text; }
.yore-pdf-text br::selection { background: transparent; }
`;

let textLayerSheet: CSSStyleSheet | null = null;
const textLayerRoots = new WeakSet<Node>();

function adoptTextLayerCss(host: HTMLElement): void {
  const root = host.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return;
  if (textLayerRoots.has(root)) return;
  textLayerRoots.add(root);
  if (!textLayerSheet) {
    textLayerSheet = new CSSStyleSheet();
    textLayerSheet.replaceSync(TEXT_LAYER_CSS);
  }
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, textLayerSheet];
}

export interface PdfPageSurface {
  update(state: PdfPageState): void;
  dispose(): void;
}

export interface PdfPageSurfaceEvents {
  /** Where the current highlight came out (after a draw or a highlight change). */
  highlight(placement: PdfHighlightPlacement): void;
}

let measuring: OffscreenCanvasRenderingContext2D | null = null;

/** How wide `text` lays out in the text layer's font at `size` pixels. */
function measure(text: string, size: number): number {
  measuring ??= new OffscreenCanvas(1, 1).getContext("2d");
  if (!measuring) return 0;
  measuring.font = `${String(size)}px ${TEXT_FONT}`;
  return measuring.measureText(text).width;
}

/** Shows `pixels` in a new canvas sized `width` × `height` CSS pixels. */
async function pixelCanvas(
  doc: Document,
  pixels: CanvasPixels,
  width: number,
  height: number,
): Promise<HTMLCanvasElement> {
  const canvas = doc.createElement("canvas");
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  canvas.style.cssText = `display:block;position:absolute;left:0;top:0;width:${String(width)}px;height:${String(height)}px;`;
  const image = new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height);
  // An ImageBitmap hands the pixels over without a main-thread upload of
  // its own (putImageData's GPU work stalled the page in #859).
  const bitmap = await createImageBitmap(image);
  const renderer = canvas.getContext("bitmaprenderer");
  if (renderer) renderer.transferFromImageBitmap(bitmap);
  else {
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    bitmap.close();
  }
  return canvas;
}

/** The page's text as transparent spans over it, one per run, in order (a
 *  `<br>` after each run that ends a line, so a copy breaks lines there). */
function textLayer(doc: Document, runs: readonly PdfTextRun[], scale: number): HTMLElement {
  const layer = doc.createElement("div");
  layer.className = "yore-pdf-text";
  layer.style.cssText =
    "position:absolute;inset:0;overflow:clip;line-height:1;z-index:2;" +
    "user-select:text;-webkit-user-select:text;";
  for (const run of runs) {
    if (!run.text) continue;
    const size = run.height * scale;
    const span = doc.createElement("span");
    span.textContent = run.text;
    const natural = measure(run.text, size);
    const stretch = natural > 0 ? (run.width * scale) / natural : 1;
    span.style.cssText =
      `position:absolute;left:${String(run.left * scale)}px;top:${String(run.top * scale)}px;` +
      `font:${String(size)}px/1 ${TEXT_FONT};white-space:pre;color:transparent;` +
      "transform-origin:0 0;cursor:var(--cursor-text);" +
      "user-select:text;-webkit-user-select:text;" +
      `transform:rotate(${String(run.angle ?? 0)}rad) scaleX(${String(stretch)});`;
    layer.append(span);
    if (run.eol) layer.append(doc.createElement("br"));
  }
  return layer;
}

/** Paints Find's `boxes` (page CSS pixels) into `canvas`, a layer over the
 *  page as large as it. The marks are pixels, not elements: the desktop
 *  compositor draws a window's canvases over the rest of its content
 *  (`paintDescendantCanvases`), so an element mark between the page canvas
 *  and the text layer would be covered by the page; a second canvas after
 *  it is drawn after it. The accent is read when the marks are painted, and
 *  they are painted again when the theme or accent changes. */
function paintMarks(
  canvas: HTMLCanvasElement,
  boxes: readonly { box: TextBox; current: boolean }[],
  width: number,
  height: number,
  ratio: number,
): void {
  const pixelWidth = Math.max(1, Math.round(width * ratio));
  const pixelHeight = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  canvas.style.width = `${String(width)}px`;
  canvas.style.height = `${String(height)}px`;
  const g = canvas.getContext("2d");
  if (!g) return;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, canvas.width, canvas.height);
  if (!boxes.length) return;
  const accent = getComputedStyle(canvas).getPropertyValue("--c-accent").trim() || "0 0 0";
  for (const { box, current } of boxes) {
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.translate(box.left, box.top);
    g.rotate(box.angle);
    g.fillStyle = `rgb(${accent} / ${current ? "0.65" : "0.35"})`;
    g.beginPath();
    g.roundRect(0, 0, box.width, box.height, 2);
    g.fill();
  }
}

/** A `pdf-page` realized in `host` (its element, sized by layout). */
export function createPdfPageSurface(
  host: HTMLElement,
  initial: PdfPageState,
  events: PdfPageSurfaceEvents,
): PdfPageSurface {
  const doc = host.ownerDocument;
  let state: PdfPageState = PDF_PAGE_DEFAULT;
  let token = 0;
  let runs: readonly PdfTextRun[] | null = null;
  const marks = doc.createElement("canvas");
  marks.style.cssText =
    "display:block;position:absolute;left:0;top:0;pointer-events:none;z-index:1;";
  // The page's size in CSS pixels and the backing ratio, for the marks.
  let size = { width: 0, height: 0, ratio: 1 };
  let disposed = false;

  function clear(): void {
    token++;
    runs = null;
    host.replaceChildren();
  }

  async function draw(): Promise<void> {
    // The page shown stays until the new one is ready (a zoom redraws it),
    // but its text and marks no longer fit.
    const own = ++token;
    runs = null;
    marks.remove();
    const { document: id, page, scale, text } = state;
    if (id === null) {
      host.replaceChildren();
      return;
    }
    const engine = pdfEngine();
    const ratio = Math.min(MAX_DPR, globalThis.devicePixelRatio || 1);
    try {
      const [pixels, pageRuns] = await Promise.all([
        engine.rasterize(id, page, scale * ratio),
        text ? engine.textRuns(id, page) : Promise.resolve(null),
      ]);
      if (own !== token) return;
      const canvas = await pixelCanvas(doc, pixels, pixels.width / ratio, pixels.height / ratio);
      if (own !== token) return;
      if (!pageRuns) {
        host.replaceChildren(canvas);
        return;
      }
      adoptTextLayerCss(host);
      size = { width: pixels.width / ratio, height: pixels.height / ratio, ratio };
      host.replaceChildren(canvas, marks, textLayer(doc, pageRuns, scale));
      runs = pageRuns;
      applyHighlights();
    } catch (error) {
      if (own === token) console.warn("[pdf] page", page, error);
    }
  }

  function applyHighlights(): void {
    const pageRuns = runs;
    if (!pageRuns) return;
    const { highlights, current, scale } = state;
    let currentBoxes: TextBox[] = [];
    const painted: { box: TextBox; current: boolean }[] = [];
    highlights.forEach((range, index) => {
      const boxes = rangeBoxes(pageRuns, range, scale);
      if (index === current) currentBoxes = boxes;
      for (const box of boxes) painted.push({ box, current: index === current });
    });
    paintMarks(marks, painted, size.width, size.height, size.ratio);
    if (!currentBoxes.length) return;
    const bounds = currentBoxes.map(boxBounds);
    const top = Math.min(...bounds.map((b) => b.top));
    const bottom = Math.max(...bounds.map((b) => b.bottom));
    events.highlight({ top, height: bottom - top });
  }

  function update(next: PdfPageState): void {
    if (disposed) return;
    const last = state;
    state = next;
    if (
      next.document !== last.document ||
      next.page !== last.page ||
      next.scale !== last.scale ||
      next.text !== last.text
    ) {
      void draw();
      return;
    }
    if (
      next.highlights !== last.highlights ||
      next.current !== last.current ||
      next.reveal !== last.reveal
    )
      applyHighlights();
  }

  // Pixels do not follow the accent variable as an element's colour would.
  const unwatchTheme = onThemeChange(applyHighlights);

  update(initial);

  return {
    update,
    dispose() {
      if (disposed) return;
      clear();
      unwatchTheme();
      disposed = true;
    },
  };
}
