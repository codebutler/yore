import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import { Box, Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { signal } from "../../sdk/std/signal.ts";
import { buildFilerView, type FilerDocumentTab } from "./view.ts";

function recordingWindow(): Window {
  const root = new Window({ frame: { name: "filer-commands", noTitlebar: true, noResize: true } });
  const mounted = root.mount(new RecordingRenderer(), "filer-commands");
  root.own(() => mounted.unmount());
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
    onFindOpen() {},
  });
  return { win, view, activeTab, navState };
}

test("Filer declares its commands, an empty title list and its default toolbar", () => {
  const { win } = build([]);
  const spec: Array<[string, string, string[]]> = [
    ["filer.back", "Back", ["mod+["]],
    ["filer.forward", "Forward", ["mod+]"]],
    ["filer.up", "Enclosing Folder", ["mod+arrowup"]],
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
    const command = win.command(id)!;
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
  const back = win.command("filer.back")!;
  const up = win.command("filer.up")!;
  expect([back.isEnabled(), up.isEnabled()]).toEqual([false, false]);
  navState.set({ back: true, forward: false, up: true });
  expect([back.isEnabled(), win.command("filer.forward")!.isEnabled(), up.isEnabled()]).toEqual([
    true,
    false,
    true,
  ]);
  back.run();
  up.run();
  expect(calls).toEqual(["back", "up"]);
});

test("Find opens the closed Find panel and leaves an open one open", () => {
  const { win, view } = build([]);
  expect(view.findVisible.get()).toBe(false);
  expect(view.dock.isPanelVisible("places")).toBe(true);
  const find = win.command("filer.find")!;
  find.run();
  expect(view.findVisible.get()).toBe(true);
  find.run();
  expect(view.findVisible.get()).toBe(true);
  // Find opens as a tab beside Places, on the left.
  const root = view.dock.value().root;
  expect(root.kind === "split" && root.children[0]).toEqual({
    kind: "tabs",
    panels: ["places", "find"],
    active: "find",
  });
  view.dock.close("find");
  expect(view.findVisible.get()).toBe(false);
  view.dock.toggle("find");
  expect(view.findVisible.get()).toBe(true);
});

test("view commands are radios that follow and set the view mode", () => {
  const { win, view } = build([]);
  const ids = ["filer.view-list", "filer.view-icons", "filer.view-columns"];
  expect(ids.map((id) => win.command(id)!.getIndicator())).toEqual(["radio", "radio", "radio"]);
  expect(ids.map((id) => win.command(id)!.isChecked())).toEqual([false, true, false]);
  win.command("filer.view-columns")!.run();
  expect(view.viewMode.get()).toBe("columns");
  expect(ids.map((id) => win.command(id)!.isChecked())).toEqual([false, false, true]);
});

test("tab commands open, close and step through the tabs", () => {
  const calls: string[] = [];
  const { win, activeTab } = build(calls);
  win.command("filer.new-tab")!.run();
  win.command("filer.close-tab")!.run();
  expect(calls).toEqual(["new", "close:a"]);
  win.command("filer.next-tab")!.run();
  expect(activeTab.get()).toBe("b");
  win.command("filer.previous-tab")!.run();
  win.command("filer.previous-tab")!.run();
  expect(activeTab.get()).toBe("c");
});
