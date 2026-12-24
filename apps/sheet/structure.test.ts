import { test, expect } from "bun:test";
import { applyStructureEdit, structureEditLabel } from "./structure.ts";
import { shiftFormulaRefs, recalc } from "./formula.ts";
import { emptyBody, DEFAULT_ROWS, type SheetState } from "./sheet-model.ts";

function sheet(cells: SheetState["cells"], extra: Partial<SheetState> = {}): SheetState {
  return { ...emptyBody(), cells, ...extra };
}

function applied(state: SheetState, edit: Parameters<typeof applyStructureEdit>[1]): SheetState {
  const result = applyStructureEdit(state, edit);
  if (!result.ok) throw new Error("edit refused: " + result.reason);
  return result.state;
}

test("inserting a row moves the cells at and below it down", () => {
  const next = applied(sheet({ A1: { v: "top" }, A2: { v: "second" }, B3: { v: 3 } }), {
    axis: "row",
    kind: "insert",
    at: 2,
    count: 1,
  });
  expect(Object.keys(next.cells).sort()).toEqual(["A1", "A3", "B4"]);
  expect(next.cells.A3.v).toBe("second");
});

test("deleting a column drops it and pulls the columns after it left", () => {
  const next = applied(sheet({ A1: { v: 1 }, B1: { v: 2 }, C1: { v: 3 } }), {
    axis: "col",
    kind: "delete",
    at: 2,
    count: 1,
  });
  expect(next.cells).toEqual({ A1: { v: 1 }, B1: { v: 3 } });
});

test("the input state is not mutated", () => {
  const state = sheet({ A1: { v: 1 } });
  applied(state, { axis: "row", kind: "insert", at: 1, count: 1 });
  expect(state.cells).toEqual({ A1: { v: 1 } });
});

test("formulas follow the cells they reference", () => {
  const state = sheet({ A1: { v: 2 }, A2: { v: 3 }, A3: { f: "=A1+A2", v: 0 } });
  const next = applied(state, { axis: "row", kind: "insert", at: 2, count: 1 });
  expect(next.cells.A4.f).toBe("=A1+A3");
  recalc(next);
  expect(next.cells.A4.v).toBe(5);
});

test("formula references into a deleted row become #REF!", () => {
  const state = sheet({ A1: { v: 2 }, A2: { v: 3 }, A3: { f: "=A1+A2", v: 0 } });
  const next = applied(state, { axis: "row", kind: "delete", at: 1, count: 1 });
  expect(next.cells.A2.f).toBe("=#REF!+A1");
  recalc(next);
  expect(next.cells.A2.v).toBe("#REF");
});

test("shiftFormulaRefs grows and shrinks ranges, keeps $ and strings", () => {
  const ins = { axis: "row", kind: "insert", at: 3, count: 2 } as const;
  expect(shiftFormulaRefs("=SUM(A1:A5)", ins)).toBe("=SUM(A1:A7)");
  expect(shiftFormulaRefs("=SUM($A$4:A9)", ins)).toBe("=SUM($A$6:A11)");
  expect(shiftFormulaRefs('=CONCAT("A5", A5)', ins)).toBe('=CONCAT("A5", A7)');
  const del = { axis: "row", kind: "delete", at: 2, count: 2 } as const;
  expect(shiftFormulaRefs("=SUM(A1:A5)", del)).toBe("=SUM(A1:A3)");
  expect(shiftFormulaRefs("=SUM(A2:A3)", del)).toBe("=SUM(#REF!)");
  expect(shiftFormulaRefs("=SUM(A3:A9)", del)).toBe("=SUM(A2:A7)");
  const delCol = { axis: "col", kind: "delete", at: 1, count: 1 } as const;
  expect(shiftFormulaRefs("=B1*C2", delCol)).toBe("=A1*B2");
  expect(shiftFormulaRefs("=A1", delCol)).toBe("=#REF!");
});

test("row heights, column widths and image anchors move with their band", () => {
  const state = sheet(
    {},
    {
      rows: { "2": 40, "5": 30 },
      cols: { B: 120, D: 60 },
      images: [{ id: "i1", kind: "clipart", anchor: { col: 3, row: 4, dx: 2 }, w: 10, h: 10 }],
    },
  );
  const rowIns = applied(state, { axis: "row", kind: "insert", at: 3, count: 1 });
  expect(rowIns.rows).toEqual({ "2": 40, "6": 30 });
  expect(rowIns.cols).toEqual({ B: 120, D: 60 });
  expect(rowIns.images[0].anchor).toEqual({ col: 3, row: 5, dx: 2 });
  const colDel = applied(state, { axis: "col", kind: "delete", at: 2, count: 1 });
  expect(colDel.cols).toEqual({ C: 60 });
  expect(colDel.images[0].anchor.col).toBe(2);
  const colDelAnchor = applied(state, { axis: "col", kind: "delete", at: 3, count: 1 });
  expect(colDelAnchor.images).toEqual([]);
});

test("an insert that would push data off the grid is refused", () => {
  const result = applyStructureEdit(sheet({ [`A${String(DEFAULT_ROWS)}`]: { v: "last" } }), {
    axis: "row",
    kind: "insert",
    at: 1,
    count: 1,
  });
  expect(result.ok).toBe(false);
});

test("a row that is beyond the usual size already does not stop a delete", () => {
  const far = { ...sheet({ A101: { v: "out" }, A103: { v: "last" } }), rows: { "103": 40 } };
  const deleted = applied(far, { axis: "row", kind: "delete", at: 5, count: 1 });
  expect(Object.keys(deleted.cells)).toEqual(["A100", "A102"]);
  expect(deleted.rows).toEqual({ "102": 40 });
  expect(applyStructureEdit(far, { axis: "row", kind: "insert", at: 5, count: 1 }).ok).toBe(false);
});

test("structureEditLabel names the step", () => {
  expect(structureEditLabel({ axis: "row", kind: "insert", at: 3, count: 1 })).toBe("Insert row 3");
  expect(structureEditLabel({ axis: "col", kind: "delete", at: 2, count: 3 })).toBe(
    "Delete columns B–D",
  );
});
