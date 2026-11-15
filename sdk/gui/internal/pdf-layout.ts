// The PDF viewer's geometry, pure: where each page sits in the column at a
// scale, the scale a fit comes to, which page is at the middle of the view
// and which pages are near enough to it to draw. PdfPages
// (widgets/pdf-pages.ts) lays itself out with it; no
// renderer measures anything for them.

/** A page's size at 100% (PdfDocument.pageSizes). */
export interface PageSize {
  readonly width: number;
  readonly height: number;
}

/** How a zoom fits the pages to the view: a page's width, or the whole page. */
export type PdfFit = "width" | "page";

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 10;
/** Space around the column of pages and between them, px. */
export const PAGES_PADDING = 16;
export const PAGES_GAP = 14;
/** What a fit leaves free across the view, px. */
const FIT_PAD = 24;

/** Where the pages of a column are, top to bottom. */
export interface ColumnLayout {
  /** Each page's top, from the top of the scrolled content. */
  readonly tops: readonly number[];
  /** Each page's height. */
  readonly heights: readonly number[];
}

export function clampScale(scale: number): number {
  if (Number.isNaN(scale)) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** A page's size at `scale`, in whole pixels (a page surface's box). */
export function scaledSize(size: PageSize, scale: number): PageSize {
  return { width: Math.round(size.width * scale), height: Math.round(size.height * scale) };
}

/** The tops of `heights` stacked with `gap` between them below `padding`. */
export function stack(heights: readonly number[], gap: number, padding: number): ColumnLayout {
  const tops: number[] = [];
  let at = padding;
  for (const height of heights) {
    tops.push(at);
    at += height + gap;
  }
  return { tops, heights };
}

/** The pages of a document at `scale`, laid out as PdfPages lays them. */
export function layoutPages(sizes: readonly PageSize[], scale: number): ColumnLayout {
  return stack(
    sizes.map((size) => scaledSize(size, scale).height),
    PAGES_GAP,
    PAGES_PADDING,
  );
}

/** The scale at which `page` fits a view `width` × `height` pixels. */
export function fitScale(mode: PdfFit, page: PageSize, width: number, height: number): number {
  let scale = (width - FIT_PAD) / page.width;
  if (mode === "page") scale = Math.min(scale, (height - FIT_PAD) / page.height);
  return clampScale(scale);
}

/** The page whose middle is nearest the middle of a view scrolled to
 *  `scrollTop`, `viewHeight` high (0 with no pages). */
export function pageAtCenter(layout: ColumnLayout, scrollTop: number, viewHeight: number): number {
  const mid = scrollTop + viewHeight / 2;
  const bottom = scrollTop + viewHeight;
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < layout.tops.length; i++) {
    const top = requiredItem(layout.tops, i);
    const distance = Math.abs(top + requiredItem(layout.heights, i) / 2 - mid);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
    if (top > bottom) break;
  }
  return best;
}

/** The pages that come within `margin` pixels of a view scrolled to
 *  `scrollTop`, `viewHeight` high: `[first, last]`, or null when none do. */
export function pagesNear(
  layout: ColumnLayout,
  scrollTop: number,
  viewHeight: number,
  margin: number,
): readonly [number, number] | null {
  const from = scrollTop - margin;
  const to = scrollTop + viewHeight + margin;
  let first = -1;
  let last = -1;
  for (let i = 0; i < layout.tops.length; i++) {
    const top = requiredItem(layout.tops, i);
    if (top > to) break;
    if (top + requiredItem(layout.heights, i) < from) continue;
    if (first < 0) first = i;
    last = i;
  }
  return first < 0 ? null : [first, last];
}
import { requiredItem } from "../../std/array.ts";
