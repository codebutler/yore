// The card's right-click menu: Undo and Redo (the standard Edit commands) and
// the Card commands, every row built from the command the window already has,
// so its label, key hint and enabled state are the command's and choosing it
// runs it once.

import { Menu, type Window } from "../../sdk/gui/toolkit.ts";

const ROWS = [
  "edit.undo",
  "edit.redo",
  "separator",
  "slide.new-card",
  "slide.duplicate-card",
  "slide.delete-card",
] as const;

const TEXT_ROWS = [
  "edit.undo",
  "edit.redo",
  "separator",
  "edit.cut",
  "edit.copy",
  "edit.paste",
  "edit.select-all",
] as const;

function commandsMenu(window: Window, rows: readonly string[]): Menu {
  return new Menu().replaceItems(
    rows.flatMap((id) => {
      if (id === "separator") return [new Menu().separator()];
      const command = window.command(id);
      return command ? [command.menuItem()] : [];
    }),
  );
}

export function slideContextMenu(window: Window): Menu {
  return commandsMenu(window, ROWS);
}

/** The active text box's edit actions; the same commands power its palette. */
export function slideTextContextMenu(window: Window): Menu {
  return commandsMenu(window, TEXT_ROWS);
}
