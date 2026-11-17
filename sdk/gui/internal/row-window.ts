// Row windowing shared by the collection widgets that realize rows from a
// model (DataTable, Tree, Table's batched body): past WINDOW_ROWS rows only
// the rows near the viewport exist, between two spacers that keep the scroll
// extent (#1994). ListView's own windowing predates this and keeps its frames.
// Pure and headless: the widgets own scroll state, this only does the math.

import { flagLog } from "../../platform/perf-debug.ts";

/** Above this many rows a collection realizes only a window of them
 *  (ListView's `AUTO_VIRTUAL_ROWS`): smaller ones stay exactly as they were. */
export const WINDOW_ROWS = 400;
/** Rows realized past each edge of the viewport. */
export const WINDOW_OVERSCAN = 8;
/** Rows assumed visible before the viewport has been measured. */
const UNMEASURED_ROWS = 12;

/** `localStorage["yore.toolkit.windowDebug"]="1"` logs each window change. */
export const WINDOW_DEBUG = "yore.toolkit.windowDebug";
export const windowDebug = (...values: unknown[]) => {
  flagLog(WINDOW_DEBUG, "toolkit-window", ...values);
};

/** The realized rows: `[start, end)`. */
export interface RowWindow {
  readonly start: number;
  readonly end: number;
}

/** The window over `count` rows of one height, `offset` pixels of the
 *  scrolled content above the first row (a sticky header). */
export function uniformWindow(
  count: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  offset = 0,
  overscan = { before: WINDOW_OVERSCAN, after: WINDOW_OVERSCAN },
): RowWindow {
  // Fixed tile tracks may be smaller than one CSS pixel. Rounding the pitch
  // up selects the wrong model rows and leaves part of the viewport empty.
  const height = Number.isFinite(rowHeight) && rowHeight > 0 ? rowHeight : 1;
  const first = Math.min(count, Math.floor(Math.max(0, scrollTop - offset) / height));
  const visible = Math.max(1, Math.ceil((viewportHeight || height * UNMEASURED_ROWS) / height));
  return {
    start: Math.max(0, first - overscan.before),
    end: Math.min(count, first + visible + overscan.after),
  };
}

/** The window over rows whose tops are `offsets` (prefix sums, one more
 *  entry than rows: the last is the total). */
export function offsetWindow(
  offsets: readonly number[],
  scrollTop: number,
  viewportHeight: number,
  fallbackRowHeight: number,
): RowWindow {
  const count = offsets.length - 1;
  const first = rowAt(offsets, scrollTop);
  const last = rowAt(offsets, scrollTop + (viewportHeight || fallbackRowHeight * UNMEASURED_ROWS));
  return {
    start: Math.max(0, first - WINDOW_OVERSCAN),
    end: Math.min(count, last + 1 + WINDOW_OVERSCAN),
  };
}

/** The row under `y` in prefix-sum `offsets` (the last row past the end). */
export function rowAt(offsets: readonly number[], y: number): number {
  const count = offsets.length - 1;
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (requiredItem(offsets, mid + 1) <= y) low = mid + 1;
    else high = mid;
  }
  return Math.min(low, Math.max(0, count - 1));
}

/** The scroll top that brings `[top, top + height)` into a viewport of
 *  `viewportHeight` whose first `inset` pixels are covered (a sticky header),
 *  scrolling as little as possible; `scrollTop` when it already shows. */
export function revealTop(
  scrollTop: number,
  viewportHeight: number,
  top: number,
  height: number,
  inset = 0,
): number {
  if (top < scrollTop + inset) return Math.max(0, top - inset);
  if (viewportHeight > 0 && top + height > scrollTop + viewportHeight)
    return Math.max(0, top + height - viewportHeight);
  return scrollTop;
}
import { requiredItem } from "../../std/array.ts";
