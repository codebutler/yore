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
      { path: ["rows", "new", "1e9", "n1-0000000a"], fields: {} },
      { path: ["rows", "new", "2", "7"], fields: {} },
      { path: ["cols", "new", "x", "n1-0000000a"], fields: {} },
    ],
    { "1/1": { f: [["", "1"]] } },
    [null, { id: "one" }, { id: "two", anchor: { col: 1, row: 1 }, w: 1, h: 1 }],
  );
  expect([grid.rows.at(1), grid.rows.at(2), grid.cols.at(1)]).toEqual(["1", "2", "1"]);
  expect(sheet.images).toEqual([]);
});

test("an id with a number that no sheet has is no id, wherever it stands", () => {
  const good = { "1/1": { v: "here" } };
  for (const id of [
    "9".repeat(400),
    "100001",
    `n${"9".repeat(400)}-0000000a`,
    "n100001-0000000a",
    "01",
    "1x",
  ]) {
    const { grid, sheet } = fromShared(
      [
        { path: ["cols"], fields: { [id]: 40, "2": 50 } },
        { path: ["rows"], fields: { [id]: 40 } },
        { path: ["rows", "gone"], fields: { [id]: true } },
        { path: ["cols", "gone"], fields: { [id]: true } },
        { path: ["rows", "new", id, "n1-0000000a"], fields: {} },
        { path: ["rows", "new", "1", id], fields: {} },
      ],
      {
        ...good,
        [`${id}/1`]: { v: "row" },
        [`1/${id}`]: { v: "column" },
        "2/1": { f: ["=", ["", id, "", "1"], "+", ["", "1", "", id]] },
        "3/1": { f: ["=SUM(", ["", "1", "", "1"], ":", ["", id, "", id], ")"] },
      },
      [{ id: "one", anchor: { col: id, row: id }, w: 1, h: 1 }],
    );
    expect([grid.rows.at(1), grid.cols.at(1)]).toEqual(["1", "1"]);
    expect([grid.rows.place(id), grid.rows.near(id, 1), grid.rows.range("1", id)]).toEqual([
      null,
      null,
      null,
    ]);
    expect(sheet).toEqual({
      cells: { A1: { v: "here" }, A2: { f: "=#REF!+#REF!" }, A3: { f: "=SUM(#REF!)" } },
      cols: { B: 50 },
      rows: {},
      images: [],
    });
  }
});

test("a cell and a reference far outside of every sheet stay as they are", () => {
  const cells = {
    A1: { f: "=ZZZ1+zzz99999" },
    A100001: { v: "far" },
    [`${"Z".repeat(400)}1`]: { v: "farther" },
    [`A${"9".repeat(400)}`]: { v: "farthest" },
  };
  const shared = toShared({ cells, cols: {}, rows: {}, images: [] }, newGrid());
  expect(fromShared(shared.lines, shared.cells, []).sheet.cells).toEqual(cells);
});

test("a row can still be inserted when somebody used up the numbers", () => {
  const taken = "n100000-0000000a";
  const lines = insert(new Lines(new Map([[1, [taken]]])), 1);
  const { grid } = fromShared([{ path: ["rows", "new", "1", lines.at(1)], fields: {} }], {}, []);
  expect(grid.rows.place(lines.at(1))).toBe(1);
});
