import { Menu } from "../../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../../sdk/system/environment.ts";
// Scripts menu — opens from the Scripts button in the buddy-list
// footer. Built dynamically each open from listScripts() so the per-
// script enable toggles reflect current state. Show Console / Reload
// are the standard top entries; "Open Scripts Folder…" launches Filer
// at the seed dir so the user can drop in / rename / delete files.

import { literalCaption, openMenu } from "../../../sdk/gui/menu.ts";
import type { DialogParent } from "../../../sdk/system/dialog.ts";
import { Filer } from "../../../sdk/system/scripting/clients.ts";
import { showConsole, reload, listScripts, setEnabled, scriptsDir } from "./index.ts";

export async function openScriptsMenu(
  anchor: { left: number; bottom: number },
  parent: DialogParent = null,
) {
  const items: Menu[] = [
    new Menu("Show Console").onClick(() => showConsole()),
    new Menu("Reload Scripts").onClick(() => reload()),
    new Menu("Open Scripts Folder…").onClick(async () => {
      await Filer.openFolder({ path: scriptsDir() });
    }),
  ];
  const list = await listScripts();
  if (list.length > 0) {
    items.push(new Menu().separator());
    for (const s of list) {
      items.push(
        new Menu(literalCaption(s.name))
          .checked(s.enabled)
          .onClick(() => setEnabled(s.name, !s.enabled, parent)),
      );
    }
  }
  openMenu(
    {
      x: anchor.left,
      y: anchor.bottom,
      menu: new Menu().replaceItems(items),
    },
    desktopEnvironment(),
  );
}
