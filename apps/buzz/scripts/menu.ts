import { desktopEnvironment } from "../../../../sdk/system/environment/internal/ui-environment.ts";
// Scripts menu — opens from the Scripts button in the buddy-list
// footer. Built dynamically each open from listScripts() so the per-
// script enable toggles reflect current state. Show Console / Reload
// are the standard top entries; "Open Scripts Folder…" launches Filer
// at the seed dir so the user can drop in / rename / delete files.

import { openMenu, type MenuItem } from "../../../../sdk/gui/menu.ts";
import { loadAppModule } from "../../../../sdk/system/apps.ts";
import { showConsole, reload, listScripts, setEnabled, SCRIPTS_DIR } from "./index.ts";

export async function openScriptsMenu(anchor: { left: number; bottom: number }) {
  const items: MenuItem[] = [
    { label: "Show Console", action: () => void showConsole() },
    { label: "Reload Scripts", action: () => void reload() },
    {
      label: "Open Scripts Folder…",
      action: async () => {
        const filer = await loadAppModule("filer");
        filer.openFile?.({ path: SCRIPTS_DIR });
      },
    },
  ];
  const list = await listScripts();
  if (list.length > 0) {
    items.push({ separator: true });
    for (const s of list) {
      items.push({
        label: s.name,
        current: s.enabled,
        action: () => void setEnabled(s.name, !s.enabled),
      });
    }
  }
  openMenu(
    {
      x: anchor.left,
      y: anchor.bottom,
      items,
    },
    desktopEnvironment(),
  );
}
