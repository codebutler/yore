import { expect, test } from "bun:test";
import { Box } from "./box.ts";
import { px } from "./widget.ts";

test("a box's flow sets its layout mode; a grid keeps its column count", () => {
  expect(new Box().getFlow()).toBe("free");
  expect(new Box().state.layout.mode).toBeUndefined();
  expect(new Box().flow("row").state.layout.mode).toBe("row");
  expect(new Box().flow("column").state.layout.mode).toBe("column");
  const grid = new Box().flow("grid").gridColumns(4);
  expect(grid.state.layout).toMatchObject({ mode: "grid", columns: 4 });
  expect(grid.getGridColumns()).toBe(4);
  const counted = new Box().gridColumns(3).flow("grid");
  expect(counted.state.layout.columns).toBe(3);
  expect(new Box().flow("row").flow("free").state.layout.mode).toBe("block");
});

test("bordered draws and clears the thin border", () => {
  const box = new Box().flow("row").bordered();
  expect(box.isBordered()).toBe(true);
  expect(box.state.paint.border).toBeDefined();
  expect(box.bordered(false).isBordered()).toBe(false);
});

test("a grid's row sizes are fr tracks, applied only while the flow is a grid", () => {
  const fr = (value: number) => ({ unit: "fraction", value });
  const grid = new Box().flow("grid").gridRowSizes("1 2");
  expect(grid.state.layout.rowTracks).toEqual([fr(1), fr(2)]);
  expect(grid.getGridRowSizes()).toBe("1 2");
  // Empty puts automatic rows back.
  expect(grid.gridRowSizes("").state.layout.rowTracks).toBeUndefined();
  // Kept while the flow is something else, applied when it becomes a grid.
  const later = new Box().gridRowSizes("1 1").flow("grid");
  expect(later.state.layout.rowTracks).toEqual([fr(1), fr(1)]);
  const left = new Box().flow("row").gridRowSizes("1 1");
  expect(left.state.layout.rowTracks).toBeUndefined();
  expect(left.getGridRowSizes()).toBe("1 1");
  expect(later.flow("column").state.layout.rowTracks).toBeUndefined();
  // Replaying the default writes nothing.
  expect(new Box().gridRowSizes("").state.layout).toEqual(new Box().state.layout);
});

test("a row size that is not a positive number is refused by name", () => {
  const box = new Box().flow("grid");
  expect(() => box.gridRowSizes("1 x")).toThrow(/"x"/);
  expect(() => box.gridRowSizes("0")).toThrow(/"0"/);
  expect(() => box.gridRowSizes("-2 1")).toThrow(/"-2"/);
  expect(box.getGridRowSizes()).toBe("");
});

test("flow leaves row tracks set with gridRows alone until Row Sizes is given", () => {
  const tracks = [px(10), px(20)];
  const direct = new Box().gridRows(tracks).flow("grid");
  expect(direct.state.layout.rowTracks).toEqual(tracks);
  // Row Sizes then owns them, and a flow that is not a grid drops them.
  direct.gridRowSizes("1 1");
  expect(direct.state.layout.rowTracks).toHaveLength(2);
  expect(direct.flow("row").state.layout.rowTracks).toBeUndefined();
});
