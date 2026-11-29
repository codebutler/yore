import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { ListView } from "./list-view.ts";
import { Sidebar } from "./sidebar.ts";
import { Text } from "./text.ts";

function walk(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(walk)];
}

test("large sidebars keep labels and show only a nearby row window", () => {
  const labels = Array.from({ length: 1000 }, (_, index) => `Row ${String(index)}`);
  const sidebar = new Sidebar().h(200).itemLabels(labels);
  const mounted = widgetKernel(sidebar).mount(new RecordingRenderer(), "large-sidebar");
  const list = walk(sidebar).find((node) => node instanceof ListView) as ListView<number>;
  expect(list.visibleRange().end).toBeLessThan(30);
  list.scrollToIndex(900);
  expect(list.visibleRange().start).toBeGreaterThan(850);
  expect(walk(sidebar).some((node) => widgetKernel(node).state.content.text === "Row 900")).toBe(
    true,
  );
  expect(sidebar.getItemLabels()).toHaveLength(1000);
  mounted.dispose();
});

test("many header-only groups are windowed and widget extras keep identity", () => {
  const groups = Array.from({ length: 1000 }, (_, index) => ({
    header: `Group ${String(index)}`,
    items: [],
  }));
  const sidebar = new Sidebar(groups).h(200);
  const mounted = widgetKernel(sidebar).mount(new RecordingRenderer(), "header-sidebar");
  expect(walk(sidebar).find((node) => node instanceof ListView)).toBeInstanceOf(ListView);
  mounted.dispose();
  const extra = new Box();
  const withExtra = new Sidebar([{ items: [], extra, header: "Extras" }, ...groups]).h(200);
  const extraMount = widgetKernel(withExtra).mount(new RecordingRenderer(), "extra-sidebar");
  const extraList = walk(withExtra).find((node) => node instanceof ListView) as ListView<number>;
  extraList.scrollToIndex(900);
  expect(extra.lifecycle).not.toBe("disposed");
  extraList.scrollToIndex(1);
  expect(walk(withExtra)).toContain(extra);
  extraMount.dispose();
  withExtra.dispose();
  expect(extra.lifecycle).toBe("disposed");
});

test("a Beacon-shaped thousand-feed sidebar keeps label and badge widgets alive", () => {
  const labels = Array.from({ length: 1000 }, (_, index) => new Text(`Feed ${String(index)}`));
  const badges = Array.from({ length: 1000 }, (_, index) => new Text(String(index)));
  const sidebar = new Sidebar([
    { items: [{ id: "all", label: new Text("All Items"), trailing: new Text("1") }] },
    {
      header: "Subscriptions",
      items: labels.map((label, index) => ({
        id: `feed:${String(index)}`,
        label,
        trailing: badges[index],
      })),
    },
    { header: "Discover", items: [{ id: "discover", label: new Text("Suggested") }] },
  ]).h(200);
  const mounted = widgetKernel(sidebar).mount(new RecordingRenderer(), "beacon-sidebar");
  const list = walk(sidebar).find((node) => node instanceof ListView) as ListView<number>;
  expect(list.visibleRange().end).toBeLessThan(30);
  list.scrollToIndex(900);
  expect(labels[0].lifecycle).not.toBe("disposed");
  expect(badges[0].lifecycle).not.toBe("disposed");
  expect(walk(sidebar)).toContain(labels[898]);
  list.scrollToIndex(2);
  expect(walk(sidebar)).toContain(labels[0]);
  expect(walk(sidebar)).toContain(badges[0]);
  mounted.dispose();
  sidebar.dispose();
  expect(labels[0].lifecycle).toBe("disposed");
});

test("Beacon feed labels with badges and trailing icons stay clipped on one line", () => {
  const label = "A very long feed title that cannot fit in the navigation rail";
  const sidebar = new Sidebar([
    {
      items: [
        { id: "feed", label, badgeCount: 17 },
        { id: "discover", label, trailingIcon: "plus" },
      ],
    },
  ]).w(180);
  const mounted = widgetKernel(sidebar).mount(new RecordingRenderer(), "long-feed-sidebar");
  const labels = walk(sidebar).filter((node) => widgetKernel(node).state.content.text === label);
  expect(labels).toHaveLength(2);
  for (const node of labels) {
    expect(widgetKernel(node).state.layout.overflowX).toBe("hidden");
    expect(widgetKernel(node).state.layout.overflowY).toBe("hidden");
    expect(widgetKernel(node).state.paint.typography.ellipsis).toBe(true);
    expect(widgetKernel(node).state.paint.typography.nowrap).toBe(true);
  }
  mounted.dispose();
});
