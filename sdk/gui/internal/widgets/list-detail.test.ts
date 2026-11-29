import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Box } from "./box.ts";
import { Text } from "./text.ts";
import { ListDetail } from "./list-detail.ts";
import { accentColor } from "./widget.ts";
import { colorPaint } from "../../canvas-surface.ts";

test("ListDetail defaults to a pixel-width, untinted detail pane", () => {
  const panes = new ListDetail(new Box(), new Box(), { defaultPx: 220 });
  // px mode sizes pane A rather than handing it a percentage basis.
  expect(widgetKernel(panes.paneA).state.layout.width).toEqual({ unit: "px", value: 220 });
  expect(widgetKernel(panes.paneB).state.paint.background).toBeUndefined();
});

test("ListDetail tints the detail pane only when asked", () => {
  const panes = new ListDetail(new Box(), new Box(), { detailBg: accentColor(0.04) });
  expect(widgetKernel(panes.paneB).state.paint.background).toEqual(colorPaint(accentColor(0.04)));
});

test("ListDetail still composes ratio splits and pane headers", () => {
  const listHeader = new Text().text("Events");
  const list = new Box();
  const panes = new ListDetail(list, new Box(), { mode: "ratio", defaultRatio: 0.35, listHeader });
  expect(widgetKernel(panes.paneA).state.layout.basis).toEqual({ unit: "percent", value: 35 });
  expect(panes.paneA.childNodes).toEqual([listHeader, list]);
});
