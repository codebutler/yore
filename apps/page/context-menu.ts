// The page's right-click menu. Every row runs a command the window already
// has (the standard Edit commands, Bold, Italic, Insert Link), so each is that
// command's own row: its glyph, key hint and enabled state are the command's,
// and choosing it runs it once. Nothing here restates what a command does.

import { Menu, type Window } from "../../sdk/gui/toolkit.ts";

export interface PageContextMenuOpts {
  /** The pressed place is on a link: the Link row edits it. */
  onLink: boolean;
}

const ROWS = [
  "edit.undo",
  "edit.redo",
  "separator",
  "edit.cut",
  "edit.copy",
  "edit.paste",
  "edit.select-all",
  "separator",
  "page.bold",
  "page.italic",
  "page.link",
] as const;

export function pageContextMenu(window: Window, opts: PageContextMenuOpts): Menu {
  return new Menu().replaceItems(
    ROWS.flatMap((id) => {
      if (id === "separator") return [new Menu().separator()];
      const command = window.command(id);
      if (!command) return [];
      const row = command.menuItem();
      // The same command, named for the link it will edit.
      if (id === "page.link" && opts.onLink) row.text("Edit Link…");
      return [row];
    }),
  );
}
