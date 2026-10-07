import { expect, test } from "bun:test";
import { Box } from "./box.ts";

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
