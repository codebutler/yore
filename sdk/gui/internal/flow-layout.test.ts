import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { applyFlowLayout, flowRowTracks } from "./flow-layout.ts";
import { Box } from "./widgets/box.ts";

const grid = {
  direction: "grid",
  columns: 2,
  rowSizes: "1 2",
  gap: 4,
  padding: 6,
  justify: "start",
  align: "stretch",
} as const;

test("a grid's Row Sizes are its first rows; the rest are implicit, content-sized rows", () => {
  expect(flowRowTracks(grid)).toEqual([
    { unit: "fraction", value: 1 },
    { unit: "fraction", value: 2 },
  ]);
  const layout = widgetKernel(applyFlowLayout(new Box(), grid)).state.layout;
  expect(layout.mode).toBe("grid");
  expect(layout.rowTracks).toHaveLength(2);
  // No implicit-row size of its own: both renderers' `auto` default.
  expect(layout.autoRowTrack).toBeUndefined();
  expect(flowRowTracks({ ...grid, rowSizes: "1 x" })).toEqual([]);
  expect(flowRowTracks({ ...grid, direction: "row" })).toEqual([]);
});
