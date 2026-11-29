// TabbedPane, Segmented (a tab strip included) and Sidebar take their items as a list of
// labels too (G2): what a dropped control's Properties row edits.

import { widgetKernel } from "../widget-kernel-access.ts";
import { describe, expect, test } from "bun:test";
import { Segmented } from "./segmented.ts";
import { Sidebar } from "./sidebar.ts";
import { TabbedPane } from "./tabbed-pane.ts";
import type { Widget } from "./widget.ts";

const roles = (w: Widget) =>
  w.childNodes.map((c) => widgetKernel(c as Widget).state.semantics.role ?? "");

describe("item labels", () => {
  test("Segmented as a tab strip: replaces its tabs, keeps the selection when it can, else the first", () => {
    const tabs = new Segmented([], { variant: "strip" }).empty("No tabs");
    tabs.segmentLabels(["General", "Advanced"]);
    expect(tabs.getSegmentLabels()).toEqual(["General", "Advanced"]);
    expect(tabs.getValue()).toBe("General");
    tabs.value("Advanced");
    tabs.segmentLabels(["Advanced", "Extra"]);
    expect(tabs.getValue()).toBe("Advanced");
    expect(roles(tabs).filter((r) => r === "tab")).toHaveLength(2);
    tabs.segmentLabels(["One"]);
    expect(tabs.getValue()).toBe("One");
    expect(roles(tabs).filter((r) => r === "tab")).toHaveLength(1);
  });

  test("TabbedPane: the same, its panes left alone", () => {
    const pane = new TabbedPane();
    pane.tabLabels(["A", "B"]);
    expect(pane.getTabLabels()).toEqual(["A", "B"]);
    expect(pane.getValue()).toBe("A");
  });

  test("Segmented: replaces its segments", () => {
    const seg = new Segmented([{ value: "all", label: "All" }]);
    seg.segmentLabels(["Open", "Done"]);
    expect(seg.getSegmentLabels()).toEqual(["Open", "Done"]);
    expect(seg.getValue()).toBe("Open");
    expect(seg.childNodes).toHaveLength(2);
  });

  test("Sidebar: one group of rows", () => {
    const rail = new Sidebar();
    rail.itemLabels(["Inbox", "Sent"]);
    expect(rail.getItemLabels()).toEqual(["Inbox", "Sent"]);
    rail.itemLabels([]);
    expect(rail.getItemLabels()).toEqual([]);
  });
});
