import { describe, expect, test } from "bun:test";
import {
  GridAxis,
  SHEET_GRID,
  anchorPoint,
  cellAt,
  cellRect,
  columnLetter,
  dragRange,
  fillRange,
  gridAxes,
  gridEditKeyIntent,
  gridKeyIntent,
  gridSize,
  pointAnchor,
  pressCell,
  rangeRect,
  resizedImageRect,
  resizedSize,
  secondaryPressCell,
  type GridKey,
  type GridSelectionState,
} from "./sheet-grid.ts";

const key = (name: string, mods: Partial<Omit<GridKey, "key">> = {}): GridKey => ({
  key: name,
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
  ...mods,
});
const at = (col: number, row: number) => ({ col, row });
const B3: GridSelectionState = { active: at(2, 3), selection: null };
const context = { size: SHEET_GRID, pageRows: 10, editable: true, imageSelected: false };

describe("geometry", () => {
  test("a grid is as large as what is in it, and no larger than ZZZ99999", () => {
    const size = (
      cells: string[],
      images: { col: number; row: number }[] = [],
      active = at(1, 1),
    ) =>
      gridSize(
        {
          cells: Object.fromEntries(cells.map((address) => [address, {}])),
          images: images.map((anchor) => ({ anchor })),
        },
        active,
      );
    const { cols, rows } = SHEET_GRID;
    expect(size(["C7"])).toEqual({ cols, rows });
    expect(size(["C101", "AB2"])).toEqual({ cols: 28, rows: 101 });
    expect(size([], [at(30, 105)])).toEqual({ cols: 30, rows: 105 });
    expect(size([], [], at(1, 102))).toEqual({ cols, rows: 102 });
    expect(size(["A99999", "ZZZ1"])).toEqual({ cols: 18_278, rows: 99_999 });
    const far = "9".repeat(400);
    expect(size(["A100000", "AAAA1", `A${far}`, "x"], [at(Infinity, 1), at(1, 1e9)])).toEqual({
      cols,
      rows,
    });
    const large = { ...context, size: { cols: 28, rows: 101 } };
    expect(gridKeyIntent(B3, key("End", { ctrl: true }), large)).toEqual({
      type: "select",
      state: { active: at(28, 101), selection: null },
    });
  });

  test("an axis places items by prefix sums and finds the item at an offset", () => {
    const axis = new GridAxis(5, 10, (index) => (index === 2 ? 30 : undefined));
    expect([1, 2, 3, 4, 5, 6].map((index) => axis.start(index))).toEqual([0, 10, 40, 50, 60, 70]);
    expect(axis.size(2)).toBe(30);
    expect(axis.total).toBe(70);
    expect([0, 9, 10, 39, 40, 69, 500, -5].map((offset) => axis.at(offset))).toEqual([
      1, 1, 2, 2, 3, 5, 5, 1,
    ]);
    expect(axis.range(15, 30)).toEqual({ first: 2, last: 3 });
    expect(axis.range(15, 30, 2)).toEqual({ first: 1, last: 5 });
  });

  test("a sheet's axes read widths by letter and heights by row number", () => {
    const axes = gridAxes({ B: 120 }, { "2": 40 });
    expect(cellRect(axes, at(2, 2))).toEqual({ left: 80, top: 22, width: 120, height: 40 });
    expect(cellRect(axes, at(3, 3))).toEqual({ left: 200, top: 62, width: 80, height: 22 });
    expect(rangeRect(axes, { start: at(3, 3), end: at(2, 2) })).toEqual({
      left: 80,
      top: 22,
      width: 200,
      height: 62,
    });
    expect(cellAt(axes, 199, 61)).toEqual(at(2, 2));
    expect(cellAt(axes, 1e9, 1e9)).toEqual(at(SHEET_GRID.cols, SHEET_GRID.rows));
    expect(axes.cols.total).toBe(25 * 80 + 120);
  });

  test("image anchors round-trip through pixels", () => {
    const axes = gridAxes({}, {});
    expect(anchorPoint(axes, { col: 2, row: 3, dx: 4, dy: 5 })).toEqual({ x: 84, y: 49 });
    expect(pointAnchor(axes, 84, 49)).toEqual({ col: 2, row: 3, dx: 4, dy: 5 });
    expect(pointAnchor(axes, -10, -10)).toEqual({ col: 1, row: 1, dx: 0, dy: 0 });
  });

  test("columns past Z have two letters", () => {
    expect([1, 26, 27, 52, 703].map(columnLetter)).toEqual(["A", "Z", "AA", "AZ", "AAA"]);
  });
});

describe("keyboard", () => {
  const select = (state: GridSelectionState) => ({ type: "select", state });

  test("arrows, Tab, Home/End and page keys move the active cell inside the grid", () => {
    expect(gridKeyIntent(B3, key("ArrowRight"), context)).toEqual(
      select({ active: at(3, 3), selection: null }),
    );
    expect(gridKeyIntent(B3, key("ArrowUp"), context)).toEqual(
      select({ active: at(2, 2), selection: null }),
    );
    expect(gridKeyIntent(B3, key("Tab"), context)).toEqual(
      select({ active: at(3, 3), selection: null }),
    );
    expect(gridKeyIntent(B3, key("Tab", { shift: true }), context)).toEqual(
      select({ active: at(1, 3), selection: null }),
    );
    expect(gridKeyIntent(B3, key("Home"), context)).toEqual(
      select({ active: at(1, 3), selection: null }),
    );
    expect(gridKeyIntent(B3, key("End"), context)).toEqual(
      select({ active: at(26, 3), selection: null }),
    );
    expect(gridKeyIntent(B3, key("Home", { ctrl: true }), context)).toEqual(
      select({ active: at(1, 1), selection: null }),
    );
    expect(gridKeyIntent(B3, key("End", { meta: true }), context)).toEqual(
      select({ active: at(26, 100), selection: null }),
    );
    expect(gridKeyIntent(B3, key("PageDown"), context)).toEqual(
      select({ active: at(2, 13), selection: null }),
    );
    expect(gridKeyIntent(B3, key("PageUp"), context)).toEqual(
      select({ active: at(2, 1), selection: null }),
    );
    expect(gridKeyIntent(B3, key("ArrowDown", { ctrl: true }), context)).toEqual(
      select({ active: at(2, 100), selection: null }),
    );
    const corner = { active: at(1, 1), selection: null };
    expect(gridKeyIntent(corner, key("ArrowLeft"), context)).toEqual(select(corner));
  });

  test("Shift extends the selection from its anchor; a plain move collapses it", () => {
    const one = gridKeyIntent(B3, key("ArrowRight", { shift: true }), context);
    expect(one).toEqual(
      select({ active: at(2, 3), selection: { start: at(2, 3), end: at(3, 3) } }),
    );
    const two = gridKeyIntent(
      (one as { state: GridSelectionState }).state,
      key("PageDown", { shift: true }),
      context,
    );
    expect(two).toEqual(
      select({ active: at(2, 3), selection: { start: at(2, 3), end: at(3, 13) } }),
    );
    // Shrinking back to the anchor leaves no selection.
    const back = gridKeyIntent(
      { active: at(2, 3), selection: { start: at(2, 3), end: at(3, 3) } },
      key("ArrowLeft", { shift: true }),
      context,
    );
    expect(back).toEqual(select({ active: at(2, 3), selection: null }));
    expect(
      gridKeyIntent(
        { active: at(2, 3), selection: { start: at(2, 3), end: at(3, 4) } },
        key("ArrowDown"),
        context,
      ),
    ).toEqual(select({ active: at(2, 4), selection: null }));
  });

  test("undo and redo are the grid's, editable or not", () => {
    const readOnly = { ...context, editable: false };
    expect(gridKeyIntent(B3, key("z", { ctrl: true }), readOnly)).toEqual({
      type: "history",
      action: "undo",
    });
    expect(gridKeyIntent(B3, key("Z", { meta: true, shift: true }), context)).toEqual({
      type: "history",
      action: "redo",
    });
    expect(gridKeyIntent(B3, key("y", { ctrl: true }), context)).toEqual({
      type: "history",
      action: "redo",
    });
  });

  test("typing, F2 and Enter edit; Delete clears or deletes the selected image", () => {
    expect(gridKeyIntent(B3, key("7"), context)).toEqual({ type: "edit", initial: "7" });
    expect(gridKeyIntent(B3, key("é"), context)).toEqual({ type: "edit", initial: "é" });
    expect(gridKeyIntent(B3, key("F2"), context)).toEqual({ type: "edit", initial: null });
    expect(gridKeyIntent(B3, key("Enter"), context)).toEqual({ type: "edit", initial: null });
    expect(gridKeyIntent(B3, key("Delete"), context)).toEqual({
      type: "clear",
      selection: { start: at(2, 3), end: at(2, 3) },
    });
    expect(gridKeyIntent(B3, key("Backspace"), { ...context, imageSelected: true })).toEqual({
      type: "delete-image",
    });
    // Not the grid's: chords, a read-only sheet, keys with no meaning here.
    expect(gridKeyIntent(B3, key("c", { ctrl: true }), context)).toBeNull();
    expect(gridKeyIntent(B3, key("=", { ctrl: true, alt: true }), context)).toBeNull();
    expect(gridKeyIntent(B3, key("7"), { ...context, editable: false })).toBeNull();
    expect(gridKeyIntent(B3, key("Delete"), { ...context, editable: false })).toBeNull();
    expect(gridKeyIntent(B3, key("Escape"), context)).toBeNull();
    expect(gridKeyIntent(B3, key("Shift", { shift: true }), context)).toBeNull();
  });

  test("in a cell being edited, Enter and Tab commit and move; Escape cancels", () => {
    expect(gridEditKeyIntent(key("Enter"))).toEqual({ type: "commit", dCol: 0, dRow: 1 });
    expect(gridEditKeyIntent(key("Enter", { shift: true }))).toEqual({
      type: "commit",
      dCol: 0,
      dRow: -1,
    });
    expect(gridEditKeyIntent(key("Tab"))).toEqual({ type: "commit", dCol: 1, dRow: 0 });
    expect(gridEditKeyIntent(key("Tab", { shift: true }))).toEqual({
      type: "commit",
      dCol: -1,
      dRow: 0,
    });
    expect(gridEditKeyIntent(key("Escape"))).toEqual({ type: "cancel" });
    expect(gridEditKeyIntent(key("a"))).toBeNull();
    expect(gridEditKeyIntent(key("ArrowLeft"))).toBeNull();
  });
});

describe("pointer", () => {
  test("a press activates a cell; Shift extends to it", () => {
    expect(pressCell(B3, at(5, 5), false)).toEqual({ active: at(5, 5), selection: null });
    expect(pressCell(B3, at(5, 5), true)).toEqual({
      active: at(2, 3),
      selection: { start: at(2, 3), end: at(5, 5) },
    });
    expect(pressCell(B3, at(2, 3), true)).toEqual(B3);
  });

  test("a secondary press keeps a selection it lands in", () => {
    const block = { active: at(2, 3), selection: { start: at(2, 3), end: at(4, 6) } };
    expect(secondaryPressCell(block, at(3, 5))).toBe(block);
    expect(secondaryPressCell(block, at(5, 5))).toEqual({ active: at(5, 5), selection: null });
  });

  test("a drag selects a block; the fill handle keeps to one axis", () => {
    expect(dragRange(at(2, 3), at(4, 1))).toEqual({ start: at(2, 3), end: at(4, 1) });
    expect(dragRange(at(2, 3), at(2, 3))).toBeNull();
    expect(fillRange(at(2, 3), at(5, 4))).toEqual({ start: at(2, 3), end: at(5, 3) });
    expect(fillRange(at(2, 3), at(3, 9))).toEqual({ start: at(2, 3), end: at(2, 9) });
    expect(fillRange(at(2, 3), at(2, 3))).toBeNull();
  });

  test("columns and rows keep their least size", () => {
    expect(resizedSize("column", 80, 25)).toBe(105);
    expect(resizedSize("column", 80, -200)).toBe(SHEET_GRID.minColWidth);
    expect(resizedSize("row", 22, -200)).toBe(SHEET_GRID.minRowHeight);
  });

  test("an image corner drag keeps the opposite corner, the least size and (Shift) the ratio", () => {
    const rect = { left: 100, top: 100, width: 80, height: 40 };
    expect(resizedImageRect(rect, "se", 20, 10, false)).toEqual({
      left: 100,
      top: 100,
      width: 100,
      height: 50,
    });
    expect(resizedImageRect(rect, "nw", 20, 10, false)).toEqual({
      left: 120,
      top: 110,
      width: 60,
      height: 30,
    });
    expect(resizedImageRect(rect, "ne", 0, 100, false)).toEqual({
      left: 100,
      top: 120,
      width: 80,
      height: 20,
    });
    expect(resizedImageRect(rect, "se", 80, 0, true)).toEqual({
      left: 100,
      top: 100,
      width: 80,
      height: 40,
    });
    expect(resizedImageRect(rect, "se", 80, 40, true)).toEqual({
      left: 100,
      top: 100,
      width: 160,
      height: 80,
    });
  });
});
