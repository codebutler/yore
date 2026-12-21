import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { ListView } from "./list-view.ts";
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

test("ListDetail drills from list to detail with a Back bar on narrow viewports", () => {
  const host = recordingEnvironment(390, true);
  try {
    const list = new ListView<string>().rows([
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ]);
    const detail = new Text("Detail");
    const md = new ListDetail(list, detail, { defaultPx: 200 });
    const mounted = widgetKernel(md).mount(host.renderer, "root", host.environment);

    host.renderer.emit({ type: "resize", id: md.id, width: 390, height: 700 });
    expect(md._isCompact()).toBe(true);
    expect(md._activeCompactPane()).toBe("list");
    expect(md.paneA.isHidden()).toBe(false);
    expect(md.paneB.isHidden()).toBe(true);

    // Selecting an item drills to the detail pane and reveals the Back button.
    md._showDetail();
    expect(md._activeCompactPane()).toBe("detail");
    expect(md.paneA.isHidden()).toBe(true);
    expect(md.paneB.isHidden()).toBe(false);

    const bar = md.childNodes[0] as Box;
    expect(bar.isHidden()).toBe(false);
    const back = bar.childNodes[0] as Button;
    back.activate();
    expect(md._activeCompactPane()).toBe("list");
    expect(md.paneA.isHidden()).toBe(false);
    expect(md.paneB.isHidden()).toBe(true);
    expect(bar.isHidden()).toBe(true);

    // Widening back restores desktop side-by-side layout.
    host.renderer.emit({ type: "resize", id: md.id, width: 720, height: 500 });
    expect(md._isCompact()).toBe(false);
    expect(md.paneA.isHidden()).toBe(false);
    expect(md.paneB.isHidden()).toBe(false);
    expect(md.divider.isHidden()).toBe(false);
    mounted.dispose();
  } finally {
    host.environment.dispose();
  }
});
