// ListView windowing math — the PURE virtualization core (realm-agnostic, no
// DOM; headless-testable). Spec §Lessons #3: virtualization is a primitive, not an
// optimization — this is what replaces v1's document.createElement loops (Glyphs
// 2000 tiles, process lists). Given the scroll offset, viewport size, item/cell
// size, and item count, it returns the visible index range [startIndex,
// endIndex) plus the spacer geometry (offsetY for the rendered block, totalHeight
// for the scroll spacer). The ListView widget (host wiring) reads scrollTop off
// the realized container and renders only children in the returned range.
//
// Indices are half-open: render items.slice(startIndex, endIndex). `overscan`
// renders extra rows above/below the viewport so fast scrolls don't flash blank.

const DEFAULT_OVERSCAN = 2;

export interface ListWindow {
  startIndex: number; // inclusive
  endIndex: number; // exclusive
  offsetY: number; // translateY / padding-top for the rendered block
  totalHeight: number; // full scroll height (the spacer)
}
export interface GridWindow extends ListWindow {
  columns: number; // cells per row (derived from containerWidth / cellWidth)
}

export interface ListWindowParams {
  scrollTop: number;
  viewportHeight: number;
  itemHeight: number;
  count: number;
  overscan?: number;
}

// 1D vertical list of fixed-height rows.
export function computeListWindow(p: ListWindowParams): ListWindow {
  const overscan = p.overscan ?? DEFAULT_OVERSCAN;
  const itemHeight = p.itemHeight;
  const count = Math.max(0, p.count);
  // Degenerate inputs → render nothing safely (avoids div-by-zero / NaN).
  if (itemHeight <= 0 || count === 0) {
    return { startIndex: 0, endIndex: 0, offsetY: 0, totalHeight: Math.max(0, count) * Math.max(0, itemHeight) };
  }
  const totalHeight = count * itemHeight;
  const firstRow = Math.floor(p.scrollTop / itemHeight);
  // Last row with any pixel in view (viewportHeight==0 → just the first row).
  const lastRow = Math.floor((p.scrollTop + Math.max(0, p.viewportHeight) - 1) / itemHeight);
  const startIndex = Math.max(0, firstRow - overscan);
  const endIndex = Math.min(count, lastRow + overscan + 1);
  return { startIndex, endIndex, offsetY: startIndex * itemHeight, totalHeight };
}

export interface GridWindowParams {
  scrollTop: number;
  viewportHeight: number;
  cellWidth: number;
  cellHeight: number;
  containerWidth: number;
  count: number;
  overscan?: number;
}

// 2D grid of fixed-size cells; columns derive from containerWidth / cellWidth.
// startIndex/endIndex are whole-row aligned (we render full rows of cells).
export function computeGridWindow(p: GridWindowParams): GridWindow {
  const overscan = p.overscan ?? DEFAULT_OVERSCAN;
  const count = Math.max(0, p.count);
  if (p.cellWidth <= 0 || p.cellHeight <= 0 || count === 0) {
    return { startIndex: 0, endIndex: 0, offsetY: 0, totalHeight: 0, columns: 1 };
  }
  const columns = Math.max(1, Math.floor(p.containerWidth / p.cellWidth));
  const rows = Math.ceil(count / columns);
  const totalHeight = rows * p.cellHeight;
  const firstRow = Math.floor(p.scrollTop / p.cellHeight);
  const lastRow = Math.floor((p.scrollTop + Math.max(0, p.viewportHeight) - 1) / p.cellHeight);
  const startRow = Math.max(0, firstRow - overscan);
  const endRow = Math.min(rows - 1, lastRow + overscan);
  const startIndex = startRow * columns;
  const endIndex = Math.min(count, (endRow + 1) * columns);
  return { startIndex, endIndex, offsetY: startRow * p.cellHeight, totalHeight, columns };
}

// Auto-fill column count for a gap-separated grid: floor((innerWidth + gap) /
// (cellWidth + gap)), min 1 — matches the CSS `repeat(auto-fill, minmax(cell, …))`
// rule the grid lays out with, so the windowing row math agrees with the browser.
export function computeGridColumns(innerWidth: number, cellWidth: number, gap: number): number {
  if (cellWidth <= 0) return 1;
  return Math.max(1, Math.floor((innerWidth + gap) / (cellWidth + gap)));
}

// Row-span geometry for a windowed auto-fill grid: how many WHOLE rows sit above
// (rowsBefore) / below (rowsAfter) the live [startIndex, endIndex) window, plus
// the total row count — the widget reserves the off-window rows with full-row
// spacers so the scroll height stays accurate for large grids.
export interface GridSpans {
  rowsBefore: number;
  rowsAfter: number;
  totalRows: number;
}
export function computeGridSpans(startIndex: number, endIndex: number, count: number, columns: number): GridSpans {
  const cols = Math.max(1, columns);
  const startRow = Math.floor(startIndex / cols);
  const endRow = Math.ceil(endIndex / cols);
  const totalRows = Math.ceil(Math.max(0, count) / cols);
  return { rowsBefore: startRow, rowsAfter: Math.max(0, totalRows - endRow), totalRows };
}

export interface PinTailParams {
  scrollTop: number;
  viewportHeight: number;
  totalHeight: number;
  // Slack (px) for "close enough to the bottom" (sub-pixel scroll, momentum).
  threshold?: number;
}

// Is the scroll position currently at (or within `threshold` of) the bottom? The
// widget calls this BEFORE appending so `tail` only auto-scrolls when the user
// is pinned to the end (ChatLog / lobby feeds) — never yanking them down
// mid-scroll-up.
export function shouldPinTail(p: PinTailParams): boolean {
  const threshold = p.threshold ?? 2;
  return p.scrollTop + p.viewportHeight >= p.totalHeight - threshold;
}
