import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { beforeEach, expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { installDesktopArea } from "../../../platform/desktop-area.ts";
import {
  recordingEnvironment,
  recordingWindowEnvironment,
  recordingWindowHost,
} from "../../test-environment.ts";
import { memoryWidgetState } from "../host-services.ts";
import {
  activateTab,
  documentLayout,
  parseStoredLayout,
  serializeStoredLayout,
  splitTab,
  tabsIn,
  type DocTree,
  type DocumentLayoutValue,
  type StoredDocumentLayout,
} from "../document-layout-model.ts";
import { Box } from "./box.ts";
import type { DocumentLayoutTab } from "./document-tab-row.ts";
import { DocumentLayout, type DocumentTearOffRequest } from "./document-layout.ts";
import { Window, windowSystem } from "./window.ts";

interface Doc extends DocumentLayoutTab {
  readonly id: string;
  readonly title: string;
}
const doc = (id: string): Doc => ({ id, title: id.toUpperCase() });

function shape(node: DocTree): unknown {
  if (node.kind === "split") return { [node.axis]: node.children.map(shape) };
  return `${node.id}:${node.tabs.map((t) => (t === node.active ? `${t}*` : t)).join(",")}`;
}

const STORE = "yore-doc-layout.p";
let values: Map<string, string>;
beforeEach(() => {
  values = new Map();
});

const stored = () => parseStoredLayout(values.get(STORE));
const store = (value: StoredDocumentLayout) => values.set(STORE, serializeStoredLayout(value));
const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

/** Every environment a test makes keeps its widget state in `values`. */
function harness() {
  const env = recordingWindowEnvironment(1600, 1000, {
    host: { windows: recordingWindowHost().host, widgetState: memoryWidgetState(values) },
  });
  const opened: DocumentTearOffRequest[] = [];
  const mount = (
    name: string,
    ids: string[],
    options: { persistKey?: string; host?: boolean } = {},
  ) => {
    const list = signal<readonly Doc[]>(ids.map(doc));
    const active = signal<string | null>(ids[0] ?? null);
    const layout: DocumentLayout<Doc> = new DocumentLayout<Doc>({
      key: "k",
      persistKey: options.persistKey,
    })
      .bindTabs(list)
      .bindActiveTab(active);
    layout.onPaneNeeded((id) => layout.paneContent(id, new Box()));
    if (options.host) layout.onTearOff((request) => opened.push(request));
    const win = new Window({ frame: { name } }).child(layout);
    env.environment.mount(win);
    return { win, layout, list, active };
  };
  return {
    env,
    opened,
    mount,
    flush: () => {
      env.scheduler.flush();
    },
  };
}

test("a user split is written under the persist key", async () => {
  const h = harness();
  const main = h.mount("A", ["x", "y", "z"], { persistKey: "p" });
  h.flush();
  main.layout.splitTab("y", "right");
  await settle();
  expect(
    shape(
      requiredFixtureValue(
        stored(),
        "a user split is written under the persist key requires stored()",
      ).main.root,
    ),
  ).toEqual(shape(main.layout.value().root));
  expect(
    requiredFixtureValue(
      stored(),
      "a user split is written under the persist key requires stored()",
    ).main.root.kind,
  ).toBe("split");
});

test("restore reproduces the stored split and the focused group's active tab", async () => {
  const want: DocumentLayoutValue = activateTab(
    splitTab(documentLayout(["x", "y", "z"]), "y", "right"),
    "x",
  );
  store({ version: 1, main: want, windows: [] });
  const h = harness();
  const main = h.mount("A", ["z", "y", "x"], { persistKey: "p" });
  expect(main.layout.restoredTabs()).toEqual(tabsIn(want));
  const done = main.layout.restore();
  h.flush();
  await done;
  expect(shape(main.layout.value().root)).toEqual(shape(want.root));
  expect(main.layout.value().focusedGroup).toBe(want.focusedGroup);
  expect(main.active.get()).toBe("x");
});

test("restore drops a stored tab the app did not reopen", async () => {
  store({ version: 1, main: documentLayout(["x", "gone", "z"]), windows: [] });
  const h = harness();
  const main = h.mount("A", ["x", "z"], { persistKey: "p" });
  const done = main.layout.restore();
  h.flush();
  await done;
  expect(tabsIn(main.layout.value()).sort()).toEqual(["x", "z"]);
});

test("restore reopens each stored window that still has a tab, with its rect", async () => {
  store({
    version: 1,
    main: documentLayout(["x"]),
    windows: [
      { rect: { x: 10, y: 20, width: 400, height: 300 }, value: documentLayout(["w1"]) },
      { rect: { x: 30, y: 40, width: 500, height: 350 }, value: documentLayout(["w2", "w3"]) },
      { rect: { x: 50, y: 60, width: 500, height: 350 }, value: documentLayout(["gone"]) },
    ],
  });
  const h = harness();
  const main = h.mount("A", ["x", "w1", "w2", "w3"], { persistKey: "p", host: true });
  const before = values.get(STORE);
  const done = main.layout.restore();
  h.flush();
  // The tabs waiting for their window stay out of the main grid.
  expect(tabsIn(main.layout.value())).toEqual(["x"]);
  expect(h.opened.map((r) => [r.tab, r.restore?.tabs, r.rect])).toEqual([
    ["w1", ["w1"], { x: 10, y: 20, width: 400, height: 300 }],
    ["w2", ["w2", "w3"], { x: 30, y: 40, width: 500, height: 350 }],
  ]);
  // Nothing is written while windows are still reopening.
  main.layout.splitTab("x", "right");
  await settle();
  expect(values.get(STORE)).toBe(before);
  // No window takes its tabs: at the deadline they land in the main grid.
  h.env.scheduler.advance(10_000);
  await done;
  expect(tabsIn(main.layout.value()).sort()).toEqual(["w1", "w2", "w3", "x"]);
  await settle();
  expect(values.get(STORE)).not.toBe(before);
});

test("restore settles as soon as the reopened windows take their tabs", async () => {
  store({
    version: 1,
    main: documentLayout(["x"]),
    windows: [{ rect: { x: 10, y: 20, width: 400, height: 300 }, value: documentLayout(["w1"]) }],
  });
  const h = harness();
  const main = h.mount("A", ["x", "w1"], { persistKey: "p", host: true });
  let settled = false;
  const done = main.layout.restore().then(() => (settled = true));
  h.flush();
  expect(h.opened.map((r) => r.tab)).toEqual(["w1"]);
  await settle();
  expect(settled).toBe(false);
  // The program's window took w1: this layout's list no longer has it.
  const editor = h.mount("B", ["w1"]);
  main.list.set([doc("x")]);
  await done;
  expect(tabsIn(main.layout.value())).toEqual(["x"]);
  void editor;
});

test("another keyed layout with tabs is written as a window with its frame", async () => {
  const h = harness();
  const main = h.mount("A", ["x"], { persistKey: "p" });
  const editor = h.mount("B", ["e"]);
  const empty = h.mount("C", []);
  h.flush();
  editor.win.setGeometry({ left: 100, top: 50, width: 400, height: 300 });
  empty.win.setGeometry({ left: 0, top: 0, width: 300, height: 200 });
  editor.list.set([doc("e"), doc("f")]);
  await settle();
  const value = requiredFixtureValue(
    stored(),
    "another keyed layout with tabs is written as a window with its frame requires stored()",
  );
  expect(tabsIn(value.main)).toEqual(["x"]);
  expect(value.windows).toHaveLength(1);
  expect(value.windows[0].rect).toEqual({ x: 100, y: 50, width: 400, height: 300 });
  expect(tabsIn(value.windows[0].value)).toEqual(["e", "f"]);
  void main;
});

test("a maximized window is written at the frame it returns to", async () => {
  const h = harness();
  const main = h.mount("A", ["x"], { persistKey: "p" });
  const editor = h.mount("B", ["e"]);
  h.flush();
  editor.win.setGeometry({ left: 0, top: 0, width: 1600, height: 960 });
  const normal = { left: 120, top: 80, width: 500, height: 320 };
  const remove = installDesktopArea({
    workArea: () => ({ left: 0, top: 0, width: 1600, height: 960 }),
    normalFrame: (id) => (id === String(windowSystem(editor.win).frameId()) ? normal : null),
  });
  try {
    editor.list.set([doc("e"), doc("f")]);
    await settle();
    expect(
      requiredFixtureValue(
        stored(),
        "a maximized window is written at the frame it returns to requires stored()",
      ).windows[0].rect,
    ).toEqual({ x: 120, y: 80, width: 500, height: 320 });
  } finally {
    remove();
  }
  void main;
});

test("restore pulls a stored window inside the desktop's work area", async () => {
  store({
    version: 1,
    main: documentLayout(["x"]),
    windows: [{ rect: { x: 900, y: 800, width: 400, height: 300 }, value: documentLayout(["w1"]) }],
  });
  const remove = installDesktopArea({
    workArea: () => ({ left: 0, top: 0, width: 1600, height: 960 }),
    normalFrame: () => null,
  });
  try {
    const h = harness();
    const main = h.mount("A", ["x", "w1"], { persistKey: "p", host: true });
    const done = main.layout.restore();
    h.flush();
    expect(h.opened.map((r) => r.rect)).toEqual([{ x: 900, y: 660, width: 400, height: 300 }]);
    h.env.scheduler.advance(10_000);
    await done;
  } finally {
    remove();
  }
});

test("unreadable storage restores nothing and never throws", async () => {
  values.set(STORE, "{");
  const h = harness();
  const main = h.mount("A", ["x"], { persistKey: "p" });
  expect(main.layout.restoredTabs()).toEqual([]);
  const done = main.layout.restore();
  h.flush();
  await done;
  expect(tabsIn(main.layout.value())).toEqual(["x"]);
});

test("arrange places a layout's tabs as given", () => {
  const h = harness();
  const editor = h.mount("B", ["e", "f"]);
  const want = splitTab(documentLayout(["e", "f"]), "f", "bottom");
  editor.layout.arrange(want);
  expect(shape(editor.layout.value().root)).toEqual(shape(want.root));
});

test("a layout disposed while its windows reopen settles quietly", async () => {
  store({
    version: 1,
    main: documentLayout(["x"]),
    windows: [{ rect: { x: 10, y: 20, width: 400, height: 300 }, value: documentLayout(["w1"]) }],
  });
  const h = harness();
  const main = h.mount("A", ["x", "w1"], { persistKey: "p", host: true });
  const done = main.layout.restore();
  h.flush();
  expect(h.opened).toHaveLength(1);
  main.win.dispose();
  const outcome = await Promise.race([
    done.then(
      () => "resolved",
      (error: unknown) => `rejected: ${String(error)}`,
    ),
    new Promise((resolve) =>
      setTimeout(() => {
        resolve("pending");
      }, 50),
    ),
  ]);
  expect(outcome).toBe("resolved");
});

test("a restore that never mounts settles when the layout is disposed, building nothing after", async () => {
  store({
    version: 1,
    main: documentLayout(["x"]),
    windows: [{ rect: { x: 10, y: 20, width: 400, height: 300 }, value: documentLayout(["w1"]) }],
  });
  const built: string[] = [];
  const layout: DocumentLayout<Doc> = new DocumentLayout<Doc>({ key: "k", persistKey: "p" })
    .bindTabs(signal<readonly Doc[]>([doc("x"), doc("w1")]))
    .onTearOff(() => {});
  layout.onPaneNeeded((id) => {
    built.push(id);
    layout.paneContent(id, new Box());
  });
  const done = layout.restore();
  const before = built.length;
  layout.dispose();
  const outcome = await Promise.race([
    done.then(() => "resolved"),
    new Promise((resolve) =>
      setTimeout(() => {
        resolve("pending");
      }, 50),
    ),
  ]);
  expect(outcome).toBe("resolved");
  expect(built.length).toBe(before);
});

test("what is stored is read where the layout is shown: nothing before that", () => {
  return fixturePromise(() => {
    store({ version: 1, main: documentLayout(["x", "y"]), windows: [] });
    const layout = new DocumentLayout<Doc>({ key: "k", persistKey: "p" }).bindTabs(
      signal<readonly Doc[]>([doc("x"), doc("y")]),
    );
    layout.onPaneNeeded((id) => layout.paneContent(id, new Box()));
    expect(layout.restoredTabs()).toEqual([]);
    const h = harness();
    h.env.environment.mount(new Window({ frame: { name: "A" } }).child(layout));
    expect(layout.restoredTabs()).toEqual(["x", "y"]);
  });
});

test("a layout with no store keeps nothing and does not throw", async () => {
  const bare = recordingEnvironment(1600, true, { host: null });
  const list = signal<readonly Doc[]>([doc("x"), doc("y")]);
  const layout = new DocumentLayout<Doc>({ key: "k", persistKey: "p" }).bindTabs(list);
  layout.onPaneNeeded((id) => layout.paneContent(id, new Box()));
  bare.environment.mount(new Window({ frame: { name: "A" } }).child(layout));
  expect(layout.restoredTabs()).toEqual([]);
  layout.splitTab("y", "right");
  await settle();
  expect(values.size).toBe(0);
  bare.environment.dispose();
});
