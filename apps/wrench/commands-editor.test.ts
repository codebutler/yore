import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// The Commands panel. These tests build their own forms (blankForm + the
// store's commands), so they do not depend on the shipped project fixtures.

import { afterEach, expect, test } from "bun:test";
import { blankForm } from "../../sdk/wren/runtime/form-model.ts";
import { TestWidgetNode } from "../../sdk/gui/internal/test-widget-node.ts";
import { RecordingRenderer, WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { signal } from "../../sdk/std/signal.ts";
import { Input } from "../../sdk/gui/toolkit.ts";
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
    // As the view does: the handler is written (and wired) before it is shown.
    viewCode: (id) => {
      viewed.push(id);
      store.ensureCommandHandler(id);
    },
    onRejected: (message) => rejected.push(message),
    environment: () => recordingEnvironment().environment,
    locked,
  });
  return { store, editor, rejected, viewed, locked };
}

/** An editor over `store` that ignores rejections and View Code. */
function setup2(store: WrenchStore): CommandsEditor {
  return buildCommandsEditor(store, {
    viewCode: () => {},
    onRejected: () => {},
    environment: () => recordingEnvironment().environment,
    locked: signal(false),
  });
}

/** A command with the given text (and so the name its text suggests). */
function add(store: WrenchStore, text: string, group = ""): string {
  const id = requiredFixtureValue(
    store.addCommand(null, store.commands.get().length),
    "apps/wrench/commands-editor.test.ts requires store.addCommand(null, store.commands.get().length)",
  );
  store.setCommandProp(id, "text", text);
  if (group) store.setCommandProp(id, "group", group);
  return id;
}

const labels = (editor: CommandsEditor) =>
  editor.tree.childNodes.map((row) => row.state.semantics.label);

/** The editor in a recording renderer, with a pointer that drags one row
 *  onto another (rows are 20px tall from y=0, in their listed order). */
function dragging(editor: CommandsEditor) {
  const renderer = new RecordingRenderer();
  const mounted = new TestWidgetNode("box")
    .layout({ mode: "column" })
    .append(editor.root)
    .mount(renderer, "window");
  const rect = (top: number, height: number) => ({
    type: "rect" as const,
    rect: { left: 0, top, right: 200, bottom: top + height, width: 200, height },
  });
  const rows = () => editor.tree.childNodes.map((r) => r.state.semantics.label ?? "");
  const emit = (label: string, phase: "start" | "move" | "end", y: number, hits: number) => {
    if (phase !== "start") {
      renderer.commandResults.push(rect(0, 400));
      for (let i = 0; i < hits; i++) renderer.commandResults.push(rect(i * 20, 20));
    }
    renderer.emit({
      type: "drag",
      id: requiredFixtureValue(
        editor.tree.childNodes.find((r) => r.state.semantics.label === label),
        "apps/wrench/commands-editor.test.ts requires editor.tree.childNodes.find((r) => r.state.semantics.label === label)",
      ).id,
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
  /** Drag the row `from` onto the upper or lower half of the row `onto`. */
  const drag = (from: string, onto: string, half: "upper" | "lower") => {
    const at = rows().indexOf(onto);
    const y = at * 20 + (half === "upper" ? 5 : 15);
    emit(from, "start", 30, 0);
    emit(from, "end", y, at + 1);
  };
  return {
    rows,
    drag,
    dispose: () => {
      mounted.dispose();
    },
  };
}

test("adding a command shows it under its group", () => {
  const { store, editor } = setup();
  editor.command("add-command").run();
  const first = store.commands.get()[0];
  // It is the selection, and a command with no group sits under "(No group)".
  expect(labels(editor)).toEqual<unknown>(expect.arrayContaining(["(No group)", first.text]));
  store.setCommandProp(first.id, "group", "File");
  expect(labels(editor)).toContain("File");
  expect(labels(editor)).not.toContain("(No group)");
  // A command added with the selected one is filed with it.
  editor.select(first.id);
  const before = store.history.timeline().steps.length;
  editor.command("add-command").run();
  expect(store.commands.get()).toHaveLength(2);
  expect(store.commands.get()[1].group).toBe("File");
  // The add and its group are one step: one Undo takes the command away.
  const steps = store.history.timeline().steps;
  expect(steps).toHaveLength(before + 1);
  expect(
    requiredFixtureValue(
      steps.at(-1),
      "adding a command shows it under its group requires steps.at(-1)",
    ).label,
  ).toMatch(/^Add Command/);
  store.history.undo();
  expect(store.commands.get()).toHaveLength(1);
});

test("a submenu command is added inside the selected command", () => {
  const { store, editor } = setup();
  const file = add(store, "File");
  expect(editor.command("add-submenu").isEnabled()).toBe(false);
  editor.select(file);
  expect(editor.command("add-submenu").isEnabled()).toBe(true);
  editor.command("add-submenu").run();
  expect(store.commands.get()[1].parent).toBe(file);
});

test("dragging a command onto a popup adds a reference", () => {
  const { store, editor, rejected } = setup();
  add(store, "Save");
  const popup = requiredFixtureValue(
    store.addPopup(),
    "dragging a command onto a popup adds a reference requires store.addPopup()",
  );
  const pointer = dragging(editor);
  expect(pointer.rows()).toEqual([
    "(No group)",
    "Save",
    "Title List",
    "Toolbar",
    "Popup Menus",
    "popup",
  ]);
  // Onto the lower half of the (empty, open) popup: its first row.
  pointer.drag("Save", "popup", "lower");
  expect(store.popups.get()[0].items).toEqual(["save"]);
  expect(
    requiredFixtureValue(
      store.history.timeline().steps.at(-1),
      "dragging a command onto a popup adds a reference requires store.history.timeline().steps.at(-1)",
    ).label,
  ).toBe("Edit Popup popup");
  // The command stays where it was, and the popup now has a row.
  expect(store.commands.get()).toHaveLength(1);
  expect(pointer.rows().filter((label) => label === "Save")).toHaveLength(2);
  // The same one twice is refused with a reason.
  editor.drop({ id: store.commands.get()[0].id, parent: `p:${popup}`, index: 1 });
  expect(store.popups.get()[0].items).toEqual(["save"]);
  expect(rejected.at(-1)).toMatch(/already in that popup/);
  pointer.dispose();
});

test("dragging a command into the title list adds it", () => {
  const { store, editor } = setup();
  const open = add(store, "Open");
  const save = add(store, "Save");
  const pointer = dragging(editor);
  expect(pointer.rows()).toEqual([
    "(No group)",
    "Open",
    "Save",
    "Title List",
    "Toolbar",
    "Popup Menus",
  ]);
  // Open onto the lower half of Title List (an empty open branch): its first row.
  pointer.drag("Open", "Title List", "lower");
  expect(store.titleCommands.get()).toEqual(["open"]);
  expect(
    requiredFixtureValue(
      store.history.timeline().steps.at(-1),
      "dragging a command into the title list adds it requires store.history.timeline().steps.at(-1)",
    ).label,
  ).toBe("Title List");
  // The command is still a command; the list now has a row.
  expect(store.commands.get().map((c) => c.id)).toEqual([open, save]);
  expect(pointer.rows().filter((label) => label === "Open")).toHaveLength(2);
  pointer.dispose();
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

test("dragging a command into another group files it there as ONE undoable step", () => {
  const { store, editor } = setup();
  const a = add(store, "Open", "File");
  const b = add(store, "Close", "File");
  const c = add(store, "Undo", "Edit");
  const pointer = dragging(editor);
  expect(pointer.rows().slice(0, 5)).toEqual(["File", "Open", "Close", "Edit", "Undo"]);
  const steps = () => store.history.timeline().steps;
  const before = steps().length;
  // Undo onto the upper half of Close: between Open and Close.
  pointer.drag("Undo", "Close", "upper");
  expect(
    requiredFixtureValue(
      store.commands.get().find((x) => x.id === c),
      "dragging a command into another group files it there as ONE undoable step requires store.commands.get().find((x) => x.id === c)",
    ).group,
  ).toBe("File");
  expect(store.commands.get().map((x) => x.id)).toEqual([a, c, b]);
  expect(steps()).toHaveLength(before + 1);
  expect(
    requiredFixtureValue(
      steps().at(-1),
      "dragging a command into another group files it there as ONE undoable step requires steps().at(-1)",
    ).label,
  ).toBe("Move undo");
  // One Undo puts back both the place and the group.
  store.history.undo();
  expect(
    requiredFixtureValue(
      store.commands.get().find((x) => x.id === c),
      "dragging a command into another group files it there as ONE undoable step requires store.commands.get().find((x) => x.id === c)",
    ).group,
  ).toBe("Edit");
  expect(store.commands.get().map((x) => x.id)).toEqual([a, b, c]);
  pointer.dispose();
});

test("a move that only files a command in a group is named for that", () => {
  const { store } = setup();
  const a = add(store, "Open", "File");
  add(store, "Undo", "Edit");
  expect(store.moveCommand(a, null, 0, "Edit")).toBe(true);
  expect(
    requiredFixtureValue(
      store.commands.get().find((x) => x.id === a),
      "a move that only files a command in a group is named for that requires store.commands.get().find((x) => x.id === a)",
    ).group,
  ).toBe("Edit");
  expect(
    requiredFixtureValue(
      store.history.timeline().steps.at(-1),
      "a move that only files a command in a group is named for that requires store.history.timeline().steps.at(-1)",
    ).label,
  ).toBe("open Group → Edit");
  // Neither moved nor regrouped: no step.
  const before = store.history.timeline().steps.length;
  expect(store.moveCommand(a, null, 0, "Edit")).toBe(false);
  expect(store.history.timeline().steps).toHaveLength(before);
});

test("dragging a command within its group reorders it in one step", () => {
  const store = createWrenchStore(blankForm());
  const editor = setup2(store);
  const a = add(store, "Open", "File");
  const b = add(store, "Close", "File");
  const pointer = dragging(editor);
  const before = store.history.timeline().steps.length;
  pointer.drag("Open", "Close", "lower");
  expect(store.commands.get().map((x) => x.id)).toEqual([b, a]);
  expect(store.commands.get().every((x) => x.group === "File")).toBe(true);
  expect(store.history.timeline().steps).toHaveLength(before + 1);
  pointer.dispose();
});

test("a command dropped inside its own submenu is refused", () => {
  const { store, editor } = setup();
  const file = add(store, "File");
  editor.select(file);
  editor.command("add-submenu").run();
  const child = store.commands.get()[1].id;
  const before = store.history.timeline().steps.length;
  editor.drop({ id: file, parent: child, index: 0 });
  expect(store.commands.get()[0].parent).toBeUndefined();
  expect(store.history.timeline().steps).toHaveLength(before);
});

test("editing Shortcut keeps its chord, and says why a bad one is refused", () => {
  const { store, editor, rejected } = setup();
  const save = add(store, "Save");
  editor.select(save);
  editor.edit("shortcut", "Ctrl+Shift+S");
  expect(store.commands.get()[0].shortcut).toBe("mod+shift+s");
  editor.edit("shortcut", "⌥⌘S");
  expect(store.commands.get()[0].shortcut).toBe("mod+alt+s");
  editor.edit("shortcut", "Alt+S");
  expect(store.commands.get()[0].shortcut).toBe("mod+alt+s");
  expect(rejected.at(-1)).toMatch(/Alt\+S can't be a shortcut/);
  editor.edit("shortcut", "s");
  expect(store.commands.get()[0].shortcut).toBe("mod+alt+s");
  expect(rejected.at(-1)).toMatch(/needs Ctrl or Alt/);
  editor.edit("shortcut", "");
  expect(store.commands.get()[0].shortcut).toBeNull();
});

test("a shortcut the window already uses, or another command has, is warned about", () => {
  const { store } = setup();
  const a = add(store, "Open");
  const b = add(store, "Save");
  store.setCommandProp(a, "shortcut", "Ctrl+O");
  const commands = () => store.commands.get();
  expect(shortcutWarning(null, commands(), b)).toBeNull();
  expect(shortcutWarning("mod+s", commands(), b)).toBeNull();
  expect(shortcutWarning("mod+z", commands(), b)).toBe(
    "Ctrl+Z is Undo's key in every window: it would shadow it while the form is focused.",
  );
  expect(shortcutWarning("mod+shift+p", commands(), b)).toMatch(/command palette/);
  expect(shortcutWarning("mod+o", commands(), b)).toBe("Ctrl+O is also Open's shortcut.");
  expect(shortcutWarning("mod+o", commands(), a)).toBeNull();
  // Two spellings of one chord compare equal.
  expect(shortcutWarning("shift+mod+z", commands(), b)).toMatch(/Redo/);
  // A shared document's edit no loader checked: not a chord, or a refused one.
  expect(shortcutWarning("Ctrl+S", commands(), b)).toMatch(/write mod\+s/);
  expect(shortcutWarning("alt+s", commands(), b)).toMatch(/can't be a shortcut/);
});

test("View Code asks for the command's handler", () => {
  const { store, editor, viewed } = setup();
  const save = add(store, "Save");
  expect(editor.command("view-code").isEnabled()).toBe(false);
  editor.select(save);
  expect(editor.command("view-code").isEnabled()).toBe(true);
  editor.command("view-code").run();
  expect(viewed).toEqual([save]);
  // The handler was written and wired (the view's showCommandHandler does this).
  expect(store.commands.get()[0].handler).toBe("saveRun");
  expect(store.doc.get().code).toContain("saveRun(e as CommandRunEvent)");
});

test("a command's right-click menu adds it only to the lists that lack it", () => {
  const { store, editor, viewed } = setup();
  const open = add(store, "Open");
  store.setTitleCommands(["open"]);
  editor.command("add-popup").run();
  const popup = store.popups.get()[0];
  const rows = (id: string) =>
    requiredFixtureValue(
      editor.contextMenu(id),
      "a command's right-click menu adds it only to the lists that lack it requires editor .contextMenu(id)",
    )
      .items()
      .filter((row) => !row.isSeparator());
  const row = (id: string, text: string) =>
    requiredFixtureValue(
      rows(id).find((r) => r.getText() === text),
      "a command's right-click menu adds it only to the lists that lack it requires rows(id).find((r) => r.getText() === text)",
    );
  expect(rows(open).map((r) => r.getText())).toEqual([
    "View Code",
    "Add Submenu Command",
    "Add to Title List",
    "Add to Toolbar",
    "Add to Popup",
    "Delete",
  ]);
  // Already in the title list: no second copy is offered.
  expect(row(open, "Add to Title List").isEnabled()).toBe(false);
  expect(row(open, "Add to Toolbar").isEnabled()).toBe(true);
  row(open, "Add to Toolbar").click();
  expect(store.toolbar.get().entries).toEqual(["open"]);
  expect(row(open, "Add to Toolbar").isEnabled()).toBe(false);
  const toPopup = () => row(open, "Add to Popup").items()[0];
  expect(toPopup().isEnabled()).toBe(true);
  toPopup().click();
  expect(store.popups.get()[0].items).toEqual(["open"]);
  expect(toPopup().isEnabled()).toBe(false);
  // The rows that do what the panel's commands do are those commands' rows.
  row(open, "View Code").click();
  expect(viewed).toEqual([open]);
  // A popup's row offers Delete Popup, the panel's command.
  expect(rows(`p:${popup.id}`).map((r) => r.getText())).toEqual(["Delete Popup"]);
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
  expect(
    requiredFixtureValue(
      store.commands.get().find((c) => c.id === a),
      "the toolbar buttons move, indent and outdent the selected command requires store.commands.get().find((c) => c.id === a)",
    ).parent,
  ).toBe(b);
  editor.command("outdent").run();
  expect(
    requiredFixtureValue(
      store.commands.get().find((c) => c.id === a),
      "the toolbar buttons move, indent and outdent the selected command requires store.commands.get().find((c) => c.id === a)",
    ).parent,
  ).toBeUndefined();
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
  const popup = store.popups.get()[0];
  expect(editor.command("delete-popup").isEnabled()).toBe(true);
  editor.edit("name", "context");
  expect(store.popups.get()[0].name).toBe("context");
  // A command's name is taken.
  editor.edit("name", "open");
  expect(rejected.at(-1)).toMatch(/command/);
  editor.command("add-separator").run();
  expect(store.popups.get()[0].items).toEqual(["separator"]);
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
  editor.drop({ id: store.commands.get()[0].id, parent: TREE_TOOLBAR, index: 1 });
  expect(store.toolbar.get().entries).toEqual(["separator", "open"]);
  editor.select(TREE_POPUPS);
  expect(editor.command("delete").isEnabled()).toBe(false);
});

test("a locked panel (a run, a peer with no host) makes no edit", () => {
  const { store, editor, locked } = setup();
  const renderer = new RecordingRenderer();
  const mounted = new TestWidgetNode("box")
    .layout({ mode: "column" })
    .append(editor.root)
    .mount(renderer, "window");
  locked.set(true);
  expect(editor.root.state.semantics.inert).toBe(true);
  // The store itself refuses a read-only form.
  store.readOnly.set(true);
  expect(editor.command("add-command").run()).toBe(true);
  expect(store.commands.get()).toEqual([]);
  mounted.dispose();
});

test("F2 in the tree renames a command's text or a popup's name; a refusal says why", () => {
  const { store, editor, rejected } = setup();
  const open = add(store, "Open");
  editor.command("add-popup").run();
  const popup = store.popups.get()[0];
  const renderer = new RecordingRenderer();
  const mounted = new TestWidgetNode("box")
    .layout({ mode: "column" })
    .append(editor.root)
    .mount(renderer, "window");
  const inputs = renderer.mounts[0].inputs;
  const enter = {
    kind: "down" as const,
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: true,
    composing: false,
  };
  /** Rename the row `id` in place to `text`, as F2 then typing does. */
  const rename = (id: string, text: string) => {
    expect(editor.tree.beginRename(id)).toBe(true);
    const field = requiredFixtureValue(
      descendantsOf(editor.tree).find(
        (node): node is Input => node instanceof Input && node.state.semantics.label === "Name",
      ),
      "F2 in the tree renames a command's text or a popup's name; a refusal says why requires descendantsOf(editor.tree).find( (node): node is Input => node instanceof Input && node.state.semant",
    );
    inputs.observeFocus({ id: field.id, focused: true });
    field.value(text);
    inputs.key(enter);
  };
  rename(open, "Launch");
  expect(
    requiredFixtureValue(
      store.commands.get().find((c) => c.id === open),
      "F2 in the tree renames a command's text or a popup's name; a refusal says why requires store.commands.get().find((c) => c.id === open)",
    ).text,
  ).toBe("Launch");
  rename(`p:${popup.id}`, "context");
  expect(store.popups.get()[0].name).toBe("context");
  rename(`p:${popup.id}`, "space");
  expect(rejected.at(-1)).toBe("space is a word toolbars and title lists use for rules and gaps.");
  expect(store.popups.get()[0].name).toBe("context");
  mounted.dispose();
});

function descendantsOf(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendantsOf)];
}
