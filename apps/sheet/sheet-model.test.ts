import { test, expect } from "bun:test";
import {
  colLetter,
  letterCol,
  cellRef,
  parseRef,
  formatValue,
  normalizeState,
  emptyBody,
  usedBounds,
  csvField,
  toCsv,
  summarize,
  pathLabel,
  type SheetState,
} from "./sheet-model.ts";

test("colLetter maps 1-based indices to spreadsheet columns", () => {
  expect(colLetter(1)).toBe("A");
  expect(colLetter(26)).toBe("Z");
  expect(colLetter(27)).toBe("AA");
  expect(colLetter(52)).toBe("AZ");
  expect(colLetter(702)).toBe("ZZ");
  expect([Infinity, -Infinity, NaN].map(colLetter)).toEqual(["", "", ""]);
});

test("letterCol is the inverse of colLetter", () => {
  expect(letterCol("A")).toBe(1);
  expect(letterCol("z")).toBe(26);
  expect(letterCol("AA")).toBe(27);
  for (const i of [1, 5, 26, 27, 100, 702]) expect(letterCol(colLetter(i))).toBe(i);
  expect(letterCol("A1")).toBe(0); // non-letters reject
});

test("cellRef + parseRef round-trip", () => {
  expect(cellRef(3, 7)).toBe("C7");
  expect(parseRef("C7")).toEqual({ col: 3, row: 7 });
  expect(parseRef("$C$7")).toEqual({ col: 3, row: 7 });
  expect(parseRef("aa10")).toEqual({ col: 27, row: 10 });
  expect(parseRef("")).toBeNull();
  expect(parseRef("7")).toBeNull();
  expect(parseRef("C0")).toBeNull();
});

test("formatValue renders strings/booleans/errors/number formats", () => {
  expect(formatValue({ v: null })).toBe("");
  expect(formatValue({ v: "hi" })).toBe("hi");
  expect(formatValue({ v: "#DIV/0" })).toBe("#DIV/0");
  expect(formatValue({ v: true })).toBe("TRUE");
  expect(formatValue({ v: false })).toBe("FALSE");
  expect(formatValue({ v: 42 })).toBe("42");
  expect(formatValue({ v: 1234.5, fmt: "currency" })).toBe("$1,234.50");
  expect(formatValue({ v: 0.25, fmt: "percent" })).toBe("25%");
  expect(formatValue({ v: 1000, fmt: "number" })).toBe("1,000");
  expect(formatValue({ v: Infinity })).toBe("Infinity");
});

test("normalizeState coerces junk to a well-formed body", () => {
  expect(normalizeState(null)).toEqual(emptyBody());
  expect(normalizeState({ cells: 5, cols: null, rows: [], images: "x" })).toEqual(emptyBody());
  const good = {
    version: 9,
    cells: { A1: { v: 1 } },
    cols: { A: 90 },
    rows: { "1": 30 },
    images: [],
  };
  const n = normalizeState(good);
  expect(n.version).toBe(1); // always stamped to 1
  expect(n.cells).toEqual({ A1: { v: 1 } });
  expect(n.cols).toEqual({ A: 90 });
});

function state(cells: SheetState["cells"], images: SheetState["images"] = []): SheetState {
  return { version: 1, cells, cols: {}, rows: {}, images };
}

test("usedBounds finds the max used col/row", () => {
  expect(usedBounds(emptyBody())).toEqual({ maxCol: 0, maxRow: 0 });
  expect(usedBounds(state({ A1: { v: 1 }, C5: { v: 2 }, B3: { v: 3 } }))).toEqual({
    maxCol: 3,
    maxRow: 5,
  });
});

test("csvField quotes only when needed (RFC 4180)", () => {
  expect(csvField(null)).toBe("");
  expect(csvField(12)).toBe("12");
  expect(csvField(true)).toBe("true");
  expect(csvField("plain")).toBe("plain");
  expect(csvField("a,b")).toBe('"a,b"');
  expect(csvField('he said "hi"')).toBe('"he said ""hi"""');
  expect(csvField("line\nbreak")).toBe('"line\nbreak"');
});

test("toCsv walks the used range", () => {
  expect(toCsv(emptyBody())).toBe("\n");
  const s = state({ A1: { v: "x" }, B1: { v: 2 }, A2: { v: "a,b" } });
  expect(toCsv(s)).toBe('x,2\n"a,b",\n');
});

test("summarize counts cells + images", () => {
  expect(summarize(emptyBody())).toBe("0 cells");
  expect(summarize(state({ A1: { v: 1 } }))).toBe("1 cell");
  expect(summarize(state({ A1: { v: 1 }, B2: { v: 2 } }))).toBe("2 cells");
  expect(
    summarize(
      state({ A1: { v: 1 } }, [
        { id: "i", kind: "clipart", anchor: { col: 1, row: 1 }, w: 1, h: 1 },
      ]),
    ),
  ).toBe("1 cell • 1 image");
});

test("pathLabel takes the basename", () => {
  expect(pathLabel(null)).toBe("Sheet");
  expect(pathLabel("")).toBe("Sheet");
  expect(pathLabel("/Home/Documents/Budget.sheet")).toBe("Budget.sheet");
  expect(pathLabel("/Home/")).toBe("Sheet");
});
