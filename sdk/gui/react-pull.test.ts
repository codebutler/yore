// React forms of the toolkit's pull-style APIs (sdk/gui/react.ts): rows a
// list asks for as they show, slots, and layout panes, rendered through
// portals into the widgets the toolkit hands over.

import { expect, test } from "bun:test";
import { RecordingRenderer } from "./widget-kernel.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { keySplice } from "./internal/react-pull.ts";
import { Box as BoxWidget } from "./internal/widgets/box.ts";
import type { DockLayout as DockLayoutWidget } from "./internal/widgets/dock-layout.ts";
import type { DocumentLayout as DocumentLayoutWidget } from "./internal/widgets/document-layout.ts";
import type { ListView as ListViewWidget } from "./internal/widgets/list-view.ts";
import type { Repeater as RepeaterWidget } from "./internal/widgets/repeater.ts";
import type { Select as SelectWidget } from "./internal/widgets/select.ts";
import { recordingEnvironment } from "./test-environment.ts";
import type { SplitView as SplitViewWidget } from "./internal/widgets/split-view.ts";
import type { TabbedPane as TabbedPaneWidget } from "./internal/widgets/tabbed-pane.ts";
import type { Widget } from "./internal/widgets/widget.ts";
import { dockLayout, dockSplit, dockTabs, dockCenter } from "./internal/dock-layout-model.ts";
import {
  Button,
  DockLayout,
  DocumentLayout,
  ListView,
  Repeater,
  Select,
  SplitView,
  TabbedPane,
  Text,
  createContext,
  createRoot,
  h,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "./react.ts";

function mountRoot() {
  const renderer = new RecordingRenderer();
  const container = new BoxWidget();
  const mounted = widgetKernel(container).mount(renderer, "root");
  const root = createRoot(container);
  return {
    renderer,
    container,
    root,
    dispose: () => {
      root.unmount();
      mounted.dispose();
    },
  };
}

function ref<W>(): RefObject<W | null> {
  return { current: null };
}

/** The text of a row (or pane): its first child's text. */
function textOf(widget: Widget): string {
  const first = widget.childNodes[0] as Widget | undefined;
  return first ? first.getText() : "";
}

const press = (renderer: RecordingRenderer, widget: Widget) =>
  renderer.emit({
    type: "press",
    id: widget.id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
    modifiers: { ctrl: false, meta: false, alt: false, shift: false },
  });

interface Item {
  readonly id: string;
  readonly label: string;
}

const items = (...ids: string[]): Item[] => ids.map((id) => ({ id, label: id.toUpperCase() }));

test("keySplice finds the one splice between two key lists", () => {
  expect(keySplice(["a", "b", "c"], ["a", "b", "c"])).toBeNull();
  expect(keySplice(["a", "b"], ["a", "b", "c"])).toEqual({ at: 2, removed: 0, keys: ["c"] });
  expect(keySplice(["a", "b", "c"], ["a", "c"])).toEqual({ at: 1, removed: 1, keys: [] });
  expect(keySplice(["a", "b", "c"], ["c", "b", "a"])).toEqual({
    at: 0,
    removed: 3,
    keys: ["c", "b", "a"],
  });
  expect(keySplice(["a", "b", "c", "d"], ["a", "c", "b", "d"])).toEqual({
    at: 1,
    removed: 2,
    keys: ["c", "b"],
  });
});

test("a long list builds only the rows it shows, and releases them as it scrolls", () => {
  const { renderer, root, dispose } = mountRoot();
  const list = ref<RepeaterWidget>();
  const all = Array.from({ length: 1000 }, (_, i) => ({
    id: `r${String(i)}`,
    label: `Row ${String(i)}`,
  }));
  root.render(
    h(Repeater, {
      ref: list,
      h: 100,
      scrollY: true,
      items: all,
      getKey: (item: Item) => item.id,
      renderRow: (item: Item) => h(Text, null, item.label),
    }),
  );
  const repeater = list.current;
  if (!repeater) throw new Error("no list");
  renderer.emit({ type: "resize", id: repeater.id, width: 320, height: 100 });
  const first = repeater.getRowWidgets() as Widget[];
  expect(first.length).toBeGreaterThan(0);
  expect(first.length).toBeLessThan(40);
  expect(textOf(first[0] as Widget)).toBe("Row 0");
  // Every row it shows has its content: the portal filled it in the same
  // synchronous flush as the scroll that asked for it.
  renderer.emit({
    type: "scroll",
    id: repeater.id,
    left: 0,
    top: 500 * 24,
    width: 320,
    height: 100,
  });
  const later = repeater.getRowWidgets() as Widget[];
  expect(later.length).toBeLessThan(40);
  const labels = later.map(textOf);
  expect(labels).toContain("Row 500");
  expect(labels.every((label) => label.startsWith("Row "))).toBe(true);
  // The rows it let go are gone (the tree disposed them after their
  // portals unmounted).
  expect(first.every((row) => row.lifecycle === "disposed")).toBe(true);
  dispose();
});

test("keyed rows move rather than rebuild; a change in one place is one splice", () => {
  const { root, dispose } = mountRoot();
  const list = ref<RepeaterWidget>();
  let mounts = 0;
  function Row(props: { item: Item }) {
    useLayoutEffect(() => {
      mounts++;
    }, []);
    return h(Text, null, props.item.label);
  }
  const render = (list_: Item[]) => {
    root.render(
      h(Repeater, {
        ref: list,
        h: 400,
        scrollY: true,
        items: list_,
        getKey: (item: Item) => item.id,
        renderRow: (item: Item) => h(Row, { item }),
      }),
    );
  };
  render(items("a", "b", "c"));
  const repeater = list.current;
  if (!repeater) throw new Error("no list");
  const splices: unknown[][] = [];
  const splice = repeater.spliceRowKeys.bind(repeater);
  repeater.spliceRowKeys = (at, removed, keys, expected) => {
    splices.push([at, removed, [...keys], expected]);
    return splice(at, removed, keys, expected);
  };
  const rowFor = (key: string) =>
    (repeater.getRowWidgets() as Widget[]).find((row) => textOf(row) === key.toUpperCase());
  const before = { a: rowFor("a"), b: rowFor("b"), c: rowFor("c") };
  expect(mounts).toBe(3);
  render(items("c", "a", "b"));
  expect(rowFor("a")).toBe(before.a);
  expect(rowFor("c")).toBe(before.c);
  expect(mounts).toBe(3);
  expect(repeater.getRowKeys()).toEqual(["c", "a", "b"]);
  render(items("c", "a", "b", "d"));
  expect(splices.at(-1)).toEqual([3, 0, ["d"], 3]);
  expect(mounts).toBe(4);
  render(items("c", "b", "d"));
  expect(splices.at(-1)).toEqual([1, 1, [], 4]);
  expect(before.a?.lifecycle).toBe("disposed");
  expect(repeater.getRowKeys()).toEqual(["c", "b", "d"]);
  dispose();
});

test("a row keeps its state across re-renders, and sees the tree's context", () => {
  const { renderer, root, dispose } = mountRoot();
  const Theme = createContext("light");
  const list = ref<ListViewWidget>();
  function Row(props: { item: Item }) {
    const theme = useContext(Theme);
    const [clicks, setClicks] = useState(0);
    return h(
      Button,
      {
        onClick: () => {
          setClicks(clicks + 1);
        },
      },
      `${props.item.label} ${theme} ${String(clicks)}`,
    );
  }
  const render = (theme: string, list_: Item[]) => {
    root.render(
      h(
        Theme.Provider,
        { value: theme },
        h(ListView, {
          ref: list,
          items: list_,
          getKey: (item: Item) => item.id,
          renderRow: (item: Item) => h(Row, { item }),
        }),
      ),
    );
  };
  render("light", items("a", "b"));
  const view = list.current;
  if (!view) throw new Error("no list");
  const buttonOf = (index: number) =>
    (view.getRowWidgets()[index] as Widget).childNodes[0] as Widget;
  expect(buttonOf(0).getText()).toBe("A light 0");
  press(renderer, buttonOf(1));
  expect(buttonOf(1).getText()).toBe("B light 1");
  // New item objects with the same keys, and a new context value.
  render("dark", items("a", "b"));
  expect(buttonOf(0).getText()).toBe("A dark 0");
  expect(buttonOf(1).getText()).toBe("B dark 1");
  dispose();
});

test("the pick is by key: given by a prop, reported with its item", () => {
  const { renderer, root, dispose } = mountRoot();
  const list = ref<ListViewWidget>();
  const picks: (string | null)[] = [];
  const render = (selected: string | null) => {
    root.render(
      h(ListView, {
        ref: list,
        items: items("a", "b", "c"),
        getKey: (item: Item) => item.id,
        renderRow: (item: Item) => h(Text, null, item.label),
        selectedKey: selected,
        onSelectionChange: (_key, item: Item | null) => {
          picks.push(item?.label ?? null);
        },
        rowProps: { padY: 1 },
      }),
    );
  };
  render("b");
  const view = list.current;
  if (!view) throw new Error("no list");
  expect(view.getSelectedKey()).toBe("b");
  render("c");
  expect(view.getSelectedKey()).toBe("c");
  const row = view.getRowWidgets()[0] as Widget;
  expect(widgetKernel(row).state.layout.paddingTop).toBe(1);
  press(renderer, row);
  expect(picks).toEqual(["A"]);
  expect(view.getSelectedKey()).toBe("a");
  dispose();
});

test("slots render into the widget's panes and leave when their prop does", () => {
  const { root, dispose } = mountRoot();
  const split = ref<SplitViewWidget>();
  const render = (b: ReactNode) => {
    root.render(
      h(SplitView, { ref: split, args: [{ defaultPx: 120 }], a: h(Text, null, "left"), b }),
    );
  };
  render(h(Text, null, "right"));
  const view = split.current;
  if (!view) throw new Error("no split");
  expect(textOf(view.paneA)).toBe("left");
  expect(textOf(view.paneB)).toBe("right");
  const right = view.paneB.childNodes[0] as Widget;
  render(undefined);
  expect(view.paneB.childNodes).toHaveLength(0);
  expect(right.lifecycle).toBe("disposed");
  expect(textOf(view.paneA)).toBe("left");
  dispose();
  expect(view.lifecycle).toBe("disposed");
});

test("tab pages mount by value and keep their state while hidden", () => {
  const { renderer, root, dispose } = mountRoot();
  const tabs = ref<TabbedPaneWidget>();
  function Counter() {
    const [n, setN] = useState(0);
    return h(
      Button,
      {
        onClick: () => {
          setN(n + 1);
        },
      },
      `count ${String(n)}`,
    );
  }
  const options = [
    { value: "one", label: "One" },
    { value: "two", label: "Two" },
  ];
  const render = (value: string, withTwo: boolean) => {
    root.render(
      h(TabbedPane, {
        ref: tabs,
        args: [options],
        value,
        pages: withTwo
          ? { one: h(Counter, null), two: h(Text, null, "second") }
          : { one: h(Counter, null) },
      }),
    );
  };
  render("one", true);
  const pane = tabs.current;
  if (!pane) throw new Error("no tabs");
  const pages = pane.panes.childNodes as Widget[];
  expect(pages).toHaveLength(2);
  const counter = (pages[0] as Widget).childNodes[0] as Widget;
  press(renderer, counter);
  render("two", true);
  render("one", true);
  expect(counter.getText()).toBe("count 1");
  const second = pages[1] as Widget;
  render("one", false);
  expect(second.lifecycle).toBe("disposed");
  expect(pane.panes.childNodes).toHaveLength(1);
  dispose();
});

test("a document layout's panes are rendered as its tabs first show", () => {
  const { root, dispose } = mountRoot();
  const layout = ref<DocumentLayoutWidget>();
  const tab = (id: string) => ({ id, title: id.toUpperCase() });
  const render = (list: { id: string; title: string }[], active: string) => {
    root.render(
      h(DocumentLayout, {
        ref: layout,
        tabs: list,
        activeTab: active,
        renderPane: (t: { id: string; title: string }) => h(Text, null, `pane ${t.title}`),
        emptyState: h(Text, null, "no documents"),
      }),
    );
  };
  render([tab("a"), tab("b")], "a");
  const docs = layout.current;
  if (!docs) throw new Error("no layout");
  expect(textOf(docs.paneFor("a") as Widget)).toBe("pane A");
  render([tab("a"), tab("b")], "b");
  expect(textOf(docs.paneFor("b") as Widget)).toBe("pane B");
  render([tab("b")], "b");
  expect(docs.paneFor("a")).toBeNull();
  expect(textOf(docs.paneFor("b") as Widget)).toBe("pane B");
  dispose();
});

test("a dock layout's panels and center are the tree's", () => {
  const { root, dispose } = mountRoot();
  const dock = ref<DockLayoutWidget>();
  const Label = createContext("?");
  function Panel() {
    return h(Text, null, `panel ${useContext(Label)}`);
  }
  const render = (label: string, title: string) => {
    root.render(
      h(
        Label.Provider,
        { value: label },
        h(DockLayout, {
          ref: dock,
          args: [
            {
              defaultLayout: dockLayout(
                dockSplit("row", [dockTabs(["out"]), dockCenter()], [1, 3]),
              ),
            },
          ],
          center: h(Text, null, "work"),
          panels: [{ id: "out", title, content: h(Panel, null) }],
        }),
      ),
    );
  };
  render("one", "Output");
  const layout = dock.current;
  if (!layout) throw new Error("no dock");
  expect(layout.isPanelVisible("out")).toBe(true);
  const texts: string[] = [];
  const walk = (node: Widget) => {
    if (node.kind === "text") texts.push(node.getText());
    for (const child of node.childNodes) walk(child as Widget);
  };
  walk(layout);
  expect(texts).toContain("panel one");
  expect(texts).toContain("work");
  render("two", "Log");
  texts.length = 0;
  walk(layout);
  expect(texts).toContain("panel two");
  dispose();
});

/** The first text under a widget, depth first. */
function firstText(node: Widget): string | null {
  const text = widgetKernel(node).state.content.text;
  if (typeof text === "string" && text !== "") return text;
  for (const child of node.childNodes) {
    const found = firstText(child as Widget);
    if (found !== null) return found;
  }
  return null;
}

test("a Select shows renderRow's row on its face and in its open list", () => {
  const { environment, renderer } = recordingEnvironment(400);
  const container = new BoxWidget();
  environment.mount(container);
  const root = createRoot(container);
  const select = ref<SelectWidget>();
  const picks: (string | number | null)[] = [];
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    const render = (selected: string) => {
      root.render(
        h(Select, {
          ref: select,
          items: items("a", "b", "c"),
          getKey: (item: Item) => item.id,
          renderRow: (item: Item) => h(Text, null, item.label),
          selectedKey: selected,
          onSelectionChange: (key) => {
            picks.push(key);
          },
        }),
      );
    };
    render("a");
    const drop = select.current;
    if (!drop) throw new Error("no select");
    expect(firstText(drop)).toBe("A");
    // A new pick gives the old face row back (disposed) and fills a new one.
    const faceA = (drop.childNodes[0] as Widget).childNodes[0] as Widget;
    render("b");
    expect(firstText(drop)).toBe("B");
    expect(faceA.lifecycle).toBe("disposed");
    // Open it: the open list's rows are renderRow's too.
    const bounds = { left: 0, top: 0, right: 120, bottom: 26, width: 120, height: 26 };
    const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
    renderer.commandResults.push({ type: "rect", rect: { ...bounds, bottom: 90, height: 90 } });
    renderer.emit({
      type: "press",
      id: drop.id,
      button: 0,
      clientX: 5,
      clientY: 5,
      clickCount: 1,
      bounds,
      modifiers,
    });
    const rows = drop.getRowWidgets() as Widget[];
    expect(rows.map(firstText)).toEqual(["A", "B", "C"]);
    // Pick the last row as a browser reports it: pointer down on the row,
    // then the press on its list.
    const row = rows[2] as Widget;
    renderer.emit({
      type: "pointer",
      id: row.id,
      phase: "down",
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 1,
      clientX: 5,
      clientY: 5,
      movementX: 0,
      movementY: 0,
      pressure: 0.5,
      bounds,
      modifiers,
    });
    renderer.emit({
      type: "press",
      id: (row.parent as Widget).id,
      button: 0,
      clientX: 5,
      clientY: 5,
      clickCount: 1,
      bounds,
      modifiers,
    });
    expect(picks).toEqual(["c"]);
    expect(firstText(drop)).toBe("C");
    expect(drop.getRowWidgets()).toEqual([]);
    expect(rows.every((r) => r.lifecycle === "disposed")).toBe(true);
    root.unmount();
  } finally {
    console.error = original;
  }
  expect(errors).toEqual([]);
});
