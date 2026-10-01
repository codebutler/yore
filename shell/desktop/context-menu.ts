import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Desktop right-click menu. Two top-level rows with flyout submenus:
//   Toys ▸ None, <all wallpaper apps>
//   New  ▸ <every app's `creates:` entries>
// All menu mechanics (submenus, triangle trick, keyboard nav, click
// outside, viewport clamping) live in sdk/gui/menu.ts. The "New" submenu
// is registry-driven — adding a new createable type means adding a
// `creates:` entry to the owning app, no changes here.

import { appsByCategory, currentVisualId, creatableFiles } from "../../sdk/system/apps.ts";
import { setWallpaper, getWallpaper } from "./wallpaper.ts";
import { createFile } from "../../sdk/system/files/internal/file-creator.ts";
import { cursorPosition } from "../../sdk/system/appearance/internal/cursor.ts";
import { workingArea } from "../../sdk/system/windows/internal/index.ts";
import { snapToCell } from "./section-layout.ts";
import { Icon } from "../../sdk/gui/toolkit.ts";
import { onDesktopContextRequest } from "../../sdk/platform/input.ts";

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
// to the 96×80 icon cell grid. Translate the cursor to that coordinate
// system, clamped into the main section so "New" can't drop a file into
// the area owned by the Trash.
function cursorToAnchor(cursor: { x: number; y: number }) {
  const area = workingArea();
  return snapToCell(
    {
      x: Math.max(0, area.right - cursor.x),
      y: Math.max(0, cursor.y - area.top),
    },
    area,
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
    icon: spec.icon ? new Icon(spec.icon.slice(3)) : undefined,
    action: () => {
      const at = cursorToAnchor(cursorPosition());
      return createFile(spec, "/Home/Desktop", {
        x: at.x,
        y: at.y,
      });
    },
  }));
}

export function initDesktopContextMenu() {
  let active = true;
  const stop = onDesktopContextRequest(({ x, y }) => {
    import("../../sdk/gui/menu.ts").then(({ openMenu }) => {
      if (!active) return;
      openMenu(
        {
          x,
          y,
          items: [
            { label: "Toys", items: wallpaperItems },
            { label: "New", items: newItems },
          ],
        },
        desktopEnvironment(),
      );
    });
  });
  return () => {
    active = false;
    stop();
  };
}
