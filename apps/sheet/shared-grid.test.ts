import { expect, test } from "bun:test";
import { formulaPieces } from "./formula.ts";
import { fromShared, Lines, newGrid, toShared, type PlacedSheet } from "./shared-grid.ts";

const insert = (lines: Lines, at: number, count = 1) =>
  lines.edited({ axis: "row", kind: "insert", at, count });
const remove = (lines: Lines, at: number, count = 1) =>
  lines.edited({ axis: "row", kind: "delete", at, count });

test("a row keeps its id wherever it goes", () => {
  let lines = new Lines();
  const [second, fifth, last] = [lines.at(2), lines.at(5), lines.at(100)];
  lines = insert(lines, 3, 2);
  expect([second, fifth, last].map((id) => lines.place(id))).toEqual([2, 7, 102]);
  lines = remove(lines, 2, 3);
  expect([second, fifth, last].map((id) => lines.place(id))).toEqual([null, 4, 99]);
  // Every place has a row, and every row its place.
  const ids = Array.from({ length: 120 }, (_, index) => lines.at(index + 1));
  expect(new Set(ids).size).toBe(120);
  expect(ids.map((id) => lines.place(id))).toEqual(ids.map((_, index) => index + 1));
});

test("rows are inserted in the order in which they are asked for", () => {
  let lines = insert(new Lines(), 4);
  const first = lines.at(4);
  lines = insert(lines, 4);
  const before = lines.at(4);
  lines = insert(lines, 6);
  const after = lines.at(6);
  expect([before, first, after, "4"].map((id) => lines.place(id))).toEqual([4, 5, 6, 7]);
});

test("a range ends at the next row that is left", () => {
  const lines = remove(new Lines(), 3, 2);
  expect(lines.range("2", "4")).toEqual([2, 2]);
  expect(lines.range("3", "6")).toEqual([3, 4]);
  expect(lines.range("6", "3")).toEqual([4, 3]);
  expect(lines.range("3", "4")).toBeNull();
  expect(lines.range("nobody's", "4")).toBeNull();
});

test("only empty inserted rows are left out, the newest first, and no more than needed", () => {
  let lines = insert(new Lines(), 2);
  const older = lines.at(2);
  lines = insert(lines, 2);
  const newer = lines.at(2);
  expect(lines.fitting(new Set(["10"]), 12)).toBe(lines);
  expect([...lines.fitting(new Set(["10"]), 11).leftOut]).toEqual([newer]);
  expect([...lines.fitting(new Set(["10", newer]), 11).leftOut]).toEqual([older]);
  expect([...lines.fitting(new Set(["10"]), 5).leftOut]).toEqual([newer, older]);
  // Nothing before the last one is spare.
  expect([...lines.fitting(new Set(["1"]), 0).leftOut]).toEqual([]);
});

const letters = (col: number, isLower: boolean) => (isLower ? "ab" : "AB").charAt(col - 1);

test("a formula in pieces is the same formula", () => {
  for (const source of [
    '=IF($A$1>b2, SUM(A1 : B7)&"A9 is text", #REF!)',
    "=A0+ABCD1+A123456",
    "=",
    "A1",
    '="open',
  ])
    expect(
      formulaPieces(source)
        .map((piece) =>
          typeof piece === "string"
            ? piece
            : `${piece.colMark}${letters(piece.col, piece.isLower)}${piece.rowMark}${piece.row}`,
        )
        .join(""),
    ).toBe(source);
});

test("a sheet comes back as it was shared, whatever is in it", () => {
  const sheet: PlacedSheet = {
    cells: {
      A1: { v: 1, bold: true },
      B150: { f: "=SUM(A1:A300)&zz9", fmt: "percent" },
      "not a place": { v: "kept" },
      C3: null,
    },
    cols: { A: 90, AB: 40 },
    rows: { "1": 30, "150": 20 },
    images: [{ id: "one", anchor: { col: 2, row: 9, dx: 3 }, w: 10, h: 20 }],
  };
  const { cells, lines, images } = toShared(sheet, newGrid());
  expect(fromShared(lines, cells, images).sheet).toEqual(sheet);
});

test("what a guest says of rows that no sheet has is not read", () => {
  const { grid, sheet } = fromShared(
    [
      { path: ["rows", "gone"], fields: { "99999999999": true } },
      { path: ["rows", "new", "1e9", "n1-a"], fields: {} },
      { path: ["rows", "new", "2", "7"], fields: {} },
      { path: ["cols", "new", "x", "n1-a"], fields: {} },
    ],
    { "1/1": { f: [["", "1"]] } },
    [null, { id: "one" }, { id: "two", anchor: { col: 1, row: 1 }, w: 1, h: 1 }],
  );
  expect([grid.rows.at(1), grid.rows.at(2), grid.cols.at(1)]).toEqual(["1", "2", "1"]);
  expect(sheet.images).toEqual([]);
});
