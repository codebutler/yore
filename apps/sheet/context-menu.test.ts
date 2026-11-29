import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { Window } from "../../sdk/gui/toolkit.ts";
import { addEditCommands } from "../../sdk/gui/internal/edit-commands.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { sheetContextMenu } from "./context-menu.ts";
import { STRUCTURE_COMMANDS } from "./structure.ts";
import { buildSheetView, type SheetViewOpts } from "./view.ts";

function setup(over: Partial<SheetViewOpts> = {}) {
  const host = recordingEnvironment(800);
  const win = new Window({ frame: { name: "sheet-context" } });
  const view = buildSheetView(win, {
    onCmd: () => {},
    onFmt: () => {},
    onStructure: () => {},
    onClipart: () => {},
    onFancyText: () => {},
    onShare: () => {},
    canShare: true,
    onShareStatusClick: () => {},
    ...over,
  });
  host.environment.mount(win);
  win.setVisibility(true).activate();
  const remove = addEditCommands(win);
  return {
    win,
    view,
    done: () => {
      remove();
      host.environment.dispose();
    },
  };
}

const menu = (win: Window, over = {}) =>
  sheetContextMenu(win, { rows: 1, cols: 1, locked: false, clear: () => {}, ...over });

test("Undo, Redo and the structure rows are the window's commands' rows", () => {
  const { win, done } = setup();
  try {
    const items = menu(win).items();
    expect(items.map((i) => (i.isSeparator() ? "-" : i.getText()))).toEqual([
      "Undo",
      "Redo",
      "-",
      "Insert row above",
      "Insert column left",
      "Delete row",
      "Delete column",
      "-",
      "Clear contents",
    ]);
    for (const [index, id] of [
      [0, "edit.undo"],
      [1, "edit.redo"],
      ...STRUCTURE_COMMANDS.map(({ id }, i) => [3 + i, id] as const),
    ] as const) {
      const command = requiredFixtureValue(
        win.command(id),
        "Undo, Redo and the structure rows are the window's commands' rows requires win.command(id)",
      );
      expect(items[index].getIcon()).toBe(command.getIcon());
      expect(items[index].isEnabled()).toBe(command.isEnabled());
      expect(items[index].getShortcutHint()).toBe(command.shortcutHint());
    }
  } finally {
    done();
  }
});

test("a structure row is worded for the selection and runs its command once", () => {
  const calls: string[] = [];
  const { win, done } = setup({ onStructure: (axis, kind) => void calls.push(`${axis}:${kind}`) });
  try {
    const items = menu(win, { rows: 3, cols: 2 }).items();
    expect(items[3].getText()).toBe("Insert 3 rows above");
    expect(items[4].getText()).toBe("Insert 2 columns left");
    expect(items[5].getText()).toBe("Delete 3 rows");
    items[3].click();
    items[6].click();
    expect(calls).toEqual(["row:insert", "col:delete"]);
  } finally {
    done();
  }
});

test("a read-only sheet greys the structure rows out because the commands are", () => {
  const { win, view, done } = setup();
  try {
    view.handle.setEditable(false);
    const items = menu(win, { locked: true }).items();
    for (const index of [3, 4, 5, 6]) expect(items[index].isEnabled()).toBe(false);
    expect(items[8].isEnabled()).toBe(false);
    const calls: string[] = [];
    requiredFixtureValue(
      win.command("sheet.insert-row"),
      'a read-only sheet greys the structure rows out because the commands are requires win.command("sheet.insert-row")',
    ).onRun(() => void calls.push("ran"));
    items[3].click();
    expect(calls).toEqual([]);
  } finally {
    done();
  }
});

test("a row follows its command's enabled state after the menu is built", () => {
  const { win, view, done } = setup();
  try {
    const items = menu(win).items();
    expect(items[3].isEnabled()).toBe(true);
    view.handle.setEditable(false);
    expect(items[3].isEnabled()).toBe(false);
    view.handle.setEditable(true);
    expect(items[3].isEnabled()).toBe(true);
  } finally {
    done();
  }
});

test("Clear contents runs the clear handler once", () => {
  const { win, done } = setup();
  try {
    let cleared = 0;
    menu(win, { clear: () => void cleared++ })
      .items()[8]
      .click();
    expect(cleared).toBe(1);
  } finally {
    done();
  }
});
