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

// Pull creatable items live from the registry every open so new apps'
// `creates:` entries appear without any wiring here.
function newItems() {
  return creatableFiles().map((spec) => ({
    label: spec.label,
    icon:  spec.icon,
    action: () => createFile(spec, '/Home/Desktop'),
  }));
}

export function initDesktopContextMenu() {
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest && e.target.closest(DESKTOP_GUARD)) return;
    e.preventDefault();
    openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: 'Wallpaper', items: wallpaperItems },
        { label: 'New',       items: newItems       },
      ],
    });
  });
}
