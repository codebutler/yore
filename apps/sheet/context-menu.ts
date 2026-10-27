// The grid's right-click menu. Undo, Redo and the structure rows run commands
// the window already has (`edit.undo`, `edit.redo`, `sheet.insert-row` …), so
// each is that command's own row: its glyph, key hint and enabled state are
// the command's, and choosing it runs it once. Only "Clear contents" acts on
// the clicked selection and has no command.

import { Menu, type Window } from "../../sdk/gui/toolkit.ts";
import { STRUCTURE_COMMANDS } from "./structure.ts";

export interface SheetContextMenuOpts {
  /** How many rows and columns the selection covers. */
  rows: number;
  cols: number;
  /** Whether the document is read-only. */
  locked: boolean;
  clear: () => void;
}

const plural = (n: number, one: string) => (n === 1 ? one : `${n} ${one}s`);

export function sheetContextMenu(window: Window, opts: SheetContextMenuOpts): Menu {
  const rows: Menu[] = [];
  for (const id of ["edit.undo", "edit.redo"]) {
    const command = window.command(id);
    if (command) rows.push(command.menuItem());
  }
  rows.push(new Menu().separator());
  for (const { id, axis, kind } of STRUCTURE_COMMANDS) {
    const command = window.command(id);
    if (!command) continue;
    const row = command.menuItem();
    // The command's row, worded for the selection it will act on.
    row.text(
      kind === "insert"
        ? axis === "row"
          ? `Insert ${plural(opts.rows, "row")} above`
          : `Insert ${plural(opts.cols, "column")} left`
        : `Delete ${plural(axis === "row" ? opts.rows : opts.cols, axis === "row" ? "row" : "column")}`,
    );
    rows.push(row);
  }
  rows.push(
    new Menu().separator(),
    new Menu("Clear contents")
      .icon("close")
      .shortcutHint("Del")
      .enabled(!opts.locked)
      .onClick(opts.clear),
  );
  return new Menu().replaceItems(rows);
}
