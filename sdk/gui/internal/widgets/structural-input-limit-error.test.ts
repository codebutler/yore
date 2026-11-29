import { expect, test } from "bun:test";
import { DocumentTabs } from "./document-tabs.ts";
import { DockLayout } from "./dock-layout.ts";
import { Segmented } from "./segmented.ts";
import { StructuralInputLimitError } from "./structural-input-limit-error.ts";
import { TabbedPane } from "./tabbed-pane.ts";
import { ToolPalette } from "./tool-palette.ts";

const labels = Array.from({ length: 129 }, (_, i) => `item-${String(i)}`);

test("structural controls reject oversized lists before replacing normal content", () => {
  const segments = new Segmented().segmentLabels(["one", "two"]);
  expect(() => segments.segmentLabels(labels)).toThrow(StructuralInputLimitError);
  expect(segments.getSegmentLabels()).toEqual(["one", "two"]);

  const pane = new TabbedPane().tabLabels(["one", "two"]);
  expect(() => pane.tabLabels(labels)).toThrow(
    "TabbedPane accepts at most 128 items; received 129",
  );
  expect(pane.getTabLabels()).toEqual(["one", "two"]);

  const docs = new DocumentTabs().tabs([{ id: "one", title: "One" }]);
  expect(() => docs.tabs(labels.map((id) => ({ id, title: id })))).toThrow(
    StructuralInputLimitError,
  );
  expect(docs.getTabs()).toHaveLength(1);

  const tools = new ToolPalette().groups([{ items: [{ id: "one", label: "One", icon: "file" }] }]);
  expect(() =>
    tools.groups([{ items: labels.map((id) => ({ id, label: id, icon: "file" })) }]),
  ).toThrow(StructuralInputLimitError);

  const dock = new DockLayout();
  expect(() => dock.panelNames(labels)).toThrow(
    "DockLayout accepts at most 64 items; received 129",
  );
  expect(dock.getPanelNames()).toEqual([]);
});
