import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Box } from "./box.ts";
import { px } from "./widget.ts";

test("a box's flow sets its layout mode; a grid keeps its column count", () => {
  expect(new Box().getFlow()).toBe("free");
  expect(widgetKernel(new Box()).state.layout.mode).toBeUndefined();
  expect(widgetKernel(new Box().flow("row")).state.layout.mode).toBe("row");
  expect(widgetKernel(new Box().flow("column")).state.layout.mode).toBe("column");
  const grid = new Box().flow("grid").gridColumns(4);
  expect(widgetKernel(grid).state.layout).toMatchObject({ mode: "grid", columns: 4 });
  expect(grid.getGridColumns()).toBe(4);
  const counted = new Box().gridColumns(3).flow("grid");
  expect(widgetKernel(counted).state.layout.columns).toBe(3);
  expect(widgetKernel(new Box().flow("row").flow("free")).state.layout.mode).toBe("block");
});

test("bordered draws and clears the thin border", () => {
  const box = new Box().flow("row").bordered();
  expect(box.isBordered()).toBe(true);
  expect(widgetKernel(box).state.paint.border).toBeDefined();
  expect(box.bordered(false).isBordered()).toBe(false);
});

test("a grid's row sizes are fr tracks, applied only while the flow is a grid", () => {
  const fr = (value: number) => ({ unit: "fraction", value });
  const grid = new Box().flow("grid").gridRowSizes("1 2");
  expect(widgetKernel(grid).state.layout.rowTracks).toEqual([fr(1), fr(2)]);
  expect(grid.getGridRowSizes()).toBe("1 2");
  // Empty puts automatic rows back.
  expect(widgetKernel(grid.gridRowSizes("")).state.layout.rowTracks).toBeUndefined();
  // Kept while the flow is something else, applied when it becomes a grid.
  const later = new Box().gridRowSizes("1 1").flow("grid");
  expect(widgetKernel(later).state.layout.rowTracks).toEqual([fr(1), fr(1)]);
  const left = new Box().flow("row").gridRowSizes("1 1");
  expect(widgetKernel(left).state.layout.rowTracks).toBeUndefined();
  expect(left.getGridRowSizes()).toBe("1 1");
  expect(widgetKernel(later.flow("column")).state.layout.rowTracks).toBeUndefined();
  // Replaying the default writes nothing.
  expect(widgetKernel(new Box().gridRowSizes("")).state.layout).toEqual(
    widgetKernel(new Box()).state.layout,
  );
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
  expect(widgetKernel(direct).state.layout.rowTracks).toEqual(tracks);
  // Row Sizes then owns them, and a flow that is not a grid drops them.
  direct.gridRowSizes("1 1");
  expect(widgetKernel(direct).state.layout.rowTracks).toHaveLength(2);
  expect(widgetKernel(direct.flow("row")).state.layout.rowTracks).toBeUndefined();
});

test("scrolling writes only the axes it changes, so a clip stays on the other", () => {
  const box = new Box().overflow("hidden").scrolling("vertical");
  expect(widgetKernel(box).state.layout).toMatchObject({ overflowX: "hidden", overflowY: "auto" });
  box.scrolling("both");
  expect(widgetKernel(box).state.layout).toMatchObject({ overflowX: "auto", overflowY: "auto" });
  box.scrolling("none");
  expect(widgetKernel(box).state.layout.overflowY).toBeUndefined();
  expect(box.getScrolling()).toBe("none");
});
