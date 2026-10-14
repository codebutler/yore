import { expect, test } from "bun:test";
import { richTableGrid } from "./rich-table-grid.ts";

test("a cell held from the row above pushes the next row's cells along", () => {
  const grid = richTableGrid([[{ rowspan: "2" }, {}], [{}], [{ colspan: "2" }]]);
  expect(grid.cells).toEqual([
    { column: 0, colSpan: 1, rowSpan: 2 },
    { column: 1, colSpan: 1, rowSpan: 1 },
    { column: 1, colSpan: 1, rowSpan: 1 },
    { column: 0, colSpan: 2, rowSpan: 1 },
  ]);
  expect(grid.columns).toBe(2);
});

test("rowspan 0 reaches the last row; spans clamp to HTML's limits", () => {
  const rows = [[{ rowspan: "0" }, {}], [{}], [{}]];
  expect(richTableGrid(rows).cells[0].rowSpan).toBe(3);
  expect(richTableGrid([[{ rowspan: "99" }]]).cells[0].rowSpan).toBe(1);
  expect(richTableGrid([[{ colspan: "5000" }]]).columns).toBe(1000);
  expect(richTableGrid([[{ colspan: "x" }, { colspan: "-3" }]]).cells).toEqual([
    { column: 0, colSpan: 1, rowSpan: 1 },
    { column: 1, colSpan: 1, rowSpan: 1 },
  ]);
});

test("a hostile table costs its column spans, not its area", () => {
  const row = Array.from({ length: 200 }, () => ({ colspan: "1000", rowspan: "65534" }));
  const start = performance.now();
  const grid = richTableGrid(Array.from({ length: 200 }, (_, index) => (index ? [{}] : row)));
  // Every column is held to the last row, so each later row's cell lands after them.
  expect(grid.columns).toBe(200_001);
  expect(performance.now() - start).toBeLessThan(2000);
});
