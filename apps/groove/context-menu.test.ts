import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { windowFrameNode } from "../../sdk/gui/internal/window-frame/frame-node.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { signal } from "../../sdk/std/signal.ts";
import { addEditCommands } from "../../sdk/gui/internal/edit-commands.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { grooveContextMenu } from "./context-menu.ts";
import { blankSong } from "./midi-file.ts";
import { createEditor } from "./model.ts";
import { createTransport } from "./transport.ts";
import { buildGrooveView } from "./view.ts";

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function setup() {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "groove-context" } });
  const editor = createEditor(blankSong(), () => {});
  const { handle: view } = buildGrooveView(win, {
    editor,
    transport: createTransport(editor),
    saveStatus: signal("Saved"),
    library: () => {},
    report: () => {},
  });
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  const inputs = () =>
    requiredFixtureValue(
      host.renderer.mounts.at(-1),
      "apps/groove/context-menu.test.ts requires host.renderer.mounts.at(-1)",
    ).inputs;
  // The user was last typing in a text field (the tempo box).
  const typingElsewhere = () => {
    const kinds = [...new Set(descendants(windowFrameNode(win)).map((n) => n.kind))];
    const field = descendants(windowFrameNode(win)).find((node) => node.kind === "text-field");
    if (!field) throw new Error(kinds.join(","));
    expect(field).toBeDefined();
    inputs().observeFocus({ id: field.id, focused: true });
  };
  // A real right-click on the piano roll: the handler asks for focus, the host
  // grants it, and the menu opens on the window's own environment.
  const rightClick = () => {
    const commands = host.renderer.commands.length;
    host.renderer.commandResults.push({
      type: "rect",
      rect: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
    });
    host.renderer.emit({
      type: "context-press",
      id: view.canvas.id,
      clientX: 5,
      clientY: 5,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    // The handler sent the focus command for the roll; the host answers as a
    // browser does, by reporting that the roll now has the focus.
    const sent = host.renderer.commands
      .slice(commands)
      .filter((c) => c.type === "vector-canvas" && c.action.type === "focus");
    expect(sent.map((c) => ("id" in c ? c.id : null))).toContain(view.canvas.id);
    inputs().observeFocus({ id: view.canvas.id, focused: true });
  };
  return {
    editor,
    typingElsewhere,
    rightClick,
    win,
    done: () => {
      remove();
      host.environment.dispose();
    },
  };
}

const ROWS = [
  "edit.undo",
  "edit.redo",
  null,
  "edit.cut",
  "edit.copy",
  "edit.paste",
  "groove.delete",
  "edit.select-all",
];

test("the piano roll's context menu rows are the window's commands, in order", () => {
  const { win, done } = setup();
  try {
    const items = grooveContextMenu(win).items();
    expect(items.length).toBe(ROWS.length);
    ROWS.forEach((id, index) => {
      if (id === null) {
        expect(items[index].isSeparator()).toBe(true);
        return;
      }
      const command = requiredFixtureValue(
        win.command(id),
        "the piano roll's context menu rows are the window's commands, in order requires win.command(id)",
      );
      expect(items[index].getText()).toBe(command.getLabel());
      expect(items[index].getIcon()).toBe(command.getIcon());
      expect(items[index].isEnabled()).toBe(command.isEnabled());
    });
  } finally {
    done();
  }
});

test("a row's enabled state follows its command, and choosing it runs the command once", () => {
  const { editor, win, rightClick, done } = setup();
  try {
    rightClick();
    editor.add(0, 60);
    const notes = () =>
      requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.length;
    const rows = () => grooveContextMenu(win).items();
    const row = (id: string) => rows()[ROWS.indexOf(id)];
    // Nothing selected: Delete Notes and Copy are off, as the commands are.
    editor.selection.set([]);
    expect(row("groove.delete").isEnabled()).toBe(false);
    expect(row("edit.copy").isEnabled()).toBe(
      requiredFixtureValue(
        win.command("edit.copy"),
        'a row\'s enabled state follows its command, and choosing it runs the command once requires win.command("edit.copy")',
      ).isEnabled(),
    );
    editor.selection.set(
      requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.map(
        (n) => n.id,
      ),
    );
    expect(row("groove.delete").isEnabled()).toBe(true);

    const runs: string[] = [];
    requiredFixtureValue(
      win.command("groove.delete"),
      'a row\'s enabled state follows its command, and choosing it runs the command once requires win.command("groove.delete")',
    ).onRun(() => void runs.push("delete"));
    requiredFixtureValue(
      win.command("edit.select-all"),
      'a row\'s enabled state follows its command, and choosing it runs the command once requires win.command("edit.select-all")',
    ).onRun(() => void runs.push("select-all"));
    row("edit.select-all").click();
    expect(runs).toEqual(["select-all"]);
    expect(editor.selection.get().length).toBe(1);
    row("groove.delete").click();
    expect(runs).toEqual(["select-all", "delete"]);
    expect(notes()).toBe(0);
    expect(row("groove.delete").isEnabled()).toBe(false);
  } finally {
    done();
  }
});

test("a right-click on the roll makes it the edit target, even after typing in a field", () => {
  const { editor, win, typingElsewhere, rightClick, done } = setup();
  try {
    editor.add(0, 60);
    editor.selection.set(
      requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.map(
        (n) => n.id,
      ),
    );
    typingElsewhere();
    // Typing in the field: Copy and Paste have no notes to act on.
    expect(
      requiredFixtureValue(
        win.command("edit.copy"),
        'a right-click on the roll makes it the edit target, even after typing in a field requires win.command("edit.copy")',
      ).isEnabled(),
    ).toBe(false);
    rightClick();
    const rows = grooveContextMenu(win).items();
    rows[ROWS.indexOf("edit.copy")].click();
    rows[ROWS.indexOf("edit.paste")].click();
    expect(
      requiredFixtureValue(editor.active.get(), "editor fixture has an active lane").notes.length,
    ).toBe(2);
  } finally {
    done();
  }
});
