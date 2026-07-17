// Scripts menu — opens from the Scripts button in the buddy-list
// footer. Built dynamically each open from listScripts() so the per-
// script enable toggles reflect current state. Show Console / Reload
// are the standard top entries; "Open Scripts Folder…" launches Filer
// at the seed dir so the user can drop in / rename / delete files.

import { openMenu, type MenuItem } from "../../../../sdk/gui/menu.ts";
import { loadAppModule } from "../../../app-registry.js";
import { showConsole, reload, listScripts, setEnabled, SCRIPTS_DIR } from "./index.ts";

export async function openScriptsMenu(anchor: {
  left?: number;
  bottom?: number;
  getBoundingClientRect?: () => { left: number; bottom: number };
}) {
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
  // `anchor` may be a DOM element (classic callers) or a plain
  // { left, bottom } bounds object (the toolkit buddy-list view, which has no
  // element to hand us — it anchors from the click's ClickInfo bounds).
  const rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
  openMenu({
    x: rect.left,
    y: rect.bottom,
    items,
  });
}
