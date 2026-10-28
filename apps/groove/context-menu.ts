// The piano roll's right-click menu. Every row runs a command the window
// already has (the standard Edit commands, and Delete Notes), so each row is
// that command's own: its label, key hint and enabled state are the
// command's, and choosing it runs it once.

import { Menu, type Window } from "../../sdk/gui/toolkit.ts";

const ROWS = [
  "edit.undo",
  "edit.redo",
  "separator",
  "edit.cut",
  "edit.copy",
  "edit.paste",
  "groove.delete",
  "edit.select-all",
] as const;

export function grooveContextMenu(window: Window): Menu {
  return new Menu().replaceItems(
    ROWS.flatMap((id) => {
      if (id === "separator") return [new Menu().separator()];
      const command = window.command(id);
      return command ? [command.menuItem()] : [];
    }),
  );
}
