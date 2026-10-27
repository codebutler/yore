import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { addEditCommands } from "../../sdk/gui/internal/edit-commands.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { grooveContextMenu } from "./context-menu.ts";
import { blankSong } from "./midi-file.ts";
import { createEditor } from "./model.ts";
import { createTransport } from "./transport.ts";
import { buildGrooveView } from "./view.ts";

function setup() {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "groove-context" } });
  const editor = createEditor(blankSong(), () => {});
  const view = buildGrooveView(win, {
    editor,
    transport: createTransport(editor),
    saveStatus: signal("Saved"),
    library: () => {},
    report: () => {},
  });
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  host.renderer.mounts.at(-1)!.inputs.observeFocus({ id: view.canvas.id, focused: true });
  return {
    editor,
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
      if (id === null) return expect(items[index]!.isSeparator()).toBe(true);
      const command = win.command(id)!;
      expect(items[index]!.getText()).toBe(command.getLabel());
      expect(items[index]!.getIcon()).toBe(command.getIcon());
      expect(items[index]!.isEnabled()).toBe(command.isEnabled());
    });
  } finally {
    done();
  }
});

test("a row's enabled state follows its command, and choosing it runs the command once", () => {
  const { editor, win, done } = setup();
  try {
    editor.add(0, 60);
    const notes = () => editor.active.get()!.notes.length;
    const rows = () => grooveContextMenu(win).items();
    const row = (id: string) => rows()[ROWS.indexOf(id)]!;
    // Nothing selected: Delete Notes and Copy are off, as the commands are.
    editor.selection.set([]);
    expect(row("groove.delete").isEnabled()).toBe(false);
    expect(row("edit.copy").isEnabled()).toBe(win.command("edit.copy")!.isEnabled());
    editor.selection.set(editor.active.get()!.notes.map((n) => n.id));
    expect(row("groove.delete").isEnabled()).toBe(true);

    const runs: string[] = [];
    win.command("groove.delete")!.onRun(() => void runs.push("delete"));
    win.command("edit.select-all")!.onRun(() => void runs.push("select-all"));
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

test("Copy then Paste from the menu act on the piano roll's notes", () => {
  const { editor, win, done } = setup();
  try {
    editor.add(0, 60);
    editor.selection.set(editor.active.get()!.notes.map((n) => n.id));
    const rows = grooveContextMenu(win).items();
    rows[ROWS.indexOf("edit.copy")]!.click();
    rows[ROWS.indexOf("edit.paste")]!.click();
    expect(editor.active.get()!.notes.length).toBe(2);
  } finally {
    done();
  }
});
