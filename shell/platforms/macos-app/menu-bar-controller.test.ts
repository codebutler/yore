import { expect, test } from "bun:test";
import { Command } from "../../../sdk/gui/commands.ts";
import { Menu } from "../../../sdk/gui/toolkit.ts";
import type { MenuBarDescription } from "../../../sdk/platform/native/macos/menu-bar.ts";
import { signal } from "../../../sdk/std/signal.ts";
import { required } from "../../../sdk/std/testing/required.ts";
import {
  menuBarFor,
  menuBarWindowOf,
  startMenuBar,
  type MenuBarWindow,
} from "./menu-bar-controller.ts";

/** A window of these commands (a signal, as a `Window`'s are). */
function windowOf(commands: Command[]): MenuBarWindow & { add(command: Command): void } {
  const list = signal<readonly Command[]>(commands);
  return {
    commands: () => list.get(),
    getTitleCommands: () => [],
    add(command) {
      list.set([...list.get(), command]);
    },
  };
}

const cmd = (id: string, label: string, group = "") =>
  new Command(id, label).group(group).onRun(() => {});

/** The native app, recording each description pushed. */
function recorder() {
  const pushed: MenuBarDescription[] = [];
  return {
    pushed,
    host: {
      setMenu(json: string) {
        pushed.push(JSON.parse(json) as MenuBarDescription);
      },
    },
    last: () => required(pushed.at(-1), "menu-bar-controller.test: a pushed description"),
  };
}

const menu = (description: MenuBarDescription, title: string) =>
  required(
    description.menus.find((each) => each.title === title),
    `menu-bar-controller.test: the ${title} menu`,
  );

test("File and Edit come first, then the app's groups, then Window and Help", () => {
  const win = windowOf([
    cmd("edit.undo", "Undo").shortcut("mod+z"),
    cmd("text.word-wrap", "Word Wrap", "View"),
    cmd("doc.save", "Save…").shortcut("mod+s"),
    cmd("window.minimize", "Minimize").shortcut("ctrl+alt+arrowdown"),
  ]);
  const bar = menuBarFor(win, "Text");
  expect(bar.appLabel).toBe("Text");
  expect(bar.menus.map((each) => [each.title, each.role])).toEqual([
    ["File", "file"],
    ["Edit", "edit"],
    ["View", null],
    ["Window", "window"],
    ["Help", "help"],
  ]);
  expect(menu(bar, "Edit").items).toEqual([
    { id: "edit.undo", label: "Undo", shortcut: "mod+z", enabled: true, checked: null },
  ]);
  expect(menu(bar, "View").items[0]).toMatchObject({ id: "text.word-wrap", shortcut: null });
});

test("with no window the bar is Edit, Window and Help, empty", () => {
  expect(menuBarFor(null, "Text").menus).toEqual([
    { title: "Edit", role: "edit", items: [] },
    { title: "Window", role: "window", items: [] },
    { title: "Help", role: "help", items: [] },
  ]);
});

test("the app's Help group is the Help menu, after Window", () => {
  const bar = menuBarFor(
    windowOf([cmd("app.help", "Text Help", "Help"), cmd("app.tidy", "Tidy", "Format")]),
    "Text",
  );
  expect(bar.menus.map((each) => each.title)).toEqual(["Edit", "Format", "Window", "Help"]);
  expect(menu(bar, "Help").items.map((each) => each.id)).toEqual(["app.help"]);
});

test("rules between a group's runs become separators", () => {
  const win = windowOf([
    cmd("edit.copy", "Copy").shortcut("mod+c"),
    cmd("edit.undo", "Undo").shortcut("mod+z"),
  ]);
  expect(menu(menuBarFor(win, "Text"), "Edit").items).toEqual([
    { id: "edit.undo", label: "Undo", shortcut: "mod+z", enabled: true, checked: null },
    { id: null, label: "", shortcut: null, enabled: false, checked: null, separator: true },
    { id: "edit.copy", label: "Copy", shortcut: "mod+c", enabled: true, checked: null },
  ]);
});

test("a disabled command is a disabled item, and a toggle carries its check mark", () => {
  const win = windowOf([
    cmd("edit.redo", "Redo").shortcut("mod+shift+z").enabled(false),
    cmd("text.word-wrap", "Word Wrap", "View").checked(false),
  ]);
  const bar = menuBarFor(win, "Text");
  expect(menu(bar, "Edit").items[0]).toMatchObject({ enabled: false });
  expect(menu(bar, "View").items[0]).toMatchObject({ checked: false });
});

test("only a ⌘ or ⌃ chord is a key equivalent: a plain or ⌥ key stays the window's", () => {
  const win = windowOf([
    cmd("viewer.zoom", "Zoom", "View").shortcut("+", "mod++"),
    cmd("app.play", "Play", "View").shortcut("space"),
    cmd("app.alt", "Alt", "View").shortcut("alt+f"),
    cmd("app.run", "Run", "View").shortcut("f5"),
  ]);
  expect(menu(menuBarFor(win, "Text"), "View").items.map((each) => each.shortcut)).toEqual([
    "mod++",
    null,
    null,
    null,
  ]);
});

test("a chord is one item's: the first enabled command's, never one AppKit answers itself", () => {
  const win = windowOf([
    cmd("app.off", "Off", "View").shortcut("mod+k").enabled(false),
    cmd("app.on", "On", "View").shortcut("mod+k"),
    cmd("app.again", "Again", "View").shortcut("meta+k"),
    cmd("app.quit-ish", "Quit-ish", "View").shortcut("mod+q"),
  ]);
  expect(menu(menuBarFor(win, "Text"), "View").items.map((each) => each.shortcut)).toEqual([
    null,
    "mod+k",
    null,
    null,
  ]);
});

test("Close is ⌘W and Minimize ⌘M on the Mac, unless the app's own command has that key", () => {
  const close = cmd("window.close", "Close").shortcut("ctrl+alt+shift+w");
  const minimize = cmd("window.minimize", "Minimize").shortcut("ctrl+alt+arrowdown");
  const items = (bar: MenuBarDescription) =>
    menu(bar, "Window").items.map((each) => [each.id, each.shortcut]);
  expect(items(menuBarFor(windowOf([minimize, close]), "Text"))).toEqual([
    ["window.minimize", "mod+m"],
    ["window.close", "mod+w"],
  ]);
  const closeTab = cmd("surf.close-tab", "Close Tab", "Tabs").shortcut("mod+w");
  expect(items(menuBarFor(windowOf([minimize, close, closeTab]), "Surf"))).toEqual([
    ["window.minimize", "mod+m"],
    ["window.close", "ctrl+alt+shift+w"],
  ]);
});

test("a submenu of commands is a submenu of their items", () => {
  const left = cmd("window.tile-left", "Left").shortcut("ctrl+alt+shift+arrowleft");
  const win = windowOf([cmd("window.tile", "Tile").submenu([left])]);
  expect(menu(menuBarFor(win, "Text"), "Window").items).toEqual([
    {
      id: null,
      label: "Tile",
      shortcut: null,
      enabled: true,
      checked: null,
      children: [
        {
          id: "window.tile-left",
          label: "Left",
          shortcut: "ctrl+alt+shift+arrowleft",
          enabled: true,
          checked: null,
        },
      ],
    },
  ]);
});

test("a Menu submenu shows the rows it has now, each run by its path", () => {
  let picked = "";
  const voices = new Menu("Voice")
    .add(new Menu("Fred").checked(true).onClick(() => (picked = "Fred")))
    .add(new Menu().separator())
    .add(new Menu("Victoria").onClick(() => (picked = "Victoria")));
  const win = windowOf([cmd("text.voice", "Voice", "Speech").submenu(voices)]);
  const native = recorder();
  const bar = startMenuBar(native.host, () => win, "Text");
  try {
    const item = menu(native.last(), "Speech").items[0];
    expect(item?.children?.map((each) => [each.id, each.label, each.checked])).toEqual([
      ["text.voice#0", "Fred", true],
      [null, "", null],
      ["text.voice#2", "Victoria", null],
    ]);
    expect(bar.run("text.voice#2")).toBe(true);
    expect(picked).toBe("Victoria");
    // The rows change: the next refresh pushes them.
    voices.add(new Menu("Zarvox").onClick(() => {}));
    bar.refresh();
    expect(menu(native.last(), "Speech").items[0]?.children).toHaveLength(4);
  } finally {
    bar.dispose();
  }
});

test("a change pushes once, at the next refresh; a refresh with no change pushes nothing", () => {
  const undo = cmd("edit.undo", "Undo").shortcut("mod+z");
  const win = windowOf([undo]);
  const native = recorder();
  const bar = startMenuBar(native.host, () => win, "Text");
  try {
    expect(native.pushed).toHaveLength(1);
    undo.label("Undo Typing");
    undo.label("Undo Typing ");
    undo.label("Undo Typing");
    expect(native.pushed).toHaveLength(1);
    bar.refresh();
    expect(native.pushed).toHaveLength(2);
    expect(menu(native.last(), "Edit").items[0]).toMatchObject({ label: "Undo Typing" });
    bar.refresh();
    expect(native.pushed).toHaveLength(2);
    undo.enabled(false);
    bar.refresh();
    expect(menu(native.last(), "Edit").items[0]).toMatchObject({ enabled: false });
    // A command the window gains.
    win.add(cmd("edit.copy", "Copy").shortcut("mod+c"));
    bar.refresh();
    expect(menu(native.last(), "Edit").items.map((each) => each.id)).toEqual([
      "edit.undo",
      null,
      "edit.copy",
    ]);
  } finally {
    bar.dispose();
  }
});

test("the focused window's commands are the bar's, and a choice runs on the window focused then", () => {
  const runs: string[] = [];
  const first = windowOf([
    new Command("edit.undo", "Undo").onRun(() => {
      runs.push("first");
    }),
  ]);
  const second = windowOf([
    new Command("edit.undo", "Undo Paste").onRun(() => {
      runs.push("second");
    }),
  ]);
  let focused: MenuBarWindow | null = first;
  const native = recorder();
  const bar = startMenuBar(native.host, () => focused, "Text");
  try {
    expect(bar.run("edit.undo")).toBe(true);
    focused = second;
    // The choice of an item already shown runs on the window focused now.
    expect(bar.run("edit.undo")).toBe(true);
    expect(runs).toEqual(["first", "second"]);
    bar.refresh();
    expect(menu(native.last(), "Edit").items[0]).toMatchObject({ label: "Undo Paste" });
    focused = null;
    bar.refresh();
    expect(menu(native.last(), "Edit").items).toEqual([]);
    expect(bar.run("edit.undo")).toBe(false);
  } finally {
    bar.dispose();
  }
});

test("a menu choice runs its command once; a disabled or unknown one runs nothing", () => {
  let runs = 0;
  const undo = new Command("edit.undo", "Undo").onRun(() => {
    runs++;
  });
  const left = new Command("window.tile-left", "Left").onRun(() => {
    runs += 10;
  });
  const win = windowOf([undo, new Command("window.tile", "Tile").submenu([left])]);
  const bar = startMenuBar(recorder().host, () => win, "Text");
  try {
    expect(bar.run("edit.undo")).toBe(true);
    expect(runs).toBe(1);
    // A submenu's child, found under its parent.
    expect(bar.run("window.tile-left")).toBe(true);
    expect(runs).toBe(11);
    undo.enabled(false);
    expect(bar.run("edit.undo")).toBe(false);
    expect(bar.run("nothing.here")).toBe(false);
    expect(runs).toBe(11);
  } finally {
    bar.dispose();
  }
});

test("after dispose nothing more is pushed", () => {
  const undo = cmd("edit.undo", "Undo");
  const native = recorder();
  const bar = startMenuBar(native.host, () => windowOf([undo]), "Text");
  bar.dispose();
  undo.label("Undo Typing");
  bar.refresh();
  expect(native.pushed).toHaveLength(1);
});

test("the bar's window is the key window, a tool window's owner, and none behind a modal", () => {
  const doc = windowOf([]);
  const float = windowOf([]);
  const sheet = windowOf([]);
  let modal = false;
  const system = {
    toolOwnerOf: (win: MenuBarWindow) => (win === float ? doc : null),
    // A sheet over the document has the keys: the document and its float take none.
    acceptsWindowInput: (win: MenuBarWindow) => !modal || win === sheet,
  };
  expect(menuBarWindowOf(null, system)).toBeNull();
  expect(menuBarWindowOf(doc, system)).toBe(doc);
  // The History float shows the document's File and Edit; its Close is the document's.
  expect(menuBarWindowOf(float, system)).toBe(doc);
  modal = true;
  expect(menuBarWindowOf(sheet, system)).toBe(sheet);
  expect(menuBarWindowOf(doc, system)).toBeNull();
  expect(menuBarWindowOf(float, system)).toBeNull();
});

test("a Menu submenu with no rows yet (it fills as it opens) is a disabled item", () => {
  const recents = new Menu("Recents").onOpen(() => {});
  const win = windowOf([cmd("doc.recents", "Recents").submenu(recents)]);
  expect(menu(menuBarFor(win, "Text"), "File").items[0]).toMatchObject({
    label: "Recents",
    enabled: false,
    children: [],
  });
});

test("a click on a Menu row whose rows changed since the push runs no other row", () => {
  const picked: string[] = [];
  const row = (name: string) => new Menu(name).onClick(() => picked.push(name));
  const voices = new Menu("Voice").add(row("Fred")).add(row("Victoria"));
  const win = windowOf([cmd("text.voice", "Voice", "Speech").submenu(voices)]);
  const native = recorder();
  const bar = startMenuBar(native.host, () => win, "Text");
  try {
    // Shown: Fred #0, Victoria #1. A row arrives first before the click.
    voices.add(row("Alex"), 0);
    expect(bar.run("text.voice#1")).toBe(false);
    expect(picked).toEqual([]);
    // Once the bar shows the new rows, the same place is Fred.
    bar.refresh();
    expect(bar.run("text.voice#1")).toBe(true);
    expect(picked).toEqual(["Fred"]);
  } finally {
    bar.dispose();
  }
});
