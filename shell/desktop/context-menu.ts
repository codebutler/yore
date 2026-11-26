import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Desktop right-click menu. Two flyout submenus and an Appearance shortcut:
//   Toys ▸ None, <all wallpaper apps>
//   New  ▸ <every app's `creates:` entries>
// All menu mechanics (submenus, triangle trick, keyboard nav, click
// outside, viewport clamping) live in sdk/gui/menu.ts. The "New" submenu
// is registry-driven — adding a new createable type means adding a
// `creates:` entry to the owning app, no changes here.

import { appsByCategory, currentVisualId, creatableFiles, openApp } from "../../sdk/system/apps.ts";
import { setWallpaper, getWallpaper } from "./wallpaper.ts";
import { createFile } from "../../sdk/system/files/internal/file-creator.ts";
import { folder } from "../../sdk/system/files.ts";
import { cursorPosition } from "../../sdk/system/appearance/internal/cursor.ts";
import { workingArea } from "../../sdk/system/windows/internal/index.ts";
import { snapToCell } from "./section-layout.ts";
import { Menu } from "../../sdk/gui/toolkit.ts";
import { onDesktopContextRequest } from "../../sdk/platform/input.ts";

// Rebuilt as it opens: the current visual/saved wallpaper and the list.
function wallpaperItems(): Menu[] {
  const currentVisual = currentVisualId();
  const currentSaved = getWallpaper();
  const out = [
    new Menu("None").checked(!currentSaved && !currentVisual).onClick(() => setWallpaper(null)),
  ];
  const wallpapers = appsByCategory("wallpaper")
    .slice()
    .sort((a, b) => a.label.localeCompare(b.label));
  for (const w of wallpapers)
    out.push(
      new Menu(w.label)
        .checked(currentSaved === w.id || currentVisual === w.id)
        .onClick(() => setWallpaper(w.id)),
    );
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
function newItems(): Menu[] {
  return creatableFiles().map((spec) =>
    new Menu(spec.label).icon(spec.icon ?? null).onClick(() => {
      const at = cursorToAnchor(cursorPosition());
      return createFile(spec, folder("desktop"), { x: at.x, y: at.y });
    }),
  );
}

export function initDesktopContextMenu() {
  let active = true;
  const stop = onDesktopContextRequest(({ x, y }) => {
    const environment = desktopEnvironment();
    environment.retirement.own(
      import("../../sdk/gui/menu.ts").then(({ liveMenu, openMenu }) => {
        if (!active) return;
        openMenu(
          {
            menu: new Menu().replaceItems([
              liveMenu("Toys", wallpaperItems),
              liveMenu("New", newItems),
              new Menu("Appearance").onClick(() => openApp("settings-display")),
            ]),
            x,
            y,
          },
          environment,
        );
      }),
    );
  });
  return () => {
    active = false;
    stop();
  };
}
