// Desktop right-click menu — two top-level items, each with a flyout
// submenu:
//   Wallpaper ▸ None, <all kind:'wallpaper' apps>
//   New       ▸ Folder, Note
// Apps live in the Start menu now; this menu is desktop chrome only.

import { wireContextMenuKeyboard } from '../context-menu-keyboard.js';
import { appsByCategory, currentVisualId } from '../app-registry.js';
import { setWallpaper, getWallpaper } from './wallpaper.js';
import { list as vfsList, mkdir, write as vfsWrite } from '../vfs/index.js';

const DESKTOP_GUARD = 'cb-window, cb-taskbar, cb-start-menu, cb-desktop-icon, .cb-context-menu, a, button, input, textarea, select, label';
const MENU_ID = 'desktop-context-menu';
const SUBMENU_ID = 'desktop-context-submenu';

let activeUnregister = null;
let activeSubUnregister = null;

function closeSubmenu() {
  if (activeSubUnregister) { activeSubUnregister(); activeSubUnregister = null; }
  document.getElementById(SUBMENU_ID)?.remove();
  const parent = document.getElementById(MENU_ID);
  if (parent) {
    parent.querySelectorAll('.has-submenu.is-open').forEach((el) => el.classList.remove('is-open'));
  }
}

function closeMenu() {
  closeSubmenu();
  if (activeUnregister) { activeUnregister(); activeUnregister = null; }
  document.getElementById(MENU_ID)?.remove();
}

function leafItem(label, onClick, opts = {}) {
  const el = document.createElement('div');
  el.className = 'cb-context-menu-item';
  if (opts.current) el.classList.add('is-current');
  el.textContent = label;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
    onClick();
  });
  return el;
}

function parentItem(label) {
  const el = document.createElement('div');
  el.className = 'cb-context-menu-item has-submenu';
  const lab = document.createElement('span');
  lab.textContent = label;
  el.appendChild(lab);
  const arrow = document.createElement('span');
  arrow.className = 'cb-context-menu-arrow';
  arrow.textContent = '▸';
  el.appendChild(arrow);
  return el;
}

// ── Submenu builders (return [{label, action, current?}, ...]) ────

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
    { label: 'Folder', action: () => newFolder() },
    { label: 'Note',   action: () => newNote() },
  ];
}

// ── Submenu rendering ────────────────────────────────────────────

function openSubmenu(parentRow, items) {
  closeSubmenu();

  const sub = document.createElement('div');
  sub.id = SUBMENU_ID;
  sub.className = 'cb-context-menu';

  const kbItems = [];
  for (const it of items) {
    const el = leafItem(it.label, it.action, { current: it.current });
    sub.appendChild(el);
    kbItems.push({ el, label: it.label, activate: () => { closeMenu(); it.action(); } });
  }

  document.body.appendChild(sub);

  // Position: flyout to the right of the parent row, clamped to viewport.
  const parentMenu = document.getElementById(MENU_ID);
  const parentRect = parentMenu.getBoundingClientRect();
  const rowRect = parentRow.getBoundingClientRect();
  sub.style.left = parentRect.right + 'px';
  sub.style.top  = rowRect.top + 'px';
  const subRect = sub.getBoundingClientRect();
  if (subRect.right > window.innerWidth - 8) {
    sub.style.left = Math.max(8, parentRect.left - subRect.width) + 'px';
  }
  if (subRect.bottom > window.innerHeight - 8) {
    sub.style.top = Math.max(8, window.innerHeight - subRect.height - 8) + 'px';
  }

  parentRow.classList.add('is-open');
  activeSubUnregister = wireContextMenuKeyboard(sub, kbItems, closeSubmenu, { onLeft: closeSubmenu });
}

// ── Top-level menu ───────────────────────────────────────────────

// After the menu opens, hover-to-open is gated for this many ms — the
// cursor often starts over a parent row (right-click landed there) and
// flashing a submenu open before the user has read the menu is jarring.
// Clicks bypass the gate.
const HOVER_OPEN_DELAY_MS = 200;
let menuOpenTime = 0;

function openMenu(x, y) {
  closeMenu();
  menuOpenTime = performance.now();
  const menu = document.createElement('div');
  menu.id = MENU_ID;
  menu.className = 'cb-context-menu';

  const wallpaperRow = parentItem('Wallpaper');
  const newRow       = parentItem('New');

  function attachSubmenuTriggers(row, getItems) {
    // Hover → open after the grace period elapses.
    row.addEventListener('pointerenter', () => {
      if (performance.now() - menuOpenTime < HOVER_OPEN_DELAY_MS) return;
      openSubmenu(row, getItems());
    });
    // Click → open immediately (user is explicit).
    row.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openSubmenu(row, getItems());
    });
  }
  attachSubmenuTriggers(wallpaperRow, wallpaperItems);
  attachSubmenuTriggers(newRow, newItems);

  menu.appendChild(wallpaperRow);
  menu.appendChild(newRow);
  document.body.appendChild(menu);

  // Clamp to viewport.
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  menu.style.top  = Math.min(y, window.innerHeight - rect.height - 8) + 'px';

  // Keyboard nav: ArrowRight (via per-item `expand`) and Enter (via
  // `activate`) both open the focused parent's submenu.
  // Return false from activate so the helper doesn't auto-close the
  // parent menu while we're opening its submenu.
  const kbItems = [
    {
      el: wallpaperRow, label: 'Wallpaper',
      activate: () => { openSubmenu(wallpaperRow, wallpaperItems()); return false; },
      expand:   () => openSubmenu(wallpaperRow, wallpaperItems()),
    },
    {
      el: newRow, label: 'New',
      activate: () => { openSubmenu(newRow, newItems()); return false; },
      expand:   () => openSubmenu(newRow, newItems()),
    },
  ];
  activeUnregister = wireContextMenuKeyboard(menu, kbItems, closeMenu);

  // Outside-click closer (deferred so the same pointerdown doesn't close).
  setTimeout(() => {
    function onOutside(ev) {
      if (menu.contains(ev.target)) return;
      const sub = document.getElementById(SUBMENU_ID);
      if (sub && sub.contains(ev.target)) return;
      closeMenu();
      document.removeEventListener('pointerdown', onOutside, true);
    }
    document.addEventListener('pointerdown', onOutside, true);
  }, 0);
}

export function initDesktopContextMenu() {
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest && e.target.closest(DESKTOP_GUARD)) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY);
  });
}
