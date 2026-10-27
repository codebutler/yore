// The Pages tree's right-click menu. New Page, New Folder and Open in Surf are
// commands the window already has (`spin.*`), so those rows are the commands'
// own: glyph, label and enabled state are theirs and choosing one runs it
// once. The commands act on the tree's selection, so the view selects what was
// clicked before it builds this menu. Rename, Duplicate and Delete act on the
// clicked row itself and stay object rows.

import { Menu, type Window } from "../../sdk/gui/toolkit.ts";

/** What the object rows do to the clicked row. */
export interface SpinTreeObjectRows {
  rename: () => unknown;
  duplicate: () => unknown;
  remove: () => unknown;
}

export function spinTreeMenu(
  window: Window,
  kind: "leaf" | "branch" | "root",
  rows: SpinTreeObjectRows,
): Menu {
  const command = (id: string): Menu[] => {
    const found = window.command(id);
    return found ? [found.menuItem()] : [];
  };
  const object = (label: string, icon: string, run: () => unknown) =>
    new Menu(label).icon(icon).onClick(() => void run());
  const items: Menu[] =
    kind === "leaf"
      ? [
          ...command("spin.open-in-surf"),
          object("Rename", "edit", rows.rename),
          object("Duplicate", "copy", rows.duplicate),
          new Menu().separator(),
          object("Delete", "trash", rows.remove),
        ]
      : kind === "branch"
        ? [
            ...command("spin.new-page"),
            ...command("spin.new-folder"),
            new Menu().separator(),
            object("Rename", "edit", rows.rename),
            object("Delete", "trash", rows.remove),
          ]
        : [...command("spin.new-page"), ...command("spin.new-folder")];
  return new Menu().replaceItems(items);
}
