import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import type { WidgetId } from "../../platform/renderer/types.ts";
import { promiseFrom } from "../../std/promise.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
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
import { desktopKeyRoute, desktopVisualTakesKey } from "./run-commands.ts";
import { tidySeparators } from "./command-tree.ts";
import { Menu } from "../../gui/toolkit.ts";
import type { HistoryTimeline } from "../../gui/internal/history-timeline.ts";
import { documentCfgFor } from "./document-runtime.ts";
import { menuRows } from "../../gui/internal/menu-tree.ts";
import { curatedList, paletteGroups, searchRows } from "../../gui/internal/palette-model.ts";
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import { windowFrameNode } from "../../gui/internal/window-frame/frame-node.ts";
import { WindowToolbar } from "../../gui/internal/widgets/window-toolbar.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import { ListView } from "../../gui/internal/widgets/list-view.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { holdForCommandKey, matchesLiveCommandKey } from "../../gui/internal/key-hold-policy.ts";
import { wireByName } from "./test-wiring.ts";
import { setShortcutPlatform } from "../../gui/shortcuts.ts";
import { Command } from "../../gui/commands.ts";
import { Session } from "../../net/yorelink.ts";
import { deferKeyDefault, type KeyDeferral } from "../../gui/internal/key-hold.ts";

/** The fixtures name their handlers; test-wiring.ts wires `<name>Run`. */
const startTestRun: typeof startRun = (p, ...rest) => startRun(wireByName(p), ...rest);

let release: () => void;
let stored: Map<string, string>;
beforeEach(() => {
  stored = new Map();
  release = bindTestStorage(stored);
});
afterEach(() => {
  release();
});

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

/** The fixture's commands as toolkit Commands on `win` (what the form's
 *  emitted commands_() makes, made here directly), for the tests of the
 *  toolkit's key routing around a form's commands. Each run is recorded. */
function fixtureCommands(
  win: Window,
  runs: string[] = [],
  shortcuts: Readonly<Record<string, string>> = {},
) {
  const make = (id: string, label: string) => {
    const command = new Command(id, label).onRun(() => void runs.push(id));
    const shortcut = shortcuts[id] ?? (id === "open" ? "mod+o" : undefined);
    if (shortcut) command.shortcut(shortcut);
    return command;
  };
  const create = make("create", "Create");
  const open = make("open", "Open");
  const one = make("recentOne", "One");
  const two = make("recentTwo", "Two");
  const recent = make("recent", "Recent").submenu([one, two]);
  const status = make("statusBar", "Status Bar").checked(true);
  for (const command of [create, open, recent, one, two, status]) win.addCommand(command);
  win.toolbar(["create", "separator", "open"], { id: "Form1", labels: "icons" });
  win.titleCommands(["statusBar", "separator", "recent"]);
  const popup = new Menu().replaceItems([
    create.menuItem(),
    new Menu().separator(),
    open.menuItem(),
  ]);
  return { open, popup };
}

/** A popup's rows as their text ("-" a rule), read by the program. */
async function popupRows(run: Awaited<ReturnType<typeof startTestRun>>, popup: string) {
  await run.vm.interpret(
    `System.print(Forms.Form1.${popup}.items().map {|m| m.isSeparator() ? "-" : m.getText() }.toList)`,
    { library: true },
  );
  return run.vm.output().trim().split("\n").at(-1);
}

describe("a form's commands on its window", () => {
  test("each command on the window by its name; toolbar, title list and popups (emitted Wren)", async () => {
    let doc = setCode(
      commands(),
      `import "gui/form" for Form
class Form1 is Form {
  Recent_Run(e) {}
}
`,
    );
    doc = { ...doc, popups: doc.popups.map((p) => ({ ...p, name: "editPopup" })) };
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    try {
      expect(run.vm.errors()).toEqual([]);
      const win = run.formWindow();
      expect(
        win
          .commands()
          .map((c) => c.id)
          .filter((id) => !id.includes(".")),
      ).toEqual(["create", "open", "recent", "recentOne", "recentTwo", "statusBar"]);
      const open = requireFixture(
        win.command("open"),
        'run-commands.test.ts:143: expected win.command("open")',
      );
      expect(open.getLabel()).toBe("Open");
      // The panel's typed "Ctrl+O" is kept as its chord: Ctrl or ⌘.
      expect(open.getShortcut()).toBe("mod+o");
      expect(open.getIcon()).toBe("folder-open");
      expect(
        requireFixture(
          win.command("create"),
          'run-commands.test.ts:148: expected win.command("create")',
        ).getGroup(),
      ).toBe("File");
      expect(
        requireFixture(
          win.command("statusBar"),
          'run-commands.test.ts:149: expected win.command("statusBar")',
        ).isChecked(),
      ).toBe(true);
      expect(open.isChecked()).toBeNull();
      expect(
        requireFixture(
          win.command("recentOne"),
          'run-commands.test.ts:151: expected win.command("recentOne")',
        ).getTag(),
      ).toBe("/Home/one.txt");
      expect(
        requireFixture(
          win.command("recent"),
          'run-commands.test.ts:153: expected win .command("recent")',
        )
          .getChildren()
          .map((c) => c.id),
      ).toEqual(["recentOne", "recentTwo"]);
      expect(win.toolbarEntries()).toEqual(["create", "separator", "open"]);
      expect(windowSystem(win).toolbarDefaults()).toEqual({
        entries: ["create", "separator", "open"],
        labels: "icons",
      });
      expect(win.getTitleCommands()).toEqual(["statusBar", "separator", "recent"]);
      expect(await popupRows(run, "editPopup")).toBe("[Create, -, Open]");
      // The form's getter is the window's own command.
      await run.vm.interpret("System.print(Forms.Form1.open.getShortcut())", { library: true });
      expect(run.vm.output().trim().split("\n").at(-1)).toBe("mod+o");
    } finally {
      await run.vm.dispose();
    }
  });

  test("a popup row and a key run the command; a child's key too", async () => {
    const renderer = new RecordingRenderer();
    const win = new Window({ frame: { name: "form" } });
    const field = new Button("x");
    win.child(field);
    const runs: string[] = [];
    const { popup } = fixtureCommands(win, runs, { recentTwo: "mod+2" });
    const mounted = widgetKernel(win).mount(renderer, "desktop");
    await requireFixture(
      menuRows(popup).find((r) => r.label === "Open"),
      'run-commands.test.ts:181: expected menuRows(popup) .find((r) => r.label === "Open")',
    ).action?.();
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
    const runs: string[] = [];
    fixtureCommands(win, runs, { create: "mod+a" });
    const mounted = widgetKernel(win).mount(renderer, "desktop");
    const press = (id: WidgetId) =>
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
    const currentAnswer = (): KeyDeferral | null => answer;
    win.onKeyStroke((sample) => {
      heard.push(`${sample.kind} ${sample.key}`);
      if (sample.kind !== "down") return;
      answer = deferKeyDefault({ origin: "window" });
    });
    const runs: string[] = [];
    fixtureCommands(win, runs);
    const mounted = widgetKernel(win).mount(renderer, "desktop");
    windowSystem(win).reveal(false);
    mounted.selectInputLead(true);
    field.focus();
    renderer.mounts[0].inputs.observeFocus({ id: field.id, focused: true });
    const key = (kind: "down" | "up") =>
      renderer.mounts[0].inputs.key({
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
    requireFixture(currentAnswer(), "run-commands.test.ts:269: expected answer").answer("prevent");
    expect(runs).toEqual([]);
    key("down");
    key("up");
    requireFixture(currentAnswer(), "run-commands.test.ts:273: expected answer").answer("default");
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
    const { open } = fixtureCommands(win, runs);
    // A plain chord from code.
    open.shortcut("delete");
    expect(open.getShortcut()).toBe("delete");
    const mounted = widgetKernel(win).mount(renderer, "desktop");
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
    const host = new Window({ frame: { name: "wallpaper" } });
    const save = new Command("save", "Save");
    host.addCommand(save);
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
    save.shortcut("mod+s");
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

  test("the toolbar's arrangement is kept under the id the run gives (a project's own)", async () => {
    const run = await startTestRun(replaceForm(blankProject(), "f_1", commands()));
    try {
      // Without a place (the test host), the form's name; a run gives its own.
      expect(run.formWindow().toolbarEntries()).toEqual(["create", "separator", "open"]);
      run.formWindow().setToolbarEntries(["open"]);
      expect([...stored.keys()]).toEqual(["yore-toolbar.system.Form1"]);
      await run.vm.interpret(
        'WrenchForms_.place_ = "proj-a"\nSystem.print(WrenchForms_.toolbarId_("Form1", "f_1"))',
        { library: true },
      );
      expect(run.vm.output().trim().split("\n").at(-1)).toBe("proj-a:f_1");
    } finally {
      await run.vm.dispose();
    }
  });

  test("a popup drops names no command has and tidies its rules", async () => {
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
    doc = { ...doc, popups: doc.popups.map((p) => ({ ...p, name: "editPopup" })) };
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    try {
      expect(run.vm.errors()).toEqual([]);
      expect(await popupRows(run, "editPopup")).toBe("[Create, -, Open]");
    } finally {
      await run.vm.dispose();
    }
    expect(tidySeparators(["-", "-"], (e) => e === "-")).toEqual([]);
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
    const cfg = documentCfgFor(SPEC, "droplet:Jotter", { open: () => fixturePromise(() => true) });
    expect("extraMenuItems" in cfg).toBe(false);
    const win = new Window({ frame: { name: "doc", document: true } });
    fixtureCommands(win);
    const list = curatedList(win);
    expect(list.rows.some((r) => r.kind === "menu")).toBe(false);
    const ids = list.rows.flatMap((r) => (r.kind === "command" ? [r.command.id] : []));
    expect(ids).toEqual(["statusBar", "recent"]);
    expect(win.toolbarEntries()).toEqual(["create", "separator", "open"]);
  });

  test("its palette lists a submenu's children once, under it", () => {
    // Recent's One and Two are window commands too (their keys run them).
    const win = new Window({ frame: { name: "form" } });
    fixtureCommands(win);
    expect(win.command("recentOne")).not.toBeNull();
    expect(searchRows("one", "everything", win).map((hit) => hit.label)).toEqual(["Recent ▸ One"]);
    const all = paletteGroups(win).flatMap((group) =>
      group.rows.flatMap((r) => (r.kind === "command" ? [r.command.id] : [])),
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
    open.shortcut("mod+p")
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
  Form_Load() { save.shortcut("mod+s") }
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
    expect(
      requireFixture(
        win.command("save"),
        'run-commands.test.ts:514: expected win.command("save")',
      ).getShortcut(),
    ).toBe("mod+s");
    expect(desktopVisualTakesKey(false, false, win.commands(), sample)).toBe(true);
    expect(windowSystem(win).runCommandKeys(sample)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(run.vm.output()).toContain("saved");
    await run.vm.dispose();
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
    await run.vm.dispose();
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
    const mounted = widgetKernel(win).mount(new RecordingRenderer(), "desktop");
    const slot = windowFrameNode(win).childNodes.find((c) => c instanceof WindowToolbar);
    const buttons = (slot?.bar()?.childNodes ?? []).filter((c) => c instanceof Button);
    expect(buttons).toHaveLength(2);
    expect(buttons[1].isEnabled()).toBe(true);
    await run.command("statusBar");
    expect(run.vm.errors()).toEqual([]);
    expect(buttons[1].isEnabled()).toBe(false);
    expect(
      requireFixture(
        win.command("open"),
        'run-commands.test.ts:603: expected win.command("open")',
      ).isEnabled(),
    ).toBe(false);
    expect(
      requireFixture(
        win.command("statusBar"),
        'run-commands.test.ts:604: expected win.command("statusBar")',
      ).isChecked(),
    ).toBe(false);
    expect(
      requireFixture(
        win.command("open"),
        'run-commands.test.ts:605: expected win.command("open")',
      ).getIcon(),
    ).toBe("folder");
    // Set from code as the Commands panel spells it: a chord, Ctrl or ⌘.
    expect(
      requireFixture(
        win.command("open"),
        'run-commands.test.ts:607: expected win.command("open")',
      ).getShortcut(),
    ).toBe("mod+p");
    expect(
      requireFixture(
        win.command("create"),
        'run-commands.test.ts:608: expected win.command("create")',
      ).getLabel(),
    ).toBe("Create (false)");
    mounted.dispose();
  });

  test("a designed popup's row runs its command; a code-made Menu still pops up", async () => {
    const { run, log } = await start();
    await run.fire("Form", "MouseUp", { button: "right", x: 40, y: 30 });
    const [, popup, x, y] = requireFixture(
      run.popups.at(-1),
      "run-commands.test.ts:615: expected run.popups.at(-1)",
    );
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
  const one = addControl(p.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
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
  const two = addControl(p.forms[1].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_2" }).doc;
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
    run.modalDo(() => {
      requireFixture(
        run.formWindow("Form2").getUndoHistory(),
        'run-commands.test.ts:682: expected run.formWindow("Form2").getUndoHistory()',
      ).undo();
    });
    run.modal("Form2.button1", "Click");
    run.modalClose("Form2");
    await run.fire("button1", "Click");
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("count 1\ncount 2\nclosed\n");
  } finally {
    await run.vm.dispose();
  }
});

test("a command of another form runs while a dialog waits, inside the wait", async () => {
  let p = addForm(blankProject(), "f_2").project;
  p = addForm(p, "f_3").project;
  let one = addControl(p.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_1" }).doc;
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
  let three = addCommand(p.forms[2].doc, {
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
    run.modalDo(() =>
      requireFixture(
        run.formWindow("Form3").command("go"),
        'run-commands.test.ts:734: expected run.formWindow("Form3").command("go")',
      ).run(),
    );
    run.modalClose("Form2");
    await run.fire("button1", "Click");
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    expect(run.vm.output()).toBe("go\nclosed\n");
    // With no dialog up it runs.
    expect(await run.command("go")).toBe(0);
    expect(run.vm.output()).toBe("go\nclosed\ngo\n");
  } finally {
    await run.vm.dispose();
  }
});

test("a tray Share gives its form's window Share…, which shows the session's invite", async () => {
  let doc = setCode(
    blankForm(),
    `import "gui/form" for Form
class Form1 is Form {
  Form_Load() {}
}
`,
  );
  doc = { ...doc, tray: [{ id: "t_share", kind: "Share", name: "share", props: {} }] };
  const shown: (string | null)[] = [];
  // oxlint-disable-next-line typescript/unbound-method -- Capture the original method for restoration and explicit receiver invocation below.
  const showInvite = Session.prototype.showInvite;
  Session.prototype.showInvite = function (owner) {
    return promiseFrom(() => {
      shown.push(owner?.getTitle() ?? null);
    });
  };
  const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
  try {
    expect(run.vm.errors()).toEqual([]);
    const win = run.formWindow();
    const share = requireFixture(
      win.command("form.share"),
      'run-commands.test.ts:767: expected win.command("form.share")',
    );
    expect([share.getLabel(), share.getIcon(), share.getGroup()]).toEqual([
      "Share…",
      "handshake",
      "Share",
    ]);
    expect(win.getTitleCommands()).toEqual(["form.share"]);
    expect(share.run()).toBe(true);
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    // The session's own invite window, on the form's window.
    expect(shown).toEqual([win.getTitle()]);
    // Once the session is left, Share… has nothing to show.
    await run.vm.interpret("Forms.Form1.share.leave()", { library: true });
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    expect(share.isEnabled()).toBe(false);
  } finally {
    Session.prototype.showInvite = showInvite;
    await run.vm.dispose();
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
    // Undo and Redo lead the title list, before History (as the menu had them).
    expect(win.getTitleCommands()).toEqual(["edit.undo", "edit.redo", "edit.history"]);
    expect(windowSystem(win).toolbarDefaults()).toEqual({ entries: [], labels: "icons" });
    const history = () =>
      requireFixture(
        win.getUndoHistory(),
        "run-commands.test.ts:824: expected win.getUndoHistory()",
      );
    expect([history().canUndo(), history().canRedo()]).toEqual([false, false]);
    await run.vm.interpret("Forms.Form1.people.remove(Forms.Form1.people.items.value[0])", {
      library: true,
    });
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    expect([history().canUndo(), history().canRedo()]).toEqual([true, false]);
    // The window's Undo (edit-commands.ts) asks the window's UndoHistory.
    history().undo();
    await run.settled();
    expect(run.vm.errors()).toEqual([]);
    expect((run.storeHistory("f_1") as HistoryTimeline).position).toBe(0);
    expect([history().canUndo(), history().canRedo()]).toEqual([false, true]);
  } finally {
    await run.vm.dispose();
  }
});
