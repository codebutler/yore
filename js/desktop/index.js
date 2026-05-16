// Desktop icon renderer. Reads /Home/Desktop entries from the VFS,
// stamps a <cb-desktop-icon> for each at its saved {x, y}, and re-renders
// on any change under that prefix. Subscribes once at init.
//
// Double-click goes through js/file-opener.js — see openEntry there
// for the full resolution order (alias → launch types → shortcut →
// creator → opens lookup).

import { list as vfsList, resolveAlias, subscribe as vfsSubscribe, remove as vfsRemove, emptyTrash } from '../vfs/index.js';
import { openEntry as openFileEntry } from '../file-opener.js';
import { wireDrag, wireBuiltinDrag } from './icon-drag.js';
import { restoreWallpaper } from './wallpaper.js';
import { openIconMenu } from '../icon-menu.js';
import { openContextMenu } from '../context-menu.js';
import { workingArea } from '../window-manager/index.js';

// Icon footprint (matches cb-desktop-icon.css). Used to clamp icon
// positions so a shrunken viewport doesn't leave them behind the
// taskbar or off the right edge. Approximate is fine — the clamp
// just keeps the icon visually on-screen; the persisted {x, y}
// remains untouched so resizing back up restores the original spot.
const ICON_W = 80;
const ICON_H = 80;

// Clamp a (right, top) pair into the current working area.
function clampPosition(right, top) {
  const wa = workingArea();
  return {
    right: Math.max(0, Math.min(right, Math.max(0, wa.width - ICON_W))),
    top:   Math.max(0, Math.min(top,   Math.max(0, wa.height - ICON_H))),
  };
}

// Built-in icons live in the DOM only, never in the VFS. They can't be
// trashed/renamed and don't wear the shortcut-arrow overlay. Position
// is persisted to localStorage instead of the VFS.
const BUILTIN_POS_KEY = 'cb.desktop-builtin-positions';
function loadBuiltinPositions() {
  try { return JSON.parse(localStorage.getItem(BUILTIN_POS_KEY)) || {}; }
  catch { return {}; }
}
export function saveBuiltinPosition(id, pos) {
  const all = loadBuiltinPositions();
  all[id] = pos;
  try { localStorage.setItem(BUILTIN_POS_KEY, JSON.stringify(all)); }
  catch { /* private mode */ }
}

let desktopEl = null;

function iconGlyphClass(entry) {
  // Aliases inherit their target's icon; the renderer follows aliases
  // shallowly for display purposes only (not for action — that's the
  // double-click resolver's job).
  if (entry.type === 'alias') {
    // Best-effort: if alias.target starts with /Apps, we can
    // infer the kind from the path. For deeper accuracy we'd need a
    // sync stat, but our renderer is async and we re-render on change.
    return entry.icon || null;
  }
  return entry.icon || null;
}

function nameOf(entry) {
  return entry.label || entry.name || '';
}

async function renderIcon(entry) {
  const icon = document.createElement('cb-desktop-icon');
  icon.dataset.path = entry.path;
  // Icons anchor to the top-right of the viewport. x = pixels from the
  // right edge; y = pixels from the top. Positions clamp to the
  // current working area so a shrunken viewport doesn't strand them
  // off-screen; the VFS-stored {x, y} is left alone so growing the
  // viewport back restores the original placement.
  {
    const { right, top } = clampPosition(entry.x ?? 40, entry.y ?? 40);
    icon.style.right = right + 'px';
    icon.style.top   = top + 'px';
  }
  icon.title = nameOf(entry);
  // Aliases and shortcuts get a small arrow badge in the corner.
  if (entry.type === 'alias' || entry.type === 'shortcut') {
    icon.classList.add('is-shortcut');
  }

  const glyphWrap = document.createElement('div');
  glyphWrap.className = 'cb-desktop-glyph';

  // For aliases, resolve once for the icon hint (display only).
  let displayEntry = entry;
  let glyphClass = entry.icon;
  if (entry.type === 'alias') {
    try {
      const target = await resolveAlias(entry.path);
      if (target) {
        displayEntry = target;
        glyphClass = entry.icon || target.icon || null;
      }
    } catch (e) { /* broken alias — fall through with no icon */ }
  } else {
    glyphClass = entry.icon || null;
  }
  // PC alias to / should use a computer icon, not the generic folder.
  if (entry.type === 'alias' && entry.target === '/') {
    glyphClass = 'px-computer';
  }
  // Trash alias to /Home/Trash gets the trash glyph (full/empty flips
  // when contents change — handled by re-render on subscribe).
  if (entry.type === 'alias' && entry.target === '/Home/Trash') {
    const t = await vfsList('/Home/Trash').catch(() => []);
    glyphClass = t.length > 0 ? 'px-trash-filled' : 'px-trash';
  }

  if (glyphClass) {
    const g = document.createElement('span');
    g.className = 'px-icon ' + glyphClass;
    glyphWrap.appendChild(g);
  } else {
    // Generic mini-window fallback for entries without an icon hint.
    const g = document.createElement('div');
    g.className = 'cb-desktop-mini-window';
    glyphWrap.appendChild(g);
  }
  icon.appendChild(glyphWrap);

  const label = document.createElement('div');
  label.className = 'cb-desktop-name';
  label.textContent = nameOf(entry);
  icon.appendChild(label);

  // Double-click: resolve + dispatch.
  icon.addEventListener('dblclick', (e) => {
    e.preventDefault();
    openEntry(entry).catch((err) => console.error('[desktop] open failed:', err));
  });

  // Single click selects (visual only for now).
  icon.addEventListener('click', (e) => {
    e.stopPropagation();
    desktopEl.querySelectorAll('cb-desktop-icon.selected').forEach((el) => el.classList.remove('selected'));
    icon.classList.add('selected');
  });

  // Right-click → shared icon context menu (Open / Rename / Trash /
  // Properties). Stops propagation so the bare-desktop wallpaper menu
  // doesn't also fire.
  icon.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openIconMenu(e.clientX, e.clientY, entry, { onOpen: () => openEntry(entry) });
  });

  // Drag-to-position, persists back to the VFS.
  wireDrag(icon, entry.path);

  return icon;
}

async function openEntry(entry) {
  try {
    await openFileEntry(entry);
  } catch (err) {
    if (err && err.code === 'EBROKENALIAS') {
      showBrokenAliasToast(err.entry || entry);
      return;
    }
    throw err;
  }
}

function showBrokenAliasToast(entry) {
  // Minimal toast — re-uses the saver lock prompt's reject styling
  // semantics (transient, fixed-position). Keep it simple.
  const toast = document.createElement('div');
  toast.className = 'cb-toast';
  toast.textContent = `"${nameOf(entry)}" could not be found.`;
  const btn = document.createElement('button');
  btn.textContent = 'Remove';
  btn.addEventListener('click', () => {
    vfsRemove(entry.path).catch(() => {});
    toast.remove();
  });
  toast.appendChild(btn);
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 5000);
}

// Rerender concurrency: two subscriptions (Desktop + Trash) can fire
// nearly simultaneously during a moveToTrash (write→trash notify,
// remove→desktop notify). Without coalescing, the older listing can
// land last and overwrite the newer one, leaving a stale icon on the
// desktop. A generation counter guarantees only the most-recent run
// touches the DOM.
let rerenderGen = 0;
async function rerender() {
  if (!desktopEl) return;
  const myGen = ++rerenderGen;
  const entries = await vfsList('/Home/Desktop');
  if (myGen !== rerenderGen) return;
  // Pre-build all icons before touching the DOM so a stale concurrent
  // call can't interleave its DOM writes between ours.
  const iconNodes = [];
  for (const entry of entries) {
    iconNodes.push(await renderIcon(entry));
    if (myGen !== rerenderGen) return;
  }
  while (desktopEl.firstChild) desktopEl.removeChild(desktopEl.firstChild);
  for (const node of iconNodes) desktopEl.appendChild(node);
  await renderBuiltins();
}

async function renderBuiltins() {
  const positions = loadBuiltinPositions();
  const vh = window.innerHeight || 800;
  // Defaults: PC top-right, Trash bottom-right.
  const defaults = {
    pc:    { x: 40, y: 40 },
    trash: { x: 40, y: Math.max(360, vh - 120) },
  };
  const trashEntries = await vfsList('/Home/Trash').catch(() => []);
  const trashGlyph = trashEntries.length > 0 ? 'px-trash-filled' : 'px-trash';
  const specs = [
    { id: 'pc',    name: 'PC',    icon: 'px-computer', open: () => openFileEntry({ type: 'folder', path: '/' }) },
    { id: 'trash', name: 'Trash', icon: trashGlyph,    open: () => openFileEntry({ type: 'folder', path: '/Home/Trash' }) },
  ];
  for (const spec of specs) {
    const pos = positions[spec.id] || defaults[spec.id];
    desktopEl.appendChild(renderBuiltinIcon(spec, pos));
  }
}

function renderBuiltinIcon(spec, pos) {
  const icon = document.createElement('cb-desktop-icon');
  icon.dataset.builtin = spec.id;
  icon.classList.add('is-builtin');
  const { right, top } = clampPosition(pos.x, pos.y);
  icon.style.right = right + 'px';
  icon.style.top   = top + 'px';
  icon.title = spec.name;

  const glyphWrap = document.createElement('div');
  glyphWrap.className = 'cb-desktop-glyph';
  const g = document.createElement('span');
  g.className = 'px-icon ' + spec.icon;
  glyphWrap.appendChild(g);
  icon.appendChild(glyphWrap);

  const label = document.createElement('div');
  label.className = 'cb-desktop-name';
  label.textContent = spec.name;
  icon.appendChild(label);

  icon.addEventListener('dblclick', (e) => {
    e.preventDefault();
    spec.open();
  });
  icon.addEventListener('click', (e) => {
    e.stopPropagation();
    desktopEl.querySelectorAll('cb-desktop-icon.selected').forEach((el) => el.classList.remove('selected'));
    icon.classList.add('selected');
  });
  // Trim context menu — built-ins can't be renamed or trashed.
  icon.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const items = [{ label: 'Open', action: spec.open }];
    if (spec.id === 'trash') {
      items.push({ separator: true });
      items.push({ label: 'Empty Trash', action: () => emptyTrash() });
    }
    openContextMenu(e.clientX, e.clientY, items);
  });

  wireBuiltinDrag(icon, spec.id);
  return icon;
}

export async function initDesktop() {
  desktopEl = document.querySelector('cb-desktop');
  if (!desktopEl) return;
  await rerender();
  vfsSubscribe('/Home/Desktop', rerender);
  // Trash glyph also depends on /Home/Trash contents.
  vfsSubscribe('/Home/Trash', rerender);
  // Re-render on viewport resize so icon positions get clamped back
  // into the visible area when the window shrinks.
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { resizeTimer = null; rerender(); }, 100);
  });
  // Restore the user's previously-set wallpaper.
  await restoreWallpaper();
}
