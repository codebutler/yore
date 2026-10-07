import { afterEach, beforeEach, expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { installDesktopArea } from "../../../platform/desktop-area.ts";
import { recordingWindowEnvironment } from "../../test-environment.ts";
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
import { DocumentLayout, type DocumentWindowRequest } from "./document-layout.ts";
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
let releaseStorage = () => {};
beforeEach(() => {
  values = new Map();
  releaseStorage = bindTestStorage(values);
});
afterEach(() => releaseStorage());

const stored = () => parseStoredLayout(values.get(STORE));
const store = (value: StoredDocumentLayout) => values.set(STORE, serializeStoredLayout(value));
const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

function harness() {
  const env = recordingWindowEnvironment(1600, 1000);
  const opened: DocumentWindowRequest[] = [];
  let hold: Promise<void> = Promise.resolve();
  const mount = (
    name: string,
    ids: string[],
    options: { persistKey?: string; host?: boolean } = {},
  ) => {
    const list = signal<readonly Doc[]>(ids.map(doc));
    const active = signal<string | null>(ids[0] ?? null);
    const layout = new DocumentLayout<Doc>({ key: "k", persistKey: options.persistKey })
      .bindTabs(list)
      .bindActiveTab(active)
      .pane(() => new Box());
    if (options.host)
      layout.windowHost({
        open: (request) => {
          opened.push(request);
          return hold;
        },
      });
    const win = new Window({ frame: { name } }).child(layout);
    env.environment.mount(win);
    return { win, layout, list, active };
  };
  return {
    env,
    opened,
    mount,
    flush: () => env.scheduler.flush(),
    holdOpens: (promise: Promise<void>) => (hold = promise),
  };
}

test("a user split is written under the persist key", async () => {
  const h = harness();
  const main = h.mount("A", ["x", "y", "z"], { persistKey: "p" });
  h.flush();
  main.layout.splitTab("y", "right");
  await settle();
  expect(shape(stored()!.main.root)).toEqual(shape(main.layout.value().root));
  expect(stored()!.main.root.kind).toBe("split");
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
  let release!: () => void;
  h.holdOpens(new Promise((resolve) => (release = resolve)));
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
  release();
  await done;
  // A window that never took its tabs leaves them in the main grid.
  expect(tabsIn(main.layout.value()).sort()).toEqual(["w1", "w2", "w3", "x"]);
  await settle();
  expect(values.get(STORE)).not.toBe(before);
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
  const value = stored()!;
  expect(tabsIn(value.main)).toEqual(["x"]);
  expect(value.windows).toHaveLength(1);
  expect(value.windows[0]!.rect).toEqual({ x: 100, y: 50, width: 400, height: 300 });
  expect(tabsIn(value.windows[0]!.value)).toEqual(["e", "f"]);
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
    expect(stored()!.windows[0]!.rect).toEqual({ x: 120, y: 80, width: 500, height: 320 });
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
  let release!: () => void;
  h.holdOpens(new Promise((resolve) => (release = resolve)));
  const main = h.mount("A", ["x", "w1"], { persistKey: "p", host: true });
  const done = main.layout.restore();
  h.flush();
  expect(h.opened).toHaveLength(1);
  main.win.dispose();
  release();
  const outcome = await Promise.race([
    done.then(
      () => "resolved",
      (error: unknown) => `rejected: ${String(error)}`,
    ),
    new Promise((resolve) => setTimeout(() => resolve("pending"), 50)),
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
  const layout = new DocumentLayout<Doc>({ key: "k", persistKey: "p" })
    .bindTabs(signal<readonly Doc[]>([doc("x"), doc("w1")]))
    .pane((tab) => {
      built.push(tab.id);
      return new Box();
    })
    .windowHost({ open: () => Promise.resolve() });
  const done = layout.restore();
  const before = built.length;
  layout.dispose();
  const outcome = await Promise.race([
    done.then(() => "resolved"),
    new Promise((resolve) => setTimeout(() => resolve("pending"), 50)),
  ]);
  expect(outcome).toBe("resolved");
  expect(built.length).toBe(before);
});
