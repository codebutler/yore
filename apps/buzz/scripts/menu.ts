import { Menu } from "../../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../../sdk/system/environment.ts";
// Scripts menu — opens from the Scripts button in the buddy-list
// footer. Built dynamically each open from listScripts() so the per-
// script enable toggles reflect current state. Show Console / Reload
// are the standard top entries; "Open Scripts Folder…" launches Filer
// at the seed dir so the user can drop in / rename / delete files.

import { literalCaption, openMenu } from "../../../sdk/gui/menu.ts";
import { loadAppModule } from "../../../sdk/system/apps.ts";
import { showConsole, reload, listScripts, setEnabled, SCRIPTS_DIR } from "./index.ts";

export async function openScriptsMenu(anchor: { left: number; bottom: number }) {
  const items: Menu[] = [
    new Menu("Show Console").onClick(() => void showConsole()),
    new Menu("Reload Scripts").onClick(() => void reload()),
    new Menu("Open Scripts Folder…").onClick(async () => {
      const filer = await loadAppModule("filer");
      filer.openFile?.({ path: SCRIPTS_DIR });
    }),
  ];
  const list = await listScripts();
  if (list.length > 0) {
    items.push(new Menu().separator());
    for (const s of list) {
      items.push(
        new Menu(literalCaption(s.name))
          .checked(!!s.enabled)
          .onClick(() => void setEnabled(s.name, !s.enabled)),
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
