// Desktop right-click menu. Two top-level rows with flyout submenus:
//   Toys ▸ None, <all wallpaper apps>
//   New  ▸ <every app's `creates:` entries>
// All menu mechanics (submenus, triangle trick, keyboard nav, click
// outside, viewport clamping) live in sdk/gui/menu.ts. The "New" submenu
// is registry-driven — adding a new createable type means adding a
// `creates:` entry to the owning app, no changes here.
//
// Dynamic import of the .ts engine: this module is statically imported by
// main.js (part of the pre-swControlled boot graph), so a static import of
// a .ts file would break the first uncontrolled page load — see main.js's
// `swControlled` comment.

import { appsByCategory, currentVisualId, creatableFiles } from "../app-registry.ts";
import { setWallpaper, getWallpaper } from "./wallpaper.ts";
import { createFile } from "../file-creator.ts";
import { cursorPosition } from "../cursor.ts";
import { workingArea } from "../window-manager/index.ts";
import { clampToMain } from "./section-layout.ts";

const DESKTOP_GUARD =
  ".yore-window, yore-taskbar, yore-start-menu, yore-desktop-icon, .yore-context-menu, a, button, input, textarea, select, label, dialog.yore-dialog-sheet, .yore-dialog-sheet-dim";

// Lazy — re-evaluates currentVisual/savedWp + wallpaper list each open.
function wallpaperItems() {
  const currentVisual = currentVisualId();
  const currentSaved = getWallpaper();
  const out = [
    {
      label: "None",
      current: !currentSaved && !currentVisual,
      action: () => setWallpaper(null),
    },
  ];
  const wallpapers = appsByCategory("wallpaper")
    .slice()
    .sort((a, b) => a.label.localeCompare(b.label));
  for (const w of wallpapers) {
    out.push({
      label: w.label,
      current: currentSaved === w.id || currentVisual === w.id,
      action: () => setWallpaper(w.id),
    });
  }
  return out;
}

// Desktop icons anchor top-right (right offset + top offset) and snap
// to a 40-pixel grid. Translate the cursor to that coordinate system,
// clamped into the main section so "New" can't drop a file into the
// area owned by the Trash.
const GRID = 40;
function snap(v: number) {
  return Math.round(v / GRID) * GRID;
}
function cursorToAnchor(cursor: { x: number; y: number }) {
  return clampToMain(
    {
      x: Math.max(0, snap(window.innerWidth - cursor.x)),
      y: Math.max(0, snap(cursor.y)),
    },
    workingArea(),
  );
}

// Pull creatable items live from the registry every open so new apps'
// `creates:` entries appear without any wiring here. Position is read
// at fire time (when the user clicks the leaf) so the new item lands
// under wherever the cursor is right then — usually the menu item
// itself, which is what the user is pointing at.
function newItems() {
  return creatableFiles().map((spec) => ({
    label: spec.label,
    icon: spec.icon ?? undefined,
    action: () => {
      const at = cursorToAnchor(cursorPosition());
      return createFile(spec as unknown as Parameters<typeof createFile>[0], "/Home/Desktop", {
        x: at.x,
        y: at.y,
      });
    },
  }));
}

export function initDesktopContextMenu() {
  document.addEventListener("contextmenu", (e) => {
    const tgt = e.target as HTMLElement;
    if (tgt.closest && tgt.closest(DESKTOP_GUARD)) return;
    e.preventDefault();
    const x = e.clientX;
    const y = e.clientY;
    import("../../sdk/gui/menu.ts").then(({ openMenu }) => {
      openMenu({
        x,
        y,
        items: [
          { label: "Toys", items: wallpaperItems },
          { label: "New", items: newItems },
        ],
      });
    });
  });
}
