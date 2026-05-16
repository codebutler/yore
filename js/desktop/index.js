// Desktop icon renderer. Reads /Home/User/Desktop entries from the VFS,
// stamps a <cb-desktop-icon> for each at its saved {x, y}, and re-renders
// on any change under that prefix. Subscribes once at init.
//
// Double-click resolves:
//   alias     → resolveAlias → re-dispatch on the final entry
//   app/game  → launchApp(appId)
//   wallpaper → setWallpaper(appId) — picks via the wallpaper module
//   folder    → openFiler(path) — Filer app, see js/apps/filer
//   doc       → open Notes (TBD step 13)
//   music     → enqueue in Player (TBD step 14)

import { list as vfsList, resolveAlias, subscribe as vfsSubscribe, remove as vfsRemove } from '../vfs/index.js';
import { launchApp } from '../app-registry.js';
import { wireDrag } from './icon-drag.js';
import { restoreWallpaper, setWallpaper } from './wallpaper.js';
import { openIconMenu } from '../icon-menu.js';

let desktopEl = null;

function iconGlyphClass(entry) {
  // Aliases inherit their target's icon; the renderer follows aliases
  // shallowly for display purposes only (not for action — that's the
  // double-click resolver's job).
  if (entry.type === 'alias') {
    // Best-effort: if alias.target starts with /Applications, we can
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
  // right edge; y = pixels from the top.
  icon.style.right = (entry.x ?? 40) + 'px';
  icon.style.top   = (entry.y ?? 40) + 'px';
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
  // Trash alias to /Home/User/Trash gets the trash glyph (full/empty flips
  // when contents change — handled by re-render on subscribe).
  if (entry.type === 'alias' && entry.target === '/Home/User/Trash') {
    const t = await vfsList('/Home/User/Trash').catch(() => []);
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
  let target = entry;
  if (entry.type === 'alias') {
    const t = await resolveAlias(entry.path);
    if (!t) {
      showBrokenAliasToast(entry);
      return;
    }
    target = t;
  }
  if (target.type === 'app' || target.type === 'game') {
    if (target.appId) launchApp(target.appId);
    return;
  }
  if (target.type === 'wallpaper') {
    if (target.appId) await setWallpaper(target.appId);
    return;
  }
  if (target.type === 'saver') {
    // Preview the saver immediately.
    if (target.appId) launchApp(target.appId);
    return;
  }
  if (target.type === 'folder') {
    openFolder(target.path);
    return;
  }
  if (target.type === 'doc') {
    openDoc(target.path);
    return;
  }
  if (target.type === 'page') {
    openPage(target.path);
    return;
  }
  if (target.type === 'music') {
    openMusic(target);
    return;
  }
}

function openFolder(path) {
  // Filer lands in step 11. Until then, dispatch a custom event so
  // late-binding wiring picks it up.
  document.dispatchEvent(new CustomEvent('cb-open-folder', { detail: { path } }));
}
function openDoc(path) {
  document.dispatchEvent(new CustomEvent('cb-open-doc', { detail: { path } }));
}
function openPage(path) {
  document.dispatchEvent(new CustomEvent('cb-open-page', { detail: { path } }));
}
function openMusic(entry) {
  document.dispatchEvent(new CustomEvent('cb-open-music', { detail: entry }));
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

async function rerender() {
  if (!desktopEl) return;
  const entries = await vfsList('/Home/User/Desktop');
  // Clear current children, re-stamp. For ~10 icons this is fine; if it
  // ever grows we can diff.
  while (desktopEl.firstChild) desktopEl.removeChild(desktopEl.firstChild);
  for (const entry of entries) {
    const icon = await renderIcon(entry);
    desktopEl.appendChild(icon);
  }
}

export async function initDesktop() {
  desktopEl = document.querySelector('cb-desktop');
  if (!desktopEl) return;
  await rerender();
  vfsSubscribe('/Home/User/Desktop', rerender);
  // Trash glyph also depends on /Home/User/Trash contents.
  vfsSubscribe('/Home/User/Trash', rerender);
  // Restore the user's previously-set wallpaper.
  await restoreWallpaper();
}
