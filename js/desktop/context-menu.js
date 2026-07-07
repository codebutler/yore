// Desktop right-click menu. Two top-level rows with flyout submenus:
//   Toys ▸ None, <all wallpaper apps>
//   New  ▸ <every app's `creates:` entries>
// All menu mechanics (submenus, triangle trick, keyboard nav, click
// outside, viewport clamping) live in js/menu.js. The "New" submenu
// is registry-driven — adding a new createable type means adding a
// `creates:` entry to the owning app, no changes here.

import { openMenu } from "../menu.js";
import { appsByCategory, currentVisualId, creatableFiles } from "../app-registry.js";
import { setWallpaper, getWallpaper } from "./wallpaper.js";
import { createFile } from "../file-creator.js";
import { cursorPosition } from "../cursor.js";
import { workingArea } from "../window-manager/index.js";
import { clampToMain } from "./section-layout.js";

const DESKTOP_GUARD =
  "cb-window, cb-taskbar, cb-start-menu, cb-desktop-icon, .cb-context-menu, a, button, input, textarea, select, label, dialog.cb-dialog-sheet, .cb-dialog-sheet-dim";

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
function snap(v) {
  return Math.round(v / GRID) * GRID;
}
function cursorToAnchor(cursor) {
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
    icon: spec.icon,
    action: () => {
      const at = cursorToAnchor(cursorPosition());
      return createFile(spec, "/Home/Desktop", { x: at.x, y: at.y });
    },
  }));
}

// "Mount Host Folder…" — pick a real folder on the host machine and
// mount it into the VFS as a removable volume (File System Access API).
// Chromium-only; hidden where the picker doesn't exist. On success,
// open the new volume in Filer so the user sees where it landed.
function mountHostItems() {
  if (!("showDirectoryPicker" in window)) return null;
  return {
    label: "Mount Host Folder…",
    icon: "px-monitor",
    action: async () => {
      const { mountHostFolder } = await import("../vfs/host-mount.js");
      try {
        const path = await mountHostFolder();
        if (path) {
          // Same seam mounted ISOs use: stat the volume root and route
          // through the file-opener, which opens folders in Filer.
          const { stat } = await import("../vfs/index.js");
          const { openEntry } = await import("../file-opener.js");
          const vol = await stat(path);
          if (vol) await openEntry(vol);
        }
      } catch (err) {
        console.error("[desktop] host mount failed:", err);
      }
    },
  };
}

export function initDesktopContextMenu() {
  const hostItem = mountHostItems();
  document.addEventListener("contextmenu", (e) => {
    const tgt = /** @type {HTMLElement} */ (e.target);
    if (tgt.closest && tgt.closest(DESKTOP_GUARD)) return;
    e.preventDefault();
    openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "Toys", items: wallpaperItems },
        { label: "New", items: newItems },
        ...(hostItem ? [{ separator: true }, hostItem] : []),
      ],
    });
  });
}
