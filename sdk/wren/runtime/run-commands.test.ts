import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { blankForm, setCode, type FormDoc } from "./form-model.ts";
import {
  addCommand,
  addPopup,
  commandChildren,
  setCommandProp,
  setPopupItems,
  setToolbar,
} from "./command-model.ts";
import { blankProject, replaceForm, type DocumentSpec } from "./project-model.ts";
import {
  addStoreHistoryCommands,
  addTrayShareCommand,
  appendTitleCommands,
  buildFormCommands,
  shortcutChord,
  type StoreHistory,
} from "./run-commands.ts";
import { documentCfgFor } from "./document-runtime.ts";
import { menuRows } from "../../gui/internal/menu-tree.ts";
import { curatedList } from "../../gui/internal/palette-model.ts";
import { addEditCommands } from "../../gui/internal/edit-commands.ts";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import { windowFrameNode } from "../../gui/internal/window-frame/frame-node.ts";
import { WindowToolbar } from "../../gui/internal/widgets/window-toolbar.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { signal } from "../../std/signal.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";

/** The fixtures name their handlers; test-wiring.ts wires `<name>Run`. */
const startTestRun: typeof startRun = (p, ...rest) => startRun(wireByName(p), ...rest);

let release: () => void;
beforeEach(() => {
  release = bindTestStorage(new Map());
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
    const { popups } = buildFormCommands(doc, win, (command) => void runs.push(command.id));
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
    buildFormCommands(doc, win, (command) => void runs.push(command.id));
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

  test("its palette: the form's commands and title list, no legacy menu", () => {
    const cfg = documentCfgFor(SPEC, "droplet:Jotter", { open: async () => true });
    expect("extraMenuItems" in cfg).toBe(false);
    const win = new Window({ frame: { name: "doc", document: true } });
    buildFormCommands(commands(), win);
    const list = curatedList(win);
    expect(list.rows.some((r) => r.kind === "legacy")).toBe(false);
    const ids = list.rows.flatMap((r) => (r.kind === "command" ? [r.command.id] : []));
    expect(ids).toEqual(["statusBar", "recent"]);
    expect(win.toolbarEntries()).toEqual(["create", "separator", "open"]);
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
    expect(await run.command("statusBar")).toBe(0);
    expect(run.vm.errors()).toEqual([]);
    expect(buttons[1]!.isEnabled()).toBe(false);
    expect(win.command("open")!.isEnabled()).toBe(false);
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
