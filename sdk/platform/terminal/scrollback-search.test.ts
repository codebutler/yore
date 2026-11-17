import { itemAt } from "../../std/array.ts";
import { expect, test } from "bun:test";
import {
  findMatches,
  ScrollbackSearch,
  type SearchBuffer,
  type SearchCell,
  type SearchResult,
} from "./scrollback-search.ts";
const cell = (text: string, width = 1): SearchCell => ({
  getChars: () => text,
  getWidth: () => width,
});
function buffer(
  rows: { text?: string; cells?: SearchCell[]; wrapped?: boolean }[],
  cols = 8,
): SearchBuffer {
  return {
    length: rows.length,
    getLine: (row) => {
      const value = itemAt(rows, row);
      if (!value) return;
      const cells = value.cells ?? Array.from(value.text ?? "", (c) => cell(c));
      return { length: cols, isWrapped: !!value.wrapped, getCell: (col) => cells[col] ?? cell("") };
    },
  };
}
async function waitForResult(results: SearchResult[], matches: (result: SearchResult) => boolean) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (results.some(matches)) return;
    await Bun.sleep(10);
  }
}
test("searches all retained rows, case-insensitively and literally", async () => {
  const rows = buffer([{ text: "Foo [x]" }, { text: "old FOO" }, { text: "new" }]);
  expect(await findMatches(rows, 8, "foo")).toEqual([
    { row: 0, column: 0, length: 3 },
    { row: 1, column: 4, length: 3 },
  ]);
  expect(await findMatches(rows, 8, "[x]")).toEqual([{ row: 0, column: 4, length: 3 }]);
  expect(await findMatches(rows, 8, "missing")).toEqual([]);
  expect(await findMatches(rows, 8, "")).toEqual([]);
});
test("joins soft wraps but never joins hard newlines", async () => {
  const rows = buffer([{ text: "abcdefgh" }, { text: "XYZ", wrapped: true }, { text: "bar" }]);
  expect(await findMatches(rows, 8, "ghXYZ")).toEqual([{ row: 0, column: 6, length: 5 }]);
  expect(await findMatches(rows, 8, "XYZbar")).toEqual([]);
});
test("maps wide, combining and joined emoji text to cells, including NFC queries", async () => {
  const rows = buffer([
    { cells: [cell("界", 2), cell("", 0), cell("e\u0301"), cell("👩‍💻", 2), cell("", 0), cell("Z")] },
  ]);
  expect(await findMatches(rows, 8, "é👩‍💻Z")).toEqual([{ row: 0, column: 2, length: 4 }]);
  expect(await findMatches(rows, 8, "界")).toEqual([{ row: 0, column: 0, length: 2 }]);
});
test("case folds that expand in UTF-16 preserve highlight coordinates", async () => {
  const rows = buffer([{ text: "İZ" }]);
  expect(await findMatches(rows, 8, "Z")).toEqual([{ row: 0, column: 1, length: 1 }]);
});
test("skips the spacer before a wide character wrapped to the next row", async () => {
  const rows = buffer([
    { cells: [...Array.from("abcdefg", (c) => cell(c)), cell("", 0)] },
    { cells: [cell("界", 2), cell("", 0), cell("Z")], wrapped: true },
  ]);
  expect(await findMatches(rows, 8, "g界Z")).toEqual([{ row: 0, column: 6, length: 5 }]);
});
test("cancelled scans cannot publish partial stale matches", async () => {
  let reads = 0;
  const rows = buffer([{ text: "old" }, { text: "old" }]);
  expect(await findMatches(rows, 8, "old", () => ++reads > 1)).toEqual([]);
});
test("navigation wraps in both directions, and new output refreshes without moving the viewport", async () => {
  let rows = buffer([{ text: "hit" }, { text: "hit" }]);
  const results: SearchResult[] = [];
  const revealed: number[] = [];
  const selected: number[] = [];
  const search = new ScrollbackSearch({
    buffer: () => rows,
    cols: () => 8,
    top: () => 0,
    select: (m) => selected.push(m.row),
    clear: () => {},
    reveal: (r) => revealed.push(r),
    result: (r) => results.push(r),
  });
  try {
    search.search("hit");
    await waitForResult(results, (result) => result.query === "hit" && !result.searching);
    expect(results.at(-1)).toEqual({ query: "hit", current: 1, total: 2, searching: false });
    search.search("hit", -1);
    expect(selected.at(-1)).toBe(1);
    search.search("hit", 1);
    expect(selected.at(-1)).toBe(0);
    rows = buffer([{ text: "hit" }, { text: "hit" }, { text: "hit" }]);
    search.invalidate();
    await waitForResult(results, (result) => result.total === 3 && !result.searching);
    expect(results.at(-1)?.total).toBe(3);
    expect(revealed).toEqual([0, 1, 0]);
    search.search("gone");
    search.search("");
    expect(results.at(-1)).toEqual({ query: "", current: 0, total: 0, searching: false });
  } finally {
    search.dispose();
  }
});
