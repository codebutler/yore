// Test-side observation of the real menu projection, including live submenus.
import { titleMenu } from "../../sdk/system/documents.ts";
import { sourceRows } from "../../sdk/gui/internal/menu-tree.ts";
import type { MenuItem } from "../../sdk/gui/internal/menu-engine.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";

export async function titleMenuItems(win: Window): Promise<MenuItem[]> {
  const menu = await titleMenu(win);
  if (!menu) return [];
  const expand = async (rows: MenuItem[]): Promise<MenuItem[]> =>
    Promise.all(
      rows.map(async (row) =>
        "items" in row && row.items
          ? { ...row, items: await expand(await sourceRows(row.items)) }
          : row,
      ),
    );
  return expand(await sourceRows(menu));
}
