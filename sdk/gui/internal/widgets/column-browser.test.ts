import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { ColumnBrowser, columnArrowIndex, type ColumnBrowserColumn } from "./column-browser.ts";
import { ListView } from "./list-view.ts";
import { Text } from "./text.ts";
import { signal } from "../../../std/signal.ts";

test("column arrows skip entries they may not land on", () => {
  const rows = [{}, { landable: false }, { landable: false }, { landable: true }];
  expect(columnArrowIndex(rows, 0, 1)).toBe(3);
  expect(columnArrowIndex(rows, 3, -1)).toBe(0);
  expect(columnArrowIndex(rows, -1, 1)).toBe(0);
  expect(columnArrowIndex([{ landable: false }, {}], -1, 1)).toBe(1);
  expect(columnArrowIndex(rows, 3, 1)).toBeNull();
  expect(columnArrowIndex([], -1, 1)).toBeNull();
});

const root: ColumnBrowserColumn = {
  id: "/",
  label: "Root",
  items: [
    { id: "/docs", label: "docs", branch: true },
    { id: "/a.txt", label: "a.txt", landable: false, muted: true },
    { id: "/b.txt", label: "b.txt" },
  ],
};
const docs: ColumnBrowserColumn = {
  id: "/docs",
  label: "docs",
  items: [{ id: "/docs/c.txt", label: "c.txt" }],
};

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

test("a column whose list stays the same keeps its widget; arrows move through the stack", () => {
  const renderer = new RecordingRenderer();
  const browser = new ColumnBrowser();
  const mounted = widgetKernel(browser).mount(renderer, "browser");
  const focused: string[] = [];
  browser.onFocusRequest((id) => focused.push(id));

  browser.columns([root]);
  const first = browser.columnWidget("/");
  browser.columns([root, docs]);
  expect(browser.columnWidget("/")).toBe(first);
  expect(browser.columnWidget("/docs")).not.toBeNull();

  // Down from nothing lands on the first entry; Down from docs skips a.txt.
  expect(browser.handleKey({ key: "ArrowDown" })).toBe(true);
  browser.focusedItem("/docs");
  browser.handleKey({ key: "ArrowDown" });
  // Right goes into the column docs opened; Left comes back to docs.
  browser.handleKey({ key: "ArrowRight" });
  browser.focusedItem("/docs/c.txt");
  browser.handleKey({ key: "ArrowLeft" });
  expect(focused).toEqual(["/docs", "/b.txt", "/docs/c.txt", "/docs"]);
  expect(browser.handleKey({ key: "ArrowLeft", metaKey: true })).toBe(false);

  // Dropping the second column disposes it.
  const second = requiredFixtureValue(
    browser.columnWidget("/docs"),
    'a column whose list stays the same keeps its widget; arrows move through the stack requires browser.columnWidget("/docs")',
  );
  browser.columns([root]);
  expect(second.lifecycle).toBe("disposed");
  expect(descendants(browser).some((node) => node === first)).toBe(true);
  mounted.unmount();
});

test("a large column keeps only nearby rows and reveals distant keyboard targets", () => {
  const items = Array.from({ length: 100_000 }, (_, index) => ({
    id: String(index),
    label: `Item ${String(index)}`,
  }));
  items[80_000] = { id: "80000", label: "Zebra" };
  const browser = new ColumnBrowser();
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(browser).mount(renderer, "large-column");
  const focused: string[] = [];
  browser.onFocusRequest((id) => focused.push(id));
  browser.columns([{ id: "root", label: "Root", items }]);
  const list = requiredFixtureValue(
    browser.columnWidget("root"),
    'a large column keeps only nearby rows and reveals distant keyboard targets requires browser.columnWidget("root")',
  ).childNodes[0] as ListView<string>;
  expect(list.visibleRange().end).toBeLessThan(40);
  browser.revealItem("99999");
  expect(list.visibleRange().start).toBeGreaterThan(99_900);
  browser.focusedItem("99999");
  expect(browser.handleKey({ key: "Home" })).toBe(true);
  expect(focused).toEqual(["0"]);
  expect(list.visibleRange().start).toBe(0);
  browser.focusedItem("0");
  renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 200, bottom: 240, width: 200, height: 240 },
  });
  expect(browser.handleKey({ key: "PageDown" })).toBe(true);
  const pageTarget = Number(focused.at(-1));
  expect(pageTarget).toBeGreaterThan(0);
  browser.focusedItem(String(pageTarget));
  renderer.commandResults.push({
    type: "rect",
    rect: { left: 0, top: 0, right: 200, bottom: 240, width: 200, height: 240 },
  });
  expect(browser.handleKey({ key: "PageUp" })).toBe(true);
  expect(focused.at(-1)).toBe("0");
  expect(browser.handleKey({ key: "Z" })).toBe(true);
  expect(focused.at(-1)).toBe("80000");
  expect(list.visibleRange().start).toBeGreaterThan(79_900);
  expect(browser.handleKey({ key: "Q" })).toBe(false);
  mounted.dispose();
});

test("ColumnBrowser adapts column width on narrow containers (< 480px) and restores desktop width", () => {
  const renderer = new RecordingRenderer();
  const browser = new ColumnBrowser();
  const mounted = widgetKernel(browser).mount(renderer, "narrow-browser");
  browser.columns([root]);

  // Narrow with 1 column: fills full 390px container.
  renderer.emit({ type: "resize", id: browser.id, width: 390, height: 600 });
  expect(browser._effectiveColumnWidth()).toBe(390);
  expect(
    widgetKernel(requiredFixtureValue(browser.columnWidget("/"), "expected root column")).state
      .layout.width,
  ).toEqual({
    unit: "px",
    value: 390,
  });

  // Narrow with 2 columns: clamps to 85% (331px) so parent column peeks on the left.
  browser.columns([root, docs]);
  expect(browser._effectiveColumnWidth()).toBe(331);
  expect(
    widgetKernel(requiredFixtureValue(browser.columnWidget("/docs"), "expected docs column")).state
      .layout.width,
  ).toEqual({
    unit: "px",
    value: 331,
  });

  // Widening to desktop (>= 480px) restores configured 200px column width.
  renderer.emit({ type: "resize", id: browser.id, width: 640, height: 600 });
  expect(browser._effectiveColumnWidth()).toBe(200);
  expect(
    widgetKernel(requiredFixtureValue(browser.columnWidget("/docs"), "expected docs column")).state
      .layout.width,
  ).toEqual({
    unit: "px",
    value: 200,
  });
  mounted.dispose();
});

test("bound columns and selection follow; new icons keep their rows", () => {
  const stack = signal([docs]);
  const chosen = signal<readonly string[]>([]);
  const browser = new ColumnBrowser().bindColumns(stack).bindSelectedItems(chosen);
  const mounted = widgetKernel(browser).mount(new RecordingRenderer(), "browser");
  const row = browser.itemWidget("/docs/c.txt");
  expect(row).not.toBeNull();
  stack.set([{ ...docs, items: [{ id: "/docs/c.txt", label: "c.txt", icon: "file" }] }]);
  expect(browser.itemWidget("/docs/c.txt")).toBe(row);
  stack.set([{ ...docs, items: [{ id: "/docs/c.txt", label: "renamed.txt", icon: "file" }] }]);
  expect(browser.itemWidget("/docs/c.txt")).not.toBe(row);
  chosen.set(["/docs/c.txt"]);
  expect(browser.getSelectedItems()).toEqual(["/docs/c.txt"]);
  browser.columns(null).selectedItems(null);
  expect(browser.getColumns()).toEqual([]);
  expect(browser.getSelectedItems()).toEqual([]);
  mounted.unmount();
});

test("a column keeps its scroll and its rows when entries in it change", () => {
  const items = Array.from({ length: 300 }, (_, index) => ({
    id: String(index),
    label: `Item ${String(index)}`,
  }));
  const asked: string[] = [];
  const browser = new ColumnBrowser().onRowNeeded(({ item, row }) => {
    asked.push(item.id);
    row.child(new Text(item.label));
  });
  const mounted = widgetKernel(browser).mount(new RecordingRenderer(), "browser");
  browser.columns([{ id: "root", label: "Root", items }]);
  const list = () => browser.columnWidget("root")?.childNodes[0] as ListView<string>;
  const first = list();
  browser.revealItem("200");
  const range = first.visibleRange();
  expect(range.start).toBeGreaterThan(150);
  const [kept, changed] = [browser.itemWidget("200"), browser.itemWidget("201")];
  expect(kept).not.toBeNull();
  asked.length = 0;
  browser.columns([
    {
      id: "root",
      label: "Root",
      items: items.map((item) => (item.id === "201" ? { ...item, label: "Renamed" } : item)),
    },
  ]);
  expect(list()).toBe(first);
  expect(first.visibleRange()).toEqual(range);
  expect(asked).toEqual(["201"]);
  expect(browser.itemWidget("200")).toBe(kept);
  expect(browser.itemWidget("201")).not.toBe(changed);
  expect(changed?.lifecycle).toBe("disposed");
  mounted.dispose();
});

test("arrowKeys: the browser moves and opens by itself; off, it leaves every key", () => {
  const renderer = new RecordingRenderer();
  const browser = new ColumnBrowser().columns([root, docs]).focusedItem("/docs");
  const focused: string[] = [];
  const opened: string[] = [];
  browser.onFocusRequest((id) => focused.push(id));
  browser.onItemPress((press) => {
    if (press.clickCount === 2) opened.push(`${press.column} ${press.id}`);
  });
  const mounted = widgetKernel(browser).mount(renderer, "browser");
  const press = (key: string) =>
    renderer.emit({
      type: "key",
      id: requiredFixtureValue(renderer.mounts[0], "a mounted browser").root.id,
      kind: "down",
      key,
      code: key,
      repeat: false,
      composing: false,
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
  press("ArrowRight");
  expect(focused).toEqual([]);
  browser.arrowKeys();
  press("ArrowRight");
  press("Enter");
  expect(focused).toEqual(["/docs/c.txt"]);
  expect(opened).toEqual(["/ /docs"]);
  browser.arrowKeys(false);
  press("Enter");
  expect(opened).toHaveLength(1);
  mounted.unmount();
});
