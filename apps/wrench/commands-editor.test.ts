// The Commands panel. These tests build their own forms (blankForm + the
// store's commands), so they do not depend on the shipped project fixtures.

import { afterEach, expect, test } from "bun:test";
import { blankForm } from "../../sdk/wren/runtime/form-model.ts";
import { RecordingRenderer, WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { signal } from "../../sdk/std/signal.ts";
import {
  TREE_POPUPS,
  TREE_TITLE,
  TREE_TOOLBAR,
  buildCommandsEditor,
  shortcutWarning,
  type CommandsEditor,
} from "./commands-editor.ts";
import { createWrenchStore, type WrenchStore } from "./store.ts";

const open: Array<() => void> = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
});

function setup() {
  const store = createWrenchStore(blankForm());
  const rejected: string[] = [];
  const viewed: string[] = [];
  const locked = signal(false);
  const editor = buildCommandsEditor(store, {
    viewCode: (id) => viewed.push(id),
    onRejected: (message) => rejected.push(message),
    environment: () => recordingEnvironment().environment,
    locked,
  });
  return { store, editor, rejected, viewed, locked };
}

/** A command with the given text (and so the name its text suggests). */
function add(store: WrenchStore, text: string, group = ""): string {
  const id = store.addCommand(null, store.commands.get().length)!;
  store.setCommandProp(id, "text", text);
  if (group) store.setCommandProp(id, "group", group);
  return id;
}

const labels = (editor: CommandsEditor) =>
  editor.tree.childNodes.map((row) => row.state.semantics.label);

test("adding a command shows it under its group", () => {
  const { store, editor } = setup();
  editor.command("add-command").run();
  const first = store.commands.get()[0]!;
  // It is the selection, and a command with no group sits under "(No group)".
  expect(labels(editor)).toEqual(expect.arrayContaining(["(No group)", first.text]));
  store.setCommandProp(first.id, "group", "File");
  expect(labels(editor)).toContain("File");
  expect(labels(editor)).not.toContain("(No group)");
  // A command added with the selected one is filed with it.
  editor.select(first.id);
  editor.command("add-command").run();
  expect(store.commands.get()).toHaveLength(2);
  expect(store.commands.get()[1]!.group).toBe("File");
  const steps = store.history.timeline().steps.map((s) => s.label);
  expect(steps.some((label) => label.startsWith("Add Command"))).toBe(true);
});

test("a submenu command is added inside the selected command", () => {
  const { store, editor } = setup();
  const file = add(store, "File");
  expect(editor.command("add-submenu").isEnabled()).toBe(false);
  editor.select(file);
  expect(editor.command("add-submenu").isEnabled()).toBe(true);
  editor.command("add-submenu").run();
  expect(store.commands.get()[1]!.parent).toBe(file);
});

test("dragging a command onto a popup adds a reference", () => {
  const { store, editor, rejected } = setup();
  const save = add(store, "Save");
  const popup = store.addPopup()!;
  editor.drop({ id: save, parent: `p:${popup}`, index: 0 });
  expect(store.popups.get()[0]!.items).toEqual(["save"]);
  expect(store.history.timeline().steps.at(-1)!.label).toBe("Edit Popup popup");
  // The command stays where it was; the same one twice is refused.
  expect(store.commands.get()).toHaveLength(1);
  editor.drop({ id: save, parent: `p:${popup}`, index: 1 });
  expect(store.popups.get()[0]!.items).toEqual(["save"]);
  expect(rejected.at(-1)).toMatch(/already in that popup/);
});

test("dragging a command into the title list adds it", () => {
  const { store, editor } = setup();
  const open = add(store, "Open");
  const save = add(store, "Save");
  const renderer = new RecordingRenderer();
  const mounted = new WidgetNode("column").append(editor.root).mount(renderer, "window");
  const rect = (top: number, height: number) => ({
    type: "rect" as const,
    rect: { left: 0, top, right: 200, bottom: top + height, width: 200, height },
  });
  const row = (label: string) =>
    editor.tree.childNodes.find((r) => r.state.semantics.label === label)!;
  const rows = editor.tree.childNodes.map((r) => r.state.semantics.label);
  // Rows: (No group), Open, Save, Title List, Toolbar, Popup Menus.
  expect(rows).toEqual(["(No group)", "Open", "Save", "Title List", "Toolbar", "Popup Menus"]);
  const drag = (from: string, phase: "start" | "move" | "end", y: number, hits: number) => {
    if (phase !== "start") {
      renderer.commandResults.push(rect(0, 400));
      for (let i = 0; i < hits; i++) renderer.commandResults.push(rect(i * 20, 20));
    }
    renderer.emit({
      type: "drag",
      id: row(from).id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      startX: 5,
      startY: 30,
      clientX: 5,
      clientY: y,
      deltaX: 0,
      deltaY: y - 30,
      stepX: 0,
      stepY: 0,
      bounds: { left: 0, top: 0, right: 200, bottom: 20, width: 200, height: 20 },
      modifiers: { ctrl: false, meta: false, alt: false, shift: false },
    });
  };
  // Open (row 1) onto the lower half of Title List (row 3, y 60–80): its first child.
  drag("Open", "start", 30, 0);
  drag("Open", "end", 75, 4);
  expect(store.titleCommands.get()).toEqual(["open"]);
  expect(store.history.timeline().steps.at(-1)!.label).toBe("Title List");
  // The command is still a command; the list now has a row.
  expect(store.commands.get().map((c) => c.id)).toEqual([open, save]);
  expect(editor.tree.childNodes.map((r) => r.state.semantics.label)).toContain("Open");
  mounted.dispose();
});

test("a title list reorders by dropping its own rows, and a row dragged out is removed", () => {
  const { store, editor } = setup();
  add(store, "Open");
  add(store, "Save");
  store.setTitleCommands(["open", "separator", "save"]);
  // Open to after Save: the index counts the moving row already out.
  editor.drop({ id: "title:0", parent: TREE_TITLE, index: 2 });
  expect(store.titleCommands.get()).toEqual(["separator", "save", "open"]);
  // Dropped back on the commands, a reference leaves its list.
  editor.drop({ id: "title:1", parent: "g:", index: 0 });
  expect(store.titleCommands.get()).toEqual(["separator", "open"]);
  // A reference dragged to another list is copied, not moved.
  editor.drop({ id: "title:1", parent: TREE_TOOLBAR, index: 0 });
  expect(store.toolbar.get().entries).toEqual(["open"]);
  expect(store.titleCommands.get()).toEqual(["separator", "open"]);
});

test("dropping a command onto a group files it there, in order", () => {
  const { store, editor } = setup();
  const a = add(store, "Open", "File");
  const b = add(store, "Close", "File");
  const c = add(store, "Undo", "Edit");
  editor.drop({ id: c, parent: "g:File", index: 1 });
  expect(store.commands.get().find((x) => x.id === c)!.group).toBe("File");
  expect(store.commands.get().map((x) => x.id)).toEqual([a, c, b]);
});

test("a command dropped inside its own submenu is refused", () => {
  const { store, editor } = setup();
  const file = add(store, "File");
  editor.select(file);
  editor.command("add-submenu").run();
  const child = store.commands.get()[1]!.id;
  const before = store.history.timeline().steps.length;
  editor.drop({ id: file, parent: child, index: 0 });
  expect(store.commands.get()[0]!.parent).toBeUndefined();
  expect(store.history.timeline().steps).toHaveLength(before);
});

test("editing Shortcut normalizes it, and says why a bad one is refused", () => {
  const { store, editor, rejected } = setup();
  const save = add(store, "Save");
  editor.select(save);
  editor.edit("shortcut", "ctrl+shift+s");
  expect(store.commands.get()[0]!.shortcut).toBe("Ctrl+Shift+S");
  editor.edit("shortcut", "s");
  expect(store.commands.get()[0]!.shortcut).toBe("Ctrl+Shift+S");
  expect(rejected.at(-1)).toMatch(/needs Ctrl or Alt/);
  editor.edit("shortcut", "");
  expect(store.commands.get()[0]!.shortcut).toBeNull();
});

test("a shortcut the window already uses, or another command has, is warned about", () => {
  const { store } = setup();
  const a = add(store, "Open");
  const b = add(store, "Save");
  store.setCommandProp(a, "shortcut", "ctrl+o");
  const commands = () => store.commands.get();
  expect(shortcutWarning(null, commands(), b)).toBeNull();
  expect(shortcutWarning("Ctrl+S", commands(), b)).toBeNull();
  expect(shortcutWarning("Ctrl+Z", commands(), b)).toMatch(/Undo/);
  expect(shortcutWarning("Ctrl+Shift+P", commands(), b)).toMatch(/command palette/);
  expect(shortcutWarning("Ctrl+O", commands(), b)).toMatch(/also Open's shortcut/);
  expect(shortcutWarning("Ctrl+O", commands(), a)).toBeNull();
});

test("View Code asks for the command's handler", () => {
  const { store, editor, viewed } = setup();
  const save = add(store, "Save");
  expect(editor.command("view-code").isEnabled()).toBe(false);
  editor.select(save);
  expect(editor.command("view-code").isEnabled()).toBe(true);
  editor.command("view-code").run();
  expect(viewed).toEqual([save]);
});

test("the toolbar buttons move, indent and outdent the selected command", () => {
  const { store, editor } = setup();
  const a = add(store, "Open");
  const b = add(store, "Save");
  editor.select(b);
  expect(editor.command("move-down").isEnabled()).toBe(false);
  editor.command("move-up").run();
  expect(store.commands.get().map((c) => c.id)).toEqual([b, a]);
  editor.select(a);
  editor.command("indent").run();
  expect(store.commands.get().find((c) => c.id === a)!.parent).toBe(b);
  editor.command("outdent").run();
  expect(store.commands.get().find((c) => c.id === a)!.parent).toBeUndefined();
});

test("Delete removes a command from its lists too, or a reference from one list", () => {
  const { store, editor } = setup();
  const a = add(store, "Open");
  add(store, "Save");
  store.setTitleCommands(["open", "save"]);
  editor.select("title:1");
  expect(editor.command("delete").isEnabled()).toBe(true);
  editor.command("delete").run();
  expect(store.titleCommands.get()).toEqual(["open"]);
  expect(store.commands.get()).toHaveLength(2);
  editor.select(a);
  editor.command("delete").run();
  expect(store.titleCommands.get()).toEqual([]);
  expect(store.commands.get().map((c) => c.name)).toEqual(["save"]);
});

test("popups are added, renamed through the grid and deleted", () => {
  const { store, editor, rejected } = setup();
  add(store, "Open");
  expect(editor.command("delete-popup").isEnabled()).toBe(false);
  editor.command("add-popup").run();
  const popup = store.popups.get()[0]!;
  expect(editor.command("delete-popup").isEnabled()).toBe(true);
  editor.edit("name", "context");
  expect(store.popups.get()[0]!.name).toBe("context");
  // A command's name is taken.
  editor.edit("name", "open");
  expect(rejected.at(-1)).toMatch(/command/);
  editor.command("add-separator").run();
  expect(store.popups.get()[0]!.items).toEqual(["separator"]);
  editor.command("delete-popup").run();
  expect(store.popups.get()).toEqual([]);
  expect(popup.id).toMatch(/^pp_/);
});

test("the toolbar's labels are edited on its row, and the toolbar's rules join it", () => {
  const { store, editor } = setup();
  add(store, "Open");
  editor.select(TREE_TOOLBAR);
  editor.edit("labels", "icons-and-text");
  expect(store.toolbar.get().labels).toBe("icons-and-text");
  editor.command("add-separator").run();
  expect(store.toolbar.get().entries).toEqual(["separator"]);
  editor.drop({ id: store.commands.get()[0]!.id, parent: TREE_TOOLBAR, index: 1 });
  expect(store.toolbar.get().entries).toEqual(["separator", "open"]);
  editor.select(TREE_POPUPS);
  expect(editor.command("delete").isEnabled()).toBe(false);
});

test("a locked panel (a run, a peer with no host) makes no edit", () => {
  const { store, editor, locked } = setup();
  const renderer = new RecordingRenderer();
  const mounted = new WidgetNode("column").append(editor.root).mount(renderer, "window");
  locked.set(true);
  expect(editor.root.state.semantics.inert).toBe(true);
  // The store itself refuses a read-only form.
  store.readOnly.set(true);
  expect(editor.command("add-command").run()).toBe(true);
  expect(store.commands.get()).toEqual([]);
  mounted.dispose();
});
