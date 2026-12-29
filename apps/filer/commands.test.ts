import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Box, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { signal } from "../../sdk/std/signal.ts";
import { buildFilerView, type FilerDocumentTab } from "./view.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "filer-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "filer-commands");
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function tab(id: string): FilerDocumentTab {
  return { id, title: signal(id), icon: signal("px-folder"), pane: new Box() };
}

function build(calls: string[]) {
  const tabs = signal<readonly FilerDocumentTab[]>([tab("a"), tab("b"), tab("c")]);
  const activeTab = signal<string | null>("a");
  const navState = signal({ back: false, forward: false, up: false });
  const canRename = signal(false);
  const win = recordingWindow();
  const view = buildFilerView(win, {
    treeRoots: () => [{ id: "/Home", label: "Home", icon: "folder" }],
    treeExpanded: () => new Set(),
    onTreeSelect() {},
    onTreeToggle() {},
    onTreeContext() {},
    initialPath: "/Home",
    tabs,
    activeTab,
    onNewTab: () => calls.push("new"),
    onCloseTab: (id) => calls.push(`close:${id}`),
    onAdoptTab() {},
    windowHost: () => {},
    preview: new Box(),
    onBack: () => calls.push("back"),
    onForward: () => calls.push("forward"),
    onUp: () => calls.push("up"),
    navState,
    onFindReveal() {},
    lookInside: null,
    onLookInside: () => Promise.resolve(false),
    onFindOpen() {},
    canRename,
    onRename: () => calls.push("rename"),
  });
  return { win, view, activeTab, navState, canRename };
}

test("Filer declares its commands, an empty title list and its default toolbar", () => {
  const { win } = build([]);
  const spec: Array<[string, string, string[]]> = [
    ["filer.back", "Back", ["mod+["]],
    ["filer.forward", "Forward", ["mod+]"]],
    ["filer.up", "Enclosing Folder", ["mod+arrowup"]],
    ["filer.rename", "Rename", ["f2"]],
    ["filer.find", "Find…", ["mod+f"]],
    ["filer.new-tab", "New Tab", ["mod+t"]],
    ["filer.close-tab", "Close Tab", ["mod+w"]],
    ["filer.next-tab", "Next Tab", ["ctrl+tab"]],
    ["filer.previous-tab", "Previous Tab", ["ctrl+shift+tab"]],
    ["filer.view-list", "as List", []],
    ["filer.view-icons", "as Icons", []],
    ["filer.view-columns", "as Columns", []],
  ];
  for (const [id, label, chords] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "Filer declares its commands, an empty title list and the old toolbar as default requires win.command(id)",
    );
    expect([id, command.getLabel(), command.getShortcuts()]).toEqual([id, label, chords]);
  }
  expect(win.getTitleCommands()).toEqual([]);
  expect(win.toolbarEntries()).toEqual([
    "filer.back",
    "filer.forward",
    "filer.up",
    "filer.path",
    "filer.view",
    "filer.find",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["filer.path", "filer.view"]);
  // One command per chord.
  const seen = new Map<string, string>();
  for (const command of win.commands())
    for (const chord of command.getShortcuts()) {
      expect([chord, seen.get(chord)]).toEqual([chord, undefined]);
      seen.set(chord, command.id);
    }
});

test("navigation commands call the tab's history and follow what it allows", () => {
  const calls: string[] = [];
  const { win, navState } = build(calls);
  const back = requiredFixtureValue(
    win.command("filer.back"),
    'navigation commands call the tab\'s history and follow what it allows requires win.command("filer.back")',
  );
  const up = requiredFixtureValue(
    win.command("filer.up"),
    'navigation commands call the tab\'s history and follow what it allows requires win.command("filer.up")',
  );
  expect([back.isEnabled(), up.isEnabled()]).toEqual([false, false]);
  navState.set({ back: true, forward: false, up: true });
  expect([
    back.isEnabled(),
    requiredFixtureValue(
      win.command("filer.forward"),
      'navigation commands call the tab\'s history and follow what it allows requires win.command("filer.forward")',
    ).isEnabled(),
    up.isEnabled(),
  ]).toEqual([true, false, true]);
  back.run();
  up.run();
  expect(calls).toEqual(["back", "up"]);
});

test("Rename is there while a file that may be renamed is selected", () => {
  const calls: string[] = [];
  const { win, canRename } = build(calls);
  const rename = requiredFixtureValue(win.command("filer.rename"), "Filer's Rename");
  expect(rename.isEnabled()).toBe(false);
  canRename.set(true);
  expect(rename.isEnabled()).toBe(true);
  rename.run();
  expect(calls).toEqual(["rename"]);
});

test("Find opens the closed Find panel and leaves an open one open", () => {
  const { win, view } = build([]);
  expect(view.handle.findVisible.get()).toBe(false);
  expect(view.handle.dock.isPanelVisible("places")).toBe(true);
  const find = requiredFixtureValue(
    win.command("filer.find"),
    'Find opens the closed Find panel and leaves an open one open requires win.command("filer.find")',
  );
  find.run();
  expect(view.handle.findVisible.get()).toBe(true);
  find.run();
  expect(view.handle.findVisible.get()).toBe(true);
  // Find opens as a tab beside Places, on the left.
  const root = view.handle.dock.value().root;
  expect(root.kind === "split" && root.children[0]).toEqual({
    kind: "tabs",
    panels: ["places", "find"],
    active: "find",
  });
  view.handle.dock.close("find");
  expect(view.handle.findVisible.get()).toBe(false);
  view.handle.dock.toggle("find");
  expect(view.handle.findVisible.get()).toBe(true);
});

test("view commands are radios that follow and set the view mode", () => {
  const { win, view } = build([]);
  const ids = ["filer.view-list", "filer.view-icons", "filer.view-columns"];
  expect(
    ids.map((id) =>
      requiredFixtureValue(
        win.command(id),
        "view commands are radios that follow and set the view mode requires win.command(id)",
      ).getIndicator(),
    ),
  ).toEqual(["radio", "radio", "radio"]);
  expect(
    ids.map((id) =>
      requiredFixtureValue(
        win.command(id),
        "view commands are radios that follow and set the view mode requires win.command(id)",
      ).isChecked(),
    ),
  ).toEqual([false, true, false]);
  requiredFixtureValue(
    win.command("filer.view-columns"),
    'view commands are radios that follow and set the view mode requires win.command("filer.view-columns")',
  ).run();
  expect(view.handle.viewMode.get()).toBe("columns");
  expect(
    ids.map((id) =>
      requiredFixtureValue(
        win.command(id),
        "view commands are radios that follow and set the view mode requires win.command(id)",
      ).isChecked(),
    ),
  ).toEqual([false, false, true]);
});

test("tab commands open, close and step through the tabs", () => {
  const calls: string[] = [];
  const { win, activeTab } = build(calls);
  requiredFixtureValue(
    win.command("filer.new-tab"),
    'tab commands open, close and step through the tabs requires win.command("filer.new-tab")',
  ).run();
  requiredFixtureValue(
    win.command("filer.close-tab"),
    'tab commands open, close and step through the tabs requires win.command("filer.close-tab")',
  ).run();
  expect(calls).toEqual(["new", "close:a"]);
  requiredFixtureValue(
    win.command("filer.next-tab"),
    'tab commands open, close and step through the tabs requires win.command("filer.next-tab")',
  ).run();
  expect(activeTab.get()).toBe("b");
  requiredFixtureValue(
    win.command("filer.previous-tab"),
    'tab commands open, close and step through the tabs requires win.command("filer.previous-tab")',
  ).run();
  requiredFixtureValue(
    win.command("filer.previous-tab"),
    'tab commands open, close and step through the tabs requires win.command("filer.previous-tab")',
  ).run();
  expect(activeTab.get()).toBe("c");
});

for (const route of ["back", "new-tab"] as const) {
  test(`Filer ${route} retains native callback completion through window disposal`, async () => {
    const host = recordingEnvironment();
    const window = new Window({ frame: { name: `filer-${route}-completion` } });
    host.environment.mount(window);
    const { promise: completion, reject } = Promise.withResolvers<undefined>();
    const receivers: unknown[] = [];
    function action(this: unknown) {
      receivers.push(this);
      return completion;
    }
    const callbacks = {
      treeRoots: () => [],
      treeExpanded: () => new Set<string>(),
      onTreeSelect() {},
      onTreeToggle() {},
      onTreeContext() {},
      initialPath: "/",
      tabs: signal<readonly FilerDocumentTab[]>([tab("a")]),
      activeTab: signal<string | null>("a"),
      onNewTab: action,
      onCloseTab() {},
      onAdoptTab() {},
      windowHost() {},
      preview: new Box(),
      onBack: action,
      onForward() {},
      onUp() {},
      navState: signal({ back: true, forward: false, up: false }),
      canRename: signal(false),
      onRename() {},
    };
    buildFilerView(window, callbacks);
    windowSystem(window).reveal(false);
    window.visible(true).activate();
    window.flush();
    const button = requiredFixtureValue(
      window.command(`filer.${route}`),
      "Filer declares its navigation command",
    ).toolButton();
    window.child(button);
    window.flush();
    try {
      host.renderer.emit({
        type: "press",
        id: button.id,
        button: 0,
        clientX: 0,
        clientY: 0,
        clickCount: 1,
        pointerType: "mouse",
        bounds: { left: 0, top: 0, right: 32, bottom: 32, width: 32, height: 32 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      });
      expect(receivers).toEqual([callbacks]);
      let finished = false;
      const settled = host.environment.retirement.settled().then(
        () => {
          finished = true;
        },
        (error: unknown) => {
          finished = true;
          return error;
        },
      );
      await Promise.resolve();
      expect(finished).toBe(false);
      window.dispose();
      const failure = new Error(`Filer ${route} failed`);
      reject(failure);
      expect(await settled).toBe(failure);
    } finally {
      window.dispose();
      host.environment.dispose();
    }
  });
}
