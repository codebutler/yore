import { optionalTestKernel } from "../test-widget-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { TabbedPane } from "./tabbed-pane.ts";

test("TabbedPane binds pane visibility and activates tabs through retained events", () => {
  const current = signal<"pages" | "find">("pages");
  const pages = new Box();
  const find = new Box();
  const changes: string[] = [];
  const tabs = new TabbedPane(
    [
      { value: "pages", label: "Pages" },
      { value: "find", label: "Find" },
    ],
    { variant: "subtle" },
  )
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    })
    .pane("pages", pages)
    .pane("find", find)
    .onChange((value) => changes.push(value));

  expect(widgetKernel(tabs.strip).state.paint.recipe).toBe("tabs-subtle");
  expect(widgetKernel(tabs.strip).state.semantics.role).toBe("tablist");
  expect(pages.isHidden()).toBe(false);
  expect(find.isHidden()).toBe(true);

  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(tabs).mount(renderer, "root");
  const findTab = tabs.strip.childNodes[1];
  renderer.emit({
    type: "press",
    id: findTab.id,
    button: 0,
    clientX: 20,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });

  expect(current.get()).toBe("find");
  expect(changes).toEqual(["find"]);
  expect(pages.isHidden()).toBe(true);
  expect(find.isHidden()).toBe(false);
  mounted.dispose();
});

test("TabbedPane is one widget: its strip, then its pages", () => {
  const current = signal<"pages" | "find">("pages");
  const pages = new Box();
  const find = new Box();
  const tabs = new TabbedPane([
    { value: "pages", label: "Pages" },
    { value: "find", label: "Find" },
  ])
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    })
    .pane("pages", pages)
    .pane("find", find);

  expect(tabs.panes.childNodes).toEqual([pages, find]);
  expect(tabs.childNodes).toEqual([tabs.strip, tabs.panes]);
  expect(tabs.strip.childNodes).toHaveLength(2);
  expect(widgetKernel(tabs.panes).state.layout).toMatchObject({
    mode: "column",
    grow: 1,
    minHeight: { unit: "px", value: 0 },
  });
  // The host is an ordinary Box: a surface that wants another shape says so.
  expect(widgetKernel(tabs.panes.flexRow()).state.layout.mode).toBe("row");
});

test("TabbedPane defaults to the flat strip; its panes are unframed", () => {
  const current = signal<"a" | "b">("a");
  const plain = new TabbedPane([{ value: "a", label: "A" }])
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    });
  expect(widgetKernel(plain.strip).state.paint.recipe).toBe("tabs");
  expect(widgetKernel(plain.panes).state.paint.recipe).toBe("plain");
});

test("connected TabbedPane is opt-in; its panes carry the frame", () => {
  const current = signal<"a" | "b">("a");
  const connected = new TabbedPane(
    [
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ],
    { variant: "connected" },
  )
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    });
  expect(widgetKernel(connected.strip).state.paint.recipe).toBe("tabs-connected");
  expect(connected.strip.childNodes.map((tab) => widgetKernel(tab).state.paint.recipe)).toEqual([
    "tab-connected",
    "tab-connected",
  ]);
  expect(widgetKernel(connected.panes).state.paint.recipe).toBe("tab-panel");

  const bottom = new TabbedPane([{ value: "a", label: "A" }], {
    variant: "connected-bottom",
  });
  expect(widgetKernel(bottom.strip).state.paint.recipe).toBe("tabs-connected-bottom");
  expect(optionalTestKernel(bottom.strip.childNodes[0])?.state.paint.recipe).toBe(
    "tab-connected-bottom",
  );
  expect(widgetKernel(bottom.panes).state.paint.recipe).toBe("tab-panel-bottom");

  const subtle = new TabbedPane([{ value: "a", label: "A" }], { variant: "subtle" })
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    });
  expect(widgetKernel(subtle.panes).state.paint.recipe).toBe("plain");
  const strip = new TabbedPane([{ value: "a", label: "A" }], { variant: "strip" })
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    });
  expect(widgetKernel(strip.strip).state.paint.recipe).toBe("tabs");
  expect(widgetKernel(strip.panes).state.paint.recipe).toBe("plain");
});

test("a tab strip is one Tab stop and the arrow keys move the selection", () => {
  const current = signal<"a" | "b" | "c">("a");
  const changes: string[] = [];
  const tabs = new TabbedPane([
    { value: "a", label: "A" },
    { value: "b", label: "B" },
    { value: "c", label: "C" },
  ])
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    })
    .onChange((value) => changes.push(value));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(tabs).mount(renderer, "root");
  const [a, b, c] = tabs.strip.childNodes;
  const stops = () =>
    tabs.strip.childNodes.map((tab) => widgetKernel(tab).state.semantics.tabIndex);
  expect(stops()).toEqual([0, -1, -1]);

  const key = (id: typeof a.id, name: string) =>
    renderer.emit({
      type: "key",
      id,
      kind: "down",
      key: name,
      code: name,
      repeat: false,
      composing: false,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });

  key(a.id, "ArrowRight");
  expect(current.get()).toBe("b");
  expect(stops()).toEqual([-1, 0, -1]);
  expect(renderer.focusRequests.at(-1)?.id).toBe(b.id);

  key(b.id, "End");
  expect(current.get()).toBe("c");
  key(c.id, "ArrowRight"); // wraps
  expect(current.get()).toBe("a");
  key(a.id, "ArrowLeft"); // wraps back
  expect(current.get()).toBe("c");
  key(c.id, "Home");
  expect(current.get()).toBe("a");
  expect(changes).toEqual(["b", "c", "a", "c", "a"]);
  expect(renderer.focusRequests.at(-1)?.id).toBe(a.id);
  mounted.dispose();
});
