import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { ListView } from "./list-view.ts";
import { Sidebar } from "./sidebar.ts";
import { StructuralInputLimitError } from "./structural-input-limit-error.ts";

function walk(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(walk)];
}

test("large sidebars keep labels and show only a nearby row window", () => {
  const labels = Array.from({ length: 1000 }, (_, index) => `Row ${index}`);
  const sidebar = new Sidebar().h(200).itemLabels(labels);
  const mounted = sidebar.mount(new RecordingRenderer(), "large-sidebar");
  const list = walk(sidebar).find((node) => node instanceof ListView) as ListView<number>;
  expect(list.visibleRange().end).toBeLessThan(30);
  list.scrollToIndex(900);
  expect(list.visibleRange().start).toBeGreaterThan(850);
  expect(walk(sidebar).some((node) => node.state.content.text === "Row 900")).toBe(true);
  expect(sidebar.getItemLabels()).toHaveLength(1000);
  mounted.dispose();
});

test("many header-only groups are windowed and widget extras are capped", () => {
  const groups = Array.from({ length: 1000 }, (_, index) => ({
    header: `Group ${index}`,
    items: [],
  }));
  const sidebar = new Sidebar(groups).h(200);
  const mounted = sidebar.mount(new RecordingRenderer(), "header-sidebar");
  expect(walk(sidebar).find((node) => node instanceof ListView)).toBeInstanceOf(ListView);
  mounted.dispose();
  expect(() => new Sidebar([{ items: [], extra: new Box(), header: "Extras" }, ...groups])).toThrow(
    StructuralInputLimitError,
  );
});
