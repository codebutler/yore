// Desktop right-click menu. Two top-level rows with flyout submenus:
//   Wallpaper ▸ None, <all wallpaper apps>
//   New       ▸ Folder, Note
// All menu mechanics (submenus, triangle trick, keyboard nav, click
// outside, viewport clamping) live in js/menu.js.

import { openMenu } from '../menu.js';
import { appsByCategory, currentVisualId } from '../app-registry.js';
import { setWallpaper, getWallpaper } from './wallpaper.js';
import { list as vfsList, mkdir, write as vfsWrite } from '../vfs/index.js';

const DESKTOP_GUARD = 'cb-window, cb-taskbar, cb-start-menu, cb-desktop-icon, .cb-context-menu, a, button, input, textarea, select, label';

// ── Submenu item builders ────────────────────────────────────────────

async function uniqueName(parent, base) {
  const items = await vfsList(parent);
  const names = new Set(items.map((i) => i.name));
  if (!names.has(base)) return base;
  const ext = base.includes('.') ? base.match(/(\.[^.]+)?$/)[0] : '';
  const stem = base.replace(/(\.[^.]+)?$/, '');
  let n = 2;
  while (names.has(`${stem} ${n}${ext}`)) n++;
  return `${stem} ${n}${ext}`;
}

async function newFolder() {
  const name = await uniqueName('/Home/Desktop', 'New Folder');
  await mkdir('/Home/Desktop/' + name);
  await vfsWrite('/Home/Desktop/' + name, { type: 'folder', x: 40, y: 520 });
}

async function newNote() {
  const name = await uniqueName('/Home/Desktop', 'New Note.txt');
  await vfsWrite('/Home/Desktop/' + name, {
    type: 'doc', creator: 'notes', body: '', x: 40, y: 520,
  });
}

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

function newItems() {
  return [
    { label: 'Folder', action: newFolder },
    { label: 'Note',   action: newNote   },
  ];
}

// ── Wiring ────────────────────────────────────────────────────────────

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
