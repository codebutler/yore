// Desktop right-click menu — wallpapers only (apps live in Start now).
// Sub-menus: Set Wallpaper, New, View. The legacy js/desktop-menu.js is
// retired in favor of this.

import { wireContextMenuKeyboard } from '../context-menu-keyboard.js';
import { appsByCategory, currentVisualId } from '../app-registry.js';
import { setWallpaper, getWallpaper } from './wallpaper.js';
import { list as vfsList, mkdir, write as vfsWrite } from '../vfs/index.js';

const DESKTOP_GUARD = 'cb-window, cb-taskbar, cb-start-menu, cb-desktop-icon, .cb-context-menu, a, button, input, textarea, select, label';
const MENU_ID = 'desktop-context-menu';

let activeUnregister = null;

function closeMenu() {
  if (activeUnregister) { activeUnregister(); activeUnregister = null; }
  const m = document.getElementById(MENU_ID);
  if (m) m.remove();
}

function sectionHeader(text) {
  const el = document.createElement('div');
  el.className = 'cb-context-menu-header';
  el.textContent = text;
  return el;
}

function menuItem(label, onClick, opts = {}) {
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

async function uniqueName(parent, base) {
  const items = await vfsList(parent);
  const names = new Set(items.map((i) => i.name));
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(`${base.replace(/(\.[^.]+)?$/, '')} ${n}${base.includes('.') ? base.match(/(\.[^.]+)?$/)[0] : ''}`)) n++;
  const ext = base.includes('.') ? base.match(/(\.[^.]+)?$/)[0] : '';
  const stem = base.replace(/(\.[^.]+)?$/, '');
  return `${stem} ${n}${ext}`;
}

async function newFolder() {
  const name = await uniqueName('/Home/User/Desktop', 'New Folder');
  await mkdir('/Home/User/Desktop/' + name);
  // Position near top-left for now; user can drag.
  const path = '/Home/User/Desktop/' + name;
  await vfsWrite(path, { type: 'folder', x: 40, y: 520 });
}

async function newNote() {
  const name = await uniqueName('/Home/User/Desktop', 'New Note.txt');
  await vfsWrite('/Home/User/Desktop/' + name, {
    type: 'doc', body: '', x: 40, y: 520,
  });
}

function openMenu(x, y) {
  closeMenu();
  const menu = document.createElement('div');
  menu.id = MENU_ID;
  menu.className = 'cb-context-menu';

  const kbItems = [];

  // Wallpapers
  menu.appendChild(sectionHeader('WALLPAPER'));
  const currentVisual = currentVisualId();
  const currentSavedWp = getWallpaper();
  const noneItem = menuItem('None', () => setWallpaper(null), { current: !currentSavedWp && !currentVisual });
  menu.appendChild(noneItem);
  kbItems.push({ el: noneItem, label: 'None', activate: () => setWallpaper(null) });
  const wallpapers = appsByCategory('wallpaper').slice().sort((a, b) => a.label.localeCompare(b.label));
  for (const w of wallpapers) {
    const isCurrent = currentSavedWp === w.id || currentVisual === w.id;
    const item = menuItem(w.label, () => setWallpaper(w.id), { current: isCurrent });
    menu.appendChild(item);
    kbItems.push({ el: item, label: w.label, activate: () => setWallpaper(w.id) });
  }

  // New
  menu.appendChild(sectionHeader('NEW'));
  const folderItem = menuItem('Folder', () => newFolder());
  const noteItem = menuItem('Note', () => newNote());
  menu.appendChild(folderItem);
  menu.appendChild(noteItem);
  kbItems.push({ el: folderItem, label: 'Folder', activate: () => newFolder() });
  kbItems.push({ el: noteItem, label: 'Note', activate: () => newNote() });

  document.body.appendChild(menu);

  // Clamp to viewport.
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  menu.style.top  = Math.min(y, window.innerHeight - rect.height - 8) + 'px';

  activeUnregister = wireContextMenuKeyboard(menu, kbItems, closeMenu);

  setTimeout(() => {
    function onOutside(ev) {
      if (menu.contains(ev.target)) return;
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
