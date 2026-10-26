// Test-side observation of what a document window's title shows: the
// Command Palette's curated list with nothing typed, live submenus
// expanded. Command rows read as menu rows (label, action, check, submenu),
// so a test finds "Open…" or "Export ▸ Markdown" wherever the palette lists
// it — a `doc.*` command, or a legacy row (an app's `extraMenuItems`).
import { sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import type { MenuItem } from "../../sdk/gui/internal/menu-engine.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import type { Command } from "../../sdk/gui/commands.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";

function commandItem(command: Command): MenuItem {
  const children = command.getChildren();
  const submenu = command.getSubmenu();
  const checked = command.isChecked();
  return {
    label: command.getLabel(),
    disabled: !command.isEnabled(),
    ...(checked !== null ? { indicator: "check" as const, current: checked } : {}),
    ...(children.length
      ? { items: children.map(commandItem) }
      : submenu
        ? { items: submenu }
        : { action: () => void command.run() }),
  };
}

export async function titleMenuItems(win: Window): Promise<MenuItem[]> {
  const list = await windowSystem(win).paletteList();
  const rows: MenuItem[] = [];
  for (const row of list.rows) {
    if (row.kind === "legacy") rows.push(row.row);
    else if (row.kind === "command") rows.push(commandItem(row.command));
  }
  const expand = async (items: MenuItem[]): Promise<MenuItem[]> =>
    Promise.all(
      items.map(async (row) =>
        "items" in row && row.items
          ? { ...row, items: await expand(await sourceRows(row.items)) }
          : row,
      ),
    );
  return expand(rows);
}
