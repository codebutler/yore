// Desktop right-click menu. Two top-level rows with flyout submenus:
//   Wallpaper ▸ None, <all wallpaper apps>
//   New       ▸ <every app's `creates:` entries>
// All menu mechanics (submenus, triangle trick, keyboard nav, click
// outside, viewport clamping) live in js/menu.js. The "New" submenu
// is registry-driven — adding a new createable type means adding a
// `creates:` entry to the owning app, no changes here.

import { openMenu } from '../menu.js';
import { appsByCategory, currentVisualId, creatableFiles } from '../app-registry.js';
import { setWallpaper, getWallpaper } from './wallpaper.js';
import { createFile } from '../file-creator.js';

const DESKTOP_GUARD = 'cb-window, cb-taskbar, cb-start-menu, cb-desktop-icon, .cb-context-menu, a, button, input, textarea, select, label';

// Lazy — re-evaluates currentVisual/savedWp + wallpaper list each open.
function wallpaperItems() {
  const currentVisual = currentVisualId();
  const currentSaved = getWallpaper();
  const out = [{
    label: 'None',
    current: !currentSaved && !currentVisual,
    action: () => setWallpaper(null),
  }];
  const wallpapers = appsByCategory('wallpaper').slice()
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
// to a 40-pixel grid. Translate the cursor to that coordinate system.
const GRID = 40;
function snap(v) { return Math.round(v / GRID) * GRID; }
function cursorToAnchor(cursor) {
  return {
    x: Math.max(0, snap(window.innerWidth  - cursor.x)),
    y: Math.max(0, snap(cursor.y)),
  };
}

// Pull creatable items live from the registry every open so new apps'
// `creates:` entries appear without any wiring here. Items drop on
// the desktop at the cursor's snapped position so new things land
// where the user right-clicked.
function newItemsAt(cursor) {
  const at = cursorToAnchor(cursor);
  return creatableFiles().map((spec) => ({
    label: spec.label,
    icon:  spec.icon,
    action: () => createFile(spec, '/Home/Desktop', { x: at.x, y: at.y }),
  }));
}

export function initDesktopContextMenu() {
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest && e.target.closest(DESKTOP_GUARD)) return;
    e.preventDefault();
    const cursor = { x: e.clientX, y: e.clientY };
    openMenu({
      x: cursor.x,
      y: cursor.y,
      items: [
        { label: 'Wallpaper', items: wallpaperItems },
        { label: 'New',       items: () => newItemsAt(cursor) },
      ],
    });
  });
}
