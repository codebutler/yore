import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { addControl, blankForm, setCode, type FormDoc } from "./form-model.ts";
import {
  addCommand,
  addPopup,
  commandChildren,
  setCommandProp,
  setPopupItems,
  setToolbar,
} from "./command-model.ts";
import { addForm, blankProject, replaceForm, type DocumentSpec } from "./project-model.ts";
import {
  addStoreHistoryCommands,
  addTrayShareCommand,
  appendTitleCommands,
  buildFormCommands,
  desktopKeyRoute,
  desktopVisualTakesKey,
  formTray,
  tidySeparators,
  type StoreHistory,
  type StoreStep,
} from "./run-commands.ts";
import { shortcutChord } from "./command-shortcut.ts";
import type { HistoryTimeline } from "../../gui/internal/history-timeline.ts";
import { runEditOperation } from "../../gui/internal/widgets/widget.ts";
import { documentCfgFor } from "./document-runtime.ts";
import { menuRows } from "../../gui/internal/menu-tree.ts";
import { allCommandsList, curatedList, searchRows } from "../../gui/internal/palette-model.ts";
import { addEditCommands } from "../../gui/internal/edit-commands.ts";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import { windowFrameNode } from "../../gui/internal/window-frame/frame-node.ts";
import { WindowToolbar } from "../../gui/internal/widgets/window-toolbar.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import { ListView } from "../../gui/internal/widgets/list-view.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { signal } from "../../std/signal.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { holdForCommandKey, matchesLiveCommandKey } from "../../gui/internal/key-hold-policy.ts";
import { wireByName } from "./test-wiring.ts";
import { setShortcutPlatform } from "../../gui/shortcuts.ts";
import { Command } from "../../gui/commands.ts";
import { deferKeyDefault, type KeyDeferral } from "../../gui/internal/key-hold.ts";

/** The fixtures name their handlers; test-wiring.ts wires `<name>Run`. */
const startTestRun: typeof startRun = (p, ...rest) => startRun(wireByName(p), ...rest);

let release: () => void;
let stored: Map<string, string>;
beforeEach(() => {
  stored = new Map();
  release = bindTestStorage(stored);
});
afterEach(() => release());

/** Create, Open (Ctrl+O), Recent ▸ One, Two (one shared handler, told apart
 *  by their tags), Status Bar (a toggle, on); a toolbar, a title list and
 *  a popup. */
function commands(): FormDoc {
  let doc = blankForm();
  const add = (parent: string | null, text: string, id: string) => {
    doc = addCommand(doc, {
      parent,
      index: commandChildren(doc.commands, parent).length,
      text,
      id,
    }).doc;
  };
  add(null, "Create", "c_new");
  add(null, "Open", "c_open");
  add(null, "Recent", "c_recent");
  add("c_recent", "One", "c_one");
  add("c_recent", "Two", "c_two");
  add(null, "Status Bar", "c_status");
  doc = setCommandProp(doc, "c_new", "icon", "file-plus");
  doc = setCommandProp(doc, "c_new", "group", "File");
  doc = setCommandProp(doc, "c_open", "shortcut", "Ctrl+O");
  doc = setCommandProp(doc, "c_open", "icon", "folder-open");
  doc = setCommandProp(doc, "c_status", "toggle", true);
  doc = setCommandProp(doc, "c_status", "checked", true);
  doc = setCommandProp(doc, "c_one", "handler", "Recent_Run");
  doc = setCommandProp(doc, "c_two", "handler", "Recent_Run");
  doc = setCommandProp(doc, "c_one", "tag", "/Home/one.txt");
  doc = setCommandProp(doc, "c_two", "tag", "/Home/two.txt");
  doc = setToolbar(doc, { entries: ["create", "separator", "open"], labels: "icons" });
  doc = { ...doc, titleCommands: ["statusBar", "separator", "recent"] };
  const made = addPopup(doc, { id: "p_edit" });
  doc = setPopupItems(made.doc, "p_edit", ["create", "separator", "open"]);
  return doc;
}

describe("a form's commands on its window", () => {
  test("each command on the window by its name; toolbar, title list and popups", () => {
    const win = new Window({ frame: { name: "form" } });
    const doc = commands();
    const { byId, popups, specOf } = buildFormCommands(doc, win);
    expect(win.commands().map((c) => c.id)).toEqual([
      "create",
      "open",
      "recent",
      "recentOne",
      "recentTwo",
      "statusBar",
    ]);
    const open = win.command("open")!;
    expect(byId.get("c_open")).toBe(open);
    expect(open.getLabel()).toBe("Open");
    expect(open.getShortcut()).toBe("mod+o");
    expect(open.getIcon()).toBe("folder-open");
    expect(win.command("create")!.getGroup()).toBe("File");
    expect(win.command("statusBar")!.isChecked()).toBe(true);
    expect(open.isChecked()).toBeNull();
    expect(win.command("recentOne")!.getTag()).toBe("/Home/one.txt");
    expect(specOf.get(win.command("recentTwo")!)!.handler).toBe("Recent_Run");
    expect(
      win
        .command("recent")!
        .getChildren()
        .map((c) => c.id),
    ).toEqual(["recentOne", "recentTwo"]);
    expect(win.toolbarEntries()).toEqual(["create", "separator", "open"]);
    expect(windowSystem(win).toolbarDefaults()).toEqual({
      entries: ["create", "separator", "open"],
      labels: "icons",
    });
    expect(win.getTitleCommands()).toEqual(["statusBar", "separator", "recent"]);
    const popup = popups.get("p_edit")!;
    expect(menuRows(popup).map((r) => (r.separator ? "-" : r.label))).toEqual([
      "Create",
      "-",
      "Open",
    ]);
  });

  test("shortcuts become chords: Ctrl is mod, named keys are KeyboardEvent keys", () => {
    expect(shortcutChord("Ctrl+Shift+S")).toBe("mod+shift+s");
    expect(shortcutChord("Alt+Up")).toBe("alt+arrowup");
    expect(shortcutChord("F5")).toBe("f5");
    expect(shortcutChord("Ctrl+Delete")).toBe("mod+delete");
    expect(shortcutChord("Ctrl+PageDown")).toBe("mod+pagedown");
    expect(shortcutChord("Ctrl+Space")).toBe("mod+space");
  });

  test("a popup row and a key run the command; a child's key too", () => {
    const renderer = new RecordingRenderer();
    const win = new Window({ frame: { name: "form" } });
    const field = new Button("x");
    win.child(field);
    let doc = commands();
    doc = setCommandProp(doc, "c_two", "shortcut", "Ctrl+2");
    const runs: string[] = [];
    const { popups } = buildFormCommands(doc, win, {
      run: (command) => void runs.push(command.id),
    });
    const mounted = win.mount(renderer, "desktop");
    menuRows(popups.get("p_edit")!)
      .find((r) => r.label === "Open")!
      .action?.();
    const key = (k: string) =>
      renderer.emit({
        type: "key",
        id: field.id,
        kind: "down",
        key: k,
        code: `Key${k.toUpperCase()}`,
        modifiers: { shift: false, ctrl: true, meta: false, alt: false },
        repeat: false,
        composing: false,
      });
    key("o");
    key("2");
    expect(runs).toEqual(["open", "open", "recentTwo"]);
    mounted.dispose();
  });

  test("a focused text field keeps its editing keys: a command on mod+a waits", () => {
    const renderer = new RecordingRenderer();
    const win = new Window({ frame: { name: "form" } });
    const box = new Input();
    const button = new Button("Go");
    win.child(box).child(button);
    let doc = commands();
    doc = setCommandProp(doc, "c_new", "shortcut", "Ctrl+A");
    const runs: string[] = [];
    buildFormCommands(doc, win, { run: (command) => void runs.push(command.id) });
    const mounted = win.mount(renderer, "desktop");
    const press = (id: number) =>
      renderer.emit({
        type: "key",
        id,
        kind: "down",
        key: "a",
        code: "KeyA",
        modifiers: { shift: false, ctrl: true, meta: false, alt: false },
        repeat: false,
        composing: false,
      });
    press(box.id);
    expect(runs).toEqual([]);
    press(button.id);
    expect(runs).toEqual(["create"]);
    mounted.dispose();
  });

  test("the form's key handler has first refusal; a held key's command runs once when let go", () => {
    const renderer = new RecordingRenderer();
    const win = new Window({ frame: { name: "form" } });
    const field = new Button("x");
    win.child(field);
    const heard: string[] = [];
    let answer: KeyDeferral | null = null;
    win.onKeyStroke((sample) => {
      heard.push(`${sample.kind} ${sample.key}`);
      if (sample.kind !== "down") return;
      answer = deferKeyDefault({ origin: "window" });
    });
    const runs: string[] = [];
    buildFormCommands(commands(), win, { run: (command) => void runs.push(command.id) });
    const mounted = win.mount(renderer, "desktop");
    windowSystem(win).reveal(false);
    mounted.selectInputLead(true);
    field.focus();
    renderer.mounts[0]!.inputs.observeFocus({ id: field.id, focused: true });
    const key = (kind: "down" | "up") =>
      renderer.mounts[0]!.inputs.key({
        kind,
        key: "o",
        code: "KeyO",
        keyCode: 79,
        location: 0,
        repeat: false,
        composing: false,
        shift: false,
        ctrl: true,
        meta: false,
        alt: false,
        inText: false,
        preventDefault() {},
        consume() {},
      });
    key("down");
    expect(answer).not.toBeNull();
    key("up");
    expect(runs).toEqual([]);
    expect(heard).toEqual(["down o", "up o"]);
    answer!.answer("prevent");
    expect(runs).toEqual([]);
    key("down");
    key("up");
    answer!.answer("default");
    expect(runs).toEqual(["open"]);
    expect(heard).toEqual(["down o", "up o", "down o", "up o"]);
    mounted.dispose();
  });

  test("a held key's command keeps a focused list's own plain keys (inLocalControl)", () => {
    const renderer = new RecordingRenderer();
    const win = new Window({ frame: { name: "form" } });
    const list = new ListView([{ id: "a", label: "A" }]);
    win.child(list);
    win.onKeyStroke((sample) => {
      if (sample.kind !== "down") return;
      windowSystem(win).runCommandKeys(sample);
      return { type: "consume" };
    });
    const runs: string[] = [];
    const { byId } = buildFormCommands(commands(), win, {
      run: (command) => void runs.push(command.id),
    });
    // A plain chord from code (parseShortcut refuses it, so it stays a chord).
    byId.get("c_open")!.shortcut("delete");
    expect(byId.get("c_open")!.getShortcut()).toBe("delete");
    const mounted = win.mount(renderer, "desktop");
    const press = (inLocalControl: boolean) =>
      renderer.emit({
        type: "key",
        id: list.id,
        kind: "down",
        key: "Delete",
        code: "Delete",
        inLocalControl,
        modifiers: { shift: false, ctrl: false, meta: false, alt: false },
        repeat: false,
        composing: false,
      });
    // The list uses Delete itself: the command leaves it alone.
    press(true);
    expect(runs).toEqual([]);
    press(false);
    expect(runs).toEqual(["open"]);
    mounted.dispose();
  });

  test("a wallpaper's commands take keys only while no window is active", () => {
    // No window active (the desktop has the focus): everything, commands
    // and Default/Cancel included.
    expect(desktopKeyRoute(false, false)).toBe("all");
    expect(desktopKeyRoute(true, false)).toBe("all");
    // A window active: a form with only command keys takes nothing — no
    // command and no Default/Cancel button from inside a window.
    expect(desktopKeyRoute(false, true)).toBe("none");
    // Its own KeyDown/KeyUp handlers opted in (as before): they and its
    // buttons hear the key, its commands never do.
    expect(desktopKeyRoute(true, true)).toBe("form");
  });

  test("a wallpaper leaves desktop Enter/Escape alone and takes a shortcut assigned in Load", () => {
    const doc = addCommand(blankForm(), { parent: null, index: 0, text: "Save", id: "c_save" }).doc;
    const host = new Window({ frame: { name: "wallpaper" } });
    const { byId } = buildFormCommands(doc, host);
    const key = (name: string, ctrl = false) => ({
      key: name,
      code: name === "s" ? "KeyS" : name,
      ctrl,
      meta: false,
      alt: false,
      shift: false,
      inText: false,
    });
    expect(desktopVisualTakesKey(false, false, host.commands(), key("Enter"))).toBe(false);
    expect(desktopVisualTakesKey(false, false, host.commands(), key("Escape"))).toBe(false);
    expect(desktopVisualTakesKey(false, false, host.commands(), key("s", true))).toBe(false);
    // Form_Load sets this on the live command, after the desktop layer mounts.
    byId.get("c_save")!.shortcut("Ctrl+S");
    expect(desktopVisualTakesKey(false, false, host.commands(), key("s", true))).toBe(true);
    expect(desktopVisualTakesKey(false, true, host.commands(), key("s", true))).toBe(false);
    expect(desktopVisualTakesKey(true, true, host.commands(), key("Enter"))).toBe(true);
  });

  test("live Wren commands match browser-tab alternates without changing their declared chords", () => {
    setShortcutPlatform("mac", true);
    try {
      const command = new Command("new").shortcut("mod+n");
      const sample = {
        key: "n",
        code: "KeyN",
        ctrl: false,
        meta: true,
        alt: true,
        shift: false,
        inText: false,
      };
      expect(command.getShortcuts()).toEqual(["mod+n"]);
      expect(matchesLiveCommandKey([command], sample)).toBe(true);
    } finally {
      setShortcutPlatform("other");
    }
  });

  test("the toolbar's arrangement is kept under the id the run gives (a project's own)", () => {
    const a = new Window({ frame: { name: "a" } });
    const b = new Window({ frame: { name: "b" } });
    buildFormCommands(commands(), a, { toolbarId: "proj-a:f_1" });
    buildFormCommands(commands(), b, { toolbarId: "proj-b:f_1" });
    a.setToolbarEntries(["open"]);
    expect([...stored.keys()]).toEqual(["yore-toolbar.system.proj-a:f_1"]);
    expect(a.toolbarEntries()).toEqual(["open"]);
    expect(b.toolbarEntries()).toEqual(["create", "separator", "open"]);
  });

  test("a popup drops names no command has and tidies its rules", () => {
    let doc = commands();
    doc = setPopupItems(doc, "p_edit", [
      "separator",
      "create",
      "separator",
      "gone",
      "separator",
      "open",
      "separator",
    ]);
    const { popups } = buildFormCommands(doc, new Window({ frame: { name: "p" } }));
    expect(menuRows(popups.get("p_edit")!).map((r) => (r.separator ? "-" : r.label))).toEqual([
      "Create",
      "-",
      "Open",
    ]);
    expect(tidySeparators(["-", "-"], (e) => e === "-")).toEqual([]);
  });

  test("a shortcut set from code is spelled as the Commands panel spells it", () => {
    const win = new Window({ frame: { name: "s" } });
    const { byId } = buildFormCommands(commands(), win);
    const open = byId.get("c_open")!;
    open.shortcut("Ctrl+P");
    expect(open.getShortcut()).toBe("mod+p");
    open.shortcut("ctrl+shift+f5", "Alt+Up");
    expect(open.getShortcuts()).toEqual(["mod+shift+f5", "alt+arrowup"]);
    // A chord already (what Command takes everywhere) is kept as written.
    open.shortcut("meta+k");
    expect(open.getShortcut()).toBe("meta+k");
    open.shortcut(null);
    expect(open.getShortcuts()).toEqual([]);
  });
});

describe("the tray's commands", () => {
  test("a tray Store with no commands: Undo follows its history, History, and a slot", () => {
    const host = recordingEnvironment(800);
    const win = new Window({ frame: { name: "store" } });
    buildFormCommands(blankForm(), win);
    host.environment.mount(win);
    win.setVisibility(true).activate();
    const remove = addEditCommands(win);
    const shown: string[] = [];
    const store = addStoreHistoryCommands(win, () => void shown.push("history"));
    appendTitleCommands(win, ["form.history"]);
    try {
      const undo = win.command("edit.undo")!;
      const historyCommand = win.command("form.history")!;
      expect(historyCommand.getLabel()).toBe("History");
      expect(historyCommand.getIcon()).toBe("clock");
      expect(historyCommand.isEnabled()).toBe(false);
      expect(undo.isEnabled()).toBe(false);
      // The Store posts: nothing to undo yet, then a change.
      const listeners = new Set<() => void>();
      let position = 0;
      const steps: string[] = [];
      const history: StoreHistory = {
        canUndo: () => position > 0,
        canRedo: () => false,
        // The VM answers a step with its next timeline (storeHistoryPost).
        undo: () => {
          position--;
          steps.push("undo");
          for (const fn of listeners) fn();
        },
        redo: () => {},
        subscribe: (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
      };
      store.attach(history);
      expect(historyCommand.isEnabled()).toBe(true);
      expect(undo.isEnabled()).toBe(false);
      position = 1;
      for (const fn of listeners) fn();
      expect(undo.isEnabled()).toBe(true);
      undo.run();
      expect(steps).toEqual(["undo"]);
      expect(undo.isEnabled()).toBe(false);
      historyCommand.run();
      expect(shown).toEqual(["history"]);
      // The form's toolbar slot is declared (empty), so it can be customized.
      expect(windowSystem(win).toolbarDefaults()).toEqual({ entries: [], labels: "icons" });
      expect(win.getTitleCommands()).toEqual(["form.history"]);
    } finally {
      remove();
      host.environment.dispose();
    }
  });
});

test("a tray Share's Share… waits for its session", () => {
  const win = new Window({ frame: { name: "share" } });
  const ready = signal(false);
  const shown: string[] = [];
  addTrayShareCommand(win, ready, () => void shown.push("sheet"));
  const share = win.command("form.share")!;
  expect([share.getLabel(), share.getIcon(), share.getGroup()]).toEqual([
    "Share…",
    "handshake",
    "Share",
  ]);
  expect(share.run()).toBe(false);
  ready.set(true);
  expect(share.run()).toBe(true);
  expect(shown).toEqual(["sheet"]);
});

describe("a form's tray across its loads (runtime.ts's RunForm.tray)", () => {
  const timeline = (position: number, steps = position): HistoryTimeline =>
    ({
      steps: Array.from({ length: steps }, (_, i) => ({ id: i + 1, label: `Step ${i + 1}` })),
      position,
      enabled: true,
      reset: null,
      dropped: 0,
    }) as unknown as HistoryTimeline;
  const tray = () => {
    const steps: [string, StoreStep, number | null][] = [];
    const made = formTray(
      { store: true, share: true },
      {
        step: (trayId, op, arg) => void steps.push([trayId, op, arg]),
        showHistory: () => {},
        showShare: () => {},
      },
    );
    return { made, steps };
  };

  test("a history posted before load is attached at load; one posted after, then", () => {
    const early = tray();
    early.made.postHistory("t_items", timeline(1));
    const w1 = new Window({ frame: { name: "w1" } });
    expect(early.made.install(w1)).toEqual([
      "edit.undo",
      "edit.redo",
      "form.history",
      "form.share",
    ]);
    expect(w1.getEditOperations()).toEqual(["undo"]);
    expect(w1.command("form.history")!.isEnabled()).toBe(true);
    runEditOperation(w1, "undo");
    expect(early.steps).toEqual([["t_items", "undo", null]]);

    const late = tray();
    const w2 = new Window({ frame: { name: "w2" } });
    late.made.install(w2);
    expect(w2.getEditOperations()).toEqual([]);
    expect(w2.command("form.history")!.isEnabled()).toBe(false);
    late.made.postHistory("t_items", timeline(0));
    expect(w2.command("form.history")!.isEnabled()).toBe(true);
    late.made.postHistory("t_items", timeline(1, 2));
    expect(w2.getEditOperations()).toEqual(["undo", "redo"]);
    // A second Store's posts are not this window's.
    late.made.postHistory("t_other", timeline(0));
    expect(w2.getEditOperations()).toEqual(["undo", "redo"]);
  });

  test("unload starts the history over; a document window gets no Store commands", () => {
    const { made } = tray();
    made.postHistory("t_items", timeline(1));
    made.install(new Window({ frame: { name: "first" } }));
    made.unload();
    expect(made.history()).toBeNull();
    const again = new Window({ frame: { name: "again" } });
    made.install(again);
    expect(again.command("form.history")!.isEnabled()).toBe(false);
    expect(again.getEditOperations()).toEqual([]);
    const doc = new Window({ frame: { name: "doc" } });
    expect(made.install(doc, { document: true })).toEqual(["form.share"]);
    expect(doc.command("form.history")).toBeNull();
  });

  test("Share… waits for the Share's session", () => {
    const { made } = tray();
    const win = new Window({ frame: { name: "s" } });
    made.install(win);
    expect(win.command("form.share")!.isEnabled()).toBe(false);
    made.shareReady();
    expect(win.command("form.share")!.isEnabled()).toBe(true);
  });

  test("a sheet (no edit.* from the window system) gets the Store's own Undo and Redo", () => {
    const { made, steps } = tray();
    const sheet = new Window({ frame: { name: "sheet" } });
    appendTitleCommands(sheet, made.install(sheet));
    expect(sheet.getTitleCommands()).toEqual([
      "edit.undo",
      "edit.redo",
      "form.history",
      "form.share",
    ]);
    made.shown();
    // Its title list leads with the Store's own Undo and Redo instead.
    expect(sheet.getTitleCommands()).toEqual([
      "form.undo",
      "form.redo",
      "form.history",
      "form.share",
    ]);
    const undo = sheet.command("form.undo")!;
    expect(undo.getLabel()).toBe("Undo");
    expect(undo.getShortcuts()).toEqual(["mod+z"]);
    expect(sheet.command("form.redo")!.getShortcuts()).toContain("mod+y");
    expect(undo.isEnabled()).toBe(false);
    made.postHistory("t_items", timeline(1));
    expect(undo.isEnabled()).toBe(true);
    expect(undo.run()).toBe(true);
    expect(steps).toEqual([["t_items", "undo", null]]);
    // A window with the system's Undo gets none of its own; shown twice adds none.
    made.shown();
    const host = recordingEnvironment(800);
    const win = new Window({ frame: { name: "app" } });
    host.environment.mount(win);
    const remove = addEditCommands(win);
    try {
      made.install(win);
      made.shown();
      expect(win.command("form.undo")).toBeNull();
    } finally {
      remove();
      host.environment.dispose();
    }
  });
});

describe("a document form", () => {
  const SPEC: DocumentSpec = {
    form: "f_1",
    label: "Jotter",
    type: "jot",
    icon: "note",
    content: "text",
    share: true,
    exports: [],
  };

  test("its palette: the form's commands and title list, no menu rows", () => {
    const cfg = documentCfgFor(SPEC, "droplet:Jotter", { open: async () => true });
    expect("extraMenuItems" in cfg).toBe(false);
    const win = new Window({ frame: { name: "doc", document: true } });
    buildFormCommands(commands(), win);
    const list = curatedList(win);
    expect(list.rows.some((r) => r.kind === "menu")).toBe(false);
    const ids = list.rows.flatMap((r) => (r.kind === "command" ? [r.command.id] : []));
    expect(ids).toEqual(["statusBar", "recent"]);
    expect(win.toolbarEntries()).toEqual(["create", "separator", "open"]);
  });

  test("its palette lists a submenu's children once, under it", () => {
    // Recent's One and Two are window commands too (their keys run them).
    const win = new Window({ frame: { name: "form" } });
    buildFormCommands(commands(), win);
    expect(win.command("recentOne")).not.toBeNull();
    expect(searchRows("one", "everything", win).map((hit) => hit.label)).toEqual(["Recent ▸ One"]);
    const all = allCommandsList(win).rows.flatMap((r) =>
      r.kind === "command" ? [r.command.id] : [],
    );
    expect(all).toContain("recent");
    expect(all).not.toContain("recentOne");
  });
});

const CODE = `import "gui/form" for Form
import "gui/toolkit" for Menu
class Form1 is Form {
  construct new() {
    _log = []
  }
  log { _log }
  createRun(e) {
    _log.add("create " + (e.command == create).toString + " " + (e.source == e.command).toString)
  }
  openRun() {
    _log.add("open")
  }
  Recent_Run(e) {
    _log.add("recent " + e.command.tag)
  }
  statusBarRun(e) {
    statusBar.checked = !statusBar.checked
    open.icon = "folder"
    open.shortcut("Ctrl+P")
    open.enabled = !open.enabled
    create.label = "Create (" + open.enabled.toString + ")"
  }
  Form_Load() {
    open.onRun {|e| _log.add("block " + e.command.label) }
  }
  Form_MouseUp(e) {
    if (e.button == "right") {
      this.popupMenu(editPopup, e.x, e.y)
    } else {
      var popup = Menu.new()
      popup.add(Menu.new("Closure").onClick {|m| _log.add("closure on " + this.title) })
      this.popupMenu(popup, e.x, e.y)
    }
  }
}
`;

describe("run-time dispatch (real VM)", () => {
  test("a wallpaper command shortcut assigned in Load routes from the bare desktop", async () => {
    let doc = addCommand(blankForm(), {
      parent: null,
      index: 0,
      text: "Save",
      id: "c_save",
    }).doc;
    doc = setCode(
      doc,
      `import "gui/form" for Form
class Form1 is Form {
  Form_Load() { save.shortcut("Ctrl+S") }
  save_Run() { System.print("saved") }
}
`,
    );
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    const win = run.formWindow();
    const sample = {
      key: "s",
      code: "KeyS",
      ctrl: true,
      meta: false,
      alt: false,
      shift: false,
      inText: false,
    };
    expect(win.command("save")!.getShortcut()).toBe("mod+s");
    expect(desktopVisualTakesKey(false, false, win.commands(), sample)).toBe(true);
    expect(windowSystem(win).runCommandKeys(sample)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(run.vm.output()).toContain("saved");
    run.vm.dispose();
  });

  test("a navigation command gives Wren KeyDown time to prevent its run", async () => {
    let doc = addCommand(blankForm(), {
      parent: null,
      index: 0,
      text: "Previous",
      id: "c_previous",
    }).doc;
    doc = setCommandProp(doc, "c_previous", "shortcut", "Alt+Up");
    doc = setCode(
      doc,
      `import "gui/form" for Form
class Form1 is Form {
  Form_KeyDown(e) {
    if (e.alt && e.key == "ArrowUp") e.preventDefault()
  }
  previous_Run() { System.print("previous") }
}
`,
    );
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    const win = run.formWindow();
    const sample = {
      kind: "down" as const,
      key: "ArrowUp",
      code: "ArrowUp",
      ctrl: false,
      meta: false,
      alt: true,
      shift: false,
      repeat: false,
      composing: false,
      inText: false,
    };
    expect(matchesLiveCommandKey(win.commands(), sample)).toBe(true);
    expect(holdForCommandKey(sample, "native", false, true, true)).toBe(true);
    await run.fire("Form", "KeyDown", { key: "ArrowUp", code: "ArrowUp", alt: true, serial: 91 });
    expect(run.vm.output()).not.toContain("previous");
    // The chord does run when the handler has not vetoed it.
    expect(windowSystem(win).runCommandKeys(sample)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(run.vm.output()).toContain("previous");
    run.vm.dispose();
  });

  async function start() {
    let doc = setCode(commands(), CODE);
    doc = setCommandProp(doc, "c_new", "handler", "createRun");
    doc = setCommandProp(doc, "c_open", "handler", "openRun");
    doc = setCommandProp(doc, "c_status", "handler", "statusBarRun");
    doc = { ...doc, popups: doc.popups.map((p) => ({ ...p, name: "editPopup" })) };
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    const log = async () => {
      await run.vm.interpret("System.print(Forms.Form1.log)", { library: true });
      return run.vm.output().trim().split("\n").at(-1);
    };
    return { run, log };
  }

  test("a command's handler gets CommandRunEvent; a shared one reads e.command.tag", async () => {
    const { run, log } = await start();
    expect(await run.command("create")).toBe(0);
    expect(await run.command("open")).toBe(0);
    expect(await run.command("recentOne")).toBe(0);
    expect(await run.command("recentTwo")).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(await log()).toBe(
      "[create true true, open, block Open, recent /Home/one.txt, recent /Home/two.txt]",
    );
  });

  test("code changes enabled and label: the toolbar button and the command follow", async () => {
    const { run } = await start();
    const win = run.formWindow();
    const mounted = win.mount(new RecordingRenderer(), "desktop");
    const slot = windowFrameNode(win).childNodes.find((c) => c instanceof WindowToolbar) as
      | WindowToolbar
      | undefined;
    const buttons = (slot?.bar()?.childNodes ?? []).filter((c) => c instanceof Button) as Button[];
    expect(buttons).toHaveLength(2);
    expect(buttons[1]!.isEnabled()).toBe(true);
    await run.command("statusBar");
    expect(run.vm.errors()).toEqual([]);
    expect(buttons[1]!.isEnabled()).toBe(false);
    expect(win.command("open")!.isEnabled()).toBe(false);
    expect(win.command("statusBar")!.isChecked()).toBe(false);
    expect(win.command("open")!.getIcon()).toBe("folder");
    // Set from code as the Commands panel spells it: a chord, Ctrl or ⌘.
    expect(win.command("open")!.getShortcut()).toBe("mod+p");
    expect(win.command("create")!.getLabel()).toBe("Create (false)");
    mounted.dispose();
  });

  test("a designed popup's row runs its command; a code-made Menu still pops up", async () => {
    const { run, log } = await start();
    await run.fire("Form", "MouseUp", { button: "right", x: 40, y: 30 });
    const [, popup, x, y] = run.popups.at(-1)!;
    expect([x, y]).toEqual([40, 30]);
    expect(popup.items().map((m) => m.getText())).toEqual(["Create", "", "Open"]);
    expect(await run.menu("Open")).toBe(0);
    expect(await log()).toBe("[open, block Open]");
    await run.fire("Form", "MouseUp", { button: "left", x: 1, y: 2 });
    expect(await run.menu("Closure")).toBe(0);
    expect(await log()).toBe("[open, block Open, closure on Form1]");
    expect(run.vm.errors()).toEqual([]);
  });
});

test("a tray Store on a dialog: Undo while the dialog waits steps the Store then", async () => {
  // A dialog's handler is parked in showDialog: an Undo has to reach the VM
  // through the dialog's loop, as its events do, or it waits for the close.
  let p = addForm(blankProject(), "f_2").project;
  const one = addControl(p.forms[0]!.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
  p = replaceForm(
    p,
    "f_1",
    setCode(
      one,
      `import "gui/form" for Form
class Form1 is Form {
  button1_Click() {
    Forms.Form2.showDialog()
    System.print("closed")
  }
}
`,
    ),
  );
  const two = addControl(p.forms[1]!.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_2" }).doc;
  p = replaceForm(p, "f_2", {
    ...setCode(
      two,
      `import "gui/form" for Form
class Form2 is Form {
  button1_Click() {
    if (_removed == null) {
      people.remove(people.items.value[0])
      _removed = true
    }
    System.print("count %(people.count)")
  }
}
`,
    ),
    tray: [
      {
        id: "t_people",
        kind: "Store",
        name: "people",
        of: "Person",
        props: { initial: '[{"name":"Ada"},{"name":"Grace"}]' },
      },
    ],
  });
  p = {
    ...p,
    records: [
      { id: "r_person", name: "Person", fields: [{ name: "name", type: "String" }], rules: [] },
    ],
  };
  const run = await startTestRun(p);
  try {
    run.modal("Form2.button1", "Click");
    run.modalDo(() => runEditOperation(run.formWindow("Form2"), "undo"));
    run.modal("Form2.button1", "Click");
    run.modalClose("Form2");
    await run.fire("button1", "Click");
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("count 1\ncount 2\nclosed\n");
  } finally {
    run.vm.dispose();
  }
});

test("a command of another form runs while a dialog waits, inside the wait", async () => {
  let p = addForm(blankProject(), "f_2").project;
  p = addForm(p, "f_3").project;
  let one = addControl(p.forms[0]!.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
  p = replaceForm(
    p,
    "f_1",
    setCode(
      one,
      `import "gui/form" for Form
class Form1 is Form {
  Form_Load() { Forms.Form3.show() }
  button1_Click() {
    Forms.Form2.showDialog()
    System.print("closed")
  }
}
`,
    ),
  );
  let three = addCommand(p.forms[2]!.doc, {
    parent: null,
    index: 0,
    text: "Go",
    id: "c_go",
  }).doc;
  three = setCommandProp(three, "c_go", "handler", "goRun");
  p = replaceForm(
    p,
    "f_3",
    setCode(
      three,
      `import "gui/form" for Form
class Form3 is Form {
  goRun(e) { System.print("go") }
}`,
    ),
  );
  const run = await startTestRun(p);
  try {
    run.modalDo(() => run.formWindow("Form3").command("go")!.run());
    run.modalClose("Form2");
    await run.fire("button1", "Click");
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("go\nclosed\n");
    // With no dialog up it runs.
    expect(await run.command("go")).toBe(0);
    expect(run.vm.output()).toBe("go\nclosed\ngo\n");
  } finally {
    run.vm.dispose();
  }
});

test("a tray Store's change on the VM enables the window's Undo, which steps the Store", async () => {
  let doc = setCode(
    blankForm(),
    `import "gui/form" for Form
class Form1 is Form {
  Form_Load() {}
}
`,
  );
  doc = {
    ...doc,
    tray: [
      {
        id: "t_people",
        kind: "Store",
        name: "people",
        of: "Person",
        props: { initial: '[{"name":"Ada"},{"name":"Grace"}]' },
      },
    ],
  };
  const project = {
    ...replaceForm(blankProject(), "f_1", doc),
    records: [
      { id: "r_person", name: "Person", fields: [{ name: "name", type: "String" }], rules: [] },
    ],
  };
  const run = await startTestRun(project);
  try {
    expect(run.vm.errors()).toEqual([]);
    const win = run.formWindow();
    expect(win.command("form.history")).not.toBeNull();
    // Undo and Redo lead the title list, before History (as the menu had them).
    expect(win.getTitleCommands()).toEqual(["edit.undo", "edit.redo", "form.history"]);
    expect(windowSystem(win).toolbarDefaults()).toEqual({ entries: [], labels: "icons" });
    expect(win.getEditOperations()).toEqual([]);
    await run.vm.interpret("Forms.Form1.people.remove(Forms.Form1.people.items.value[0])", {
      library: true,
    });
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    expect(win.getEditOperations()).toEqual(["undo"]);
    expect(win.command("form.history")!.isEnabled()).toBe(true);
    runEditOperation(win, "undo");
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    expect((run.storeHistory("f_1", "t_people") as HistoryTimeline).position).toBe(0);
    expect(win.getEditOperations()).toEqual(["redo"]);
  } finally {
    run.vm.dispose();
  }
});
