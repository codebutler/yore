// Renderer-neutral contract for Viewer's pdf.js-owned page and thumbnail
// surfaces. The concrete DOM, canvas, observers, text layers, and highlights
// remain private to sdk/platform/renderer/dom/vendors/pdfjs.ts.

/** Thumbnails render at this CSS width, px. */
export const PDF_THUMB_WIDTH = 116;

type Dispose = () => void;

export interface PdfPageDims {
  readonly width: number;
  readonly height: number;
}

export type PdfPageSlotState = "" | "rendering" | "rendered";

export interface PdfViewerSurface {
  devicePixelRatio(): number;
  containerClientSize(): { width: number; height: number };
  scrollToTop(): void;
  onScroll(cb: () => void): Dispose;
  onContainerResize(cb: () => void): Dispose;

  buildPageSlots(numPages: number, onIntersect: (idx: number) => void): void;
  observeAllPageSlots(): void;
  hasPageSlot(idx: number): boolean;
  pageSlotState(idx: number): PdfPageSlotState;
  setPageSlotState(idx: number, state: PdfPageSlotState): void;
  renderedPageIndices(): number[];
  sizeSlot(idx: number, widthPx: number, heightPx: number): void;
  clearAllSlots(): void;
  scrollSlotIntoView(idx: number, behavior: "smooth" | "auto"): void;
  forEachVisibleSlot(cb: (idx: number) => void): void;
  nearestSlotToCenter(): number | null;

  startPageCanvasRender(
    idx: number,
    page: unknown,
    viewport: PdfPageDims,
    dpr: number,
  ): { promise: Promise<void>; cancel(): void };
  createPageTextLayerContainer(idx: number, viewport: PdfPageDims, scale: number): void;
  renderPageTextLayer(idx: number, textContent: unknown, viewport: PdfPageDims): Promise<void>;
  commitPageRender(idx: number): void;
  disconnectObservers(): void;

  buildThumbs(
    baseDims: { w: number; h: number }[],
    onIntersect: (idx: number) => void,
    onClick: (idx: number) => void,
  ): void;
  hasThumb(idx: number): boolean;
  thumbState(idx: number): string;
  setThumbState(idx: number, state: string): void;
  renderThumbCanvas(idx: number, page: unknown, viewport: PdfPageDims, dpr: number): Promise<void>;
  setActiveThumb(idx: number): void;

  clearAllHighlights(): void;
  applyHighlights(
    idx: number,
    query: string,
    currentOcc: number | null,
    findMatches: (haystack: string, needle: string) => number[],
  ): void;
  scrollCurrentHighlightIntoView(idx: number): void;
}
