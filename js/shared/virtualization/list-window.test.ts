import { test, expect } from "bun:test";
import { computeListWindow, computeGridWindow, shouldPinTail, computeGridColumns, computeGridSpans } from "./list-window.ts";

// ── Grid auto-fill columns + row spans ───────────────────────────────────────
test("computeGridColumns: auto-fill count from inner width + gap", () => {
  // 80px cells, 8px gap, 360px inner → floor((360+8)/(80+8)) = floor(368/88) = 4.
  expect(computeGridColumns(360, 80, 8)).toBe(4);
  expect(computeGridColumns(0, 80, 8)).toBe(1); // degenerate → at least 1
  expect(computeGridColumns(360, 0, 8)).toBe(1); // div-by-zero guard
});

test("computeGridSpans: whole rows above/below the live window + total rows", () => {
  // 26 items, 4 columns → 7 total rows. Window [8,16) → rows 2..4 live.
  const s = computeGridSpans(8, 16, 26, 4);
  expect(s.totalRows).toBe(7);
  expect(s.rowsBefore).toBe(2); // floor(8/4)
  expect(s.rowsAfter).toBe(3); // 7 - ceil(16/4)=4
  // Full window → no spacers.
  expect(computeGridSpans(0, 26, 26, 4)).toEqual({ rowsBefore: 0, rowsAfter: 0, totalRows: 7 });
});

// ── List (1D) ────────────────────────────────────────────────────────────────
test("list: top of a long list renders the visible rows + overscan", () => {
  // 20px rows, 100px viewport → 5 rows visible (0..4); overscan 2 → end 7.
  const w = computeListWindow({ scrollTop: 0, viewportHeight: 100, itemHeight: 20, count: 1000 });
  expect(w).toEqual({ startIndex: 0, endIndex: 7, offsetY: 0, totalHeight: 20000 });
});

test("list: overscan 0 renders exactly the in-view rows", () => {
  const w = computeListWindow({ scrollTop: 0, viewportHeight: 100, itemHeight: 20, count: 1000, overscan: 0 });
  expect(w).toEqual({ startIndex: 0, endIndex: 5, offsetY: 0, totalHeight: 20000 });
});

test("list: scrolled into the middle offsets the rendered block", () => {
  // scrollTop 400 = row 20; viewport 100 → rows 20..24; overscan 0.
  const w = computeListWindow({ scrollTop: 400, viewportHeight: 100, itemHeight: 20, count: 1000, overscan: 0 });
  expect(w).toEqual({ startIndex: 20, endIndex: 25, offsetY: 400, totalHeight: 20000 });
});

test("list: end is clamped to count; offsetY tracks startIndex", () => {
  const w = computeListWindow({ scrollTop: 19960, viewportHeight: 100, itemHeight: 20, count: 1000, overscan: 0 });
  expect(w.endIndex).toBe(1000); // never past the last item
  expect(w.startIndex).toBe(998);
  expect(w.offsetY).toBe(19960);
});

test("list: empty / degenerate inputs render nothing safely", () => {
  expect(computeListWindow({ scrollTop: 0, viewportHeight: 100, itemHeight: 20, count: 0 }))
    .toEqual({ startIndex: 0, endIndex: 0, offsetY: 0, totalHeight: 0 });
  expect(computeListWindow({ scrollTop: 0, viewportHeight: 100, itemHeight: 0, count: 10 }).endIndex).toBe(0);
});

// ── Grid (2D) ────────────────────────────────────────────────────────────────
test("grid: columns derive from containerWidth / cellWidth; renders whole rows", () => {
  // 80px cells, 400px wide → 5 cols; 100 items → 20 rows; viewport 240 → rows 0..2.
  const w = computeGridWindow({
    scrollTop: 0, viewportHeight: 240, cellWidth: 80, cellHeight: 80, containerWidth: 400, count: 100, overscan: 0,
  });
  expect(w).toEqual({ startIndex: 0, endIndex: 15, offsetY: 0, totalHeight: 1600, columns: 5 });
});

test("grid: scrolled into the middle row-aligns the window", () => {
  // scrollTop 800 = row 10; viewport 240 → rows 10..12; 5 cols.
  const w = computeGridWindow({
    scrollTop: 800, viewportHeight: 240, cellWidth: 80, cellHeight: 80, containerWidth: 400, count: 100, overscan: 0,
  });
  expect(w).toEqual({ startIndex: 50, endIndex: 65, offsetY: 800, totalHeight: 1600, columns: 5 });
});

test("grid: at least one column even if the container is narrower than a cell", () => {
  const w = computeGridWindow({
    scrollTop: 0, viewportHeight: 100, cellWidth: 80, cellHeight: 80, containerWidth: 40, count: 10, overscan: 0,
  });
  expect(w.columns).toBe(1);
  expect(w.totalHeight).toBe(800); // 10 rows of 1 col
});

test("grid: end clamps to count on a partial last row", () => {
  // 5 cols, 12 items → 3 rows (last row has 2). Scroll to the bottom.
  const w = computeGridWindow({
    scrollTop: 160, viewportHeight: 100, cellWidth: 80, cellHeight: 80, containerWidth: 400, count: 12, overscan: 0,
  });
  expect(w.endIndex).toBe(12); // not 15
});

// ── Tail pin ──────────────────────────────────────────────────────────────────
test("shouldPinTail: true at the bottom, false when scrolled up", () => {
  expect(shouldPinTail({ scrollTop: 800, viewportHeight: 200, totalHeight: 1000 })).toBe(true);
  expect(shouldPinTail({ scrollTop: 500, viewportHeight: 200, totalHeight: 1000 })).toBe(false);
  // within the default 2px slack still counts as bottom
  expect(shouldPinTail({ scrollTop: 799, viewportHeight: 200, totalHeight: 1000 })).toBe(true);
});
