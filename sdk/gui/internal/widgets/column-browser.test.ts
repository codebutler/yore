import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { ColumnBrowser, columnArrowIndex, type ColumnBrowserColumn } from "./column-browser.ts";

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
  const mounted = browser.mount(renderer, "browser");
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
  const second = browser.columnWidget("/docs")!;
  browser.columns([root]);
  expect(second.lifecycle).toBe("disposed");
  expect(descendants(browser).some((node) => node === first)).toBe(true);
  mounted.unmount();
});
