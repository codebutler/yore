// Build the filer body: address bar + icon grid + status footer.
// Async because vfs.list is async.

import { list as vfsList, stat as vfsStat, isWritablePath, isSharedPath, isUserReadOnly } from '../../vfs/index.js';
import { openIconMenu, openFolderMenu } from '../../icon-menu.js';
import { paintGlyph, glyphForEntry } from '../../icon-glyph.js';
import { wireTileBehaviors, wireGridDeselect, wireMarquee } from '../../icon-tile.js';
import { wireTileDrag } from './tile-drag.js';
import { makeFolderDropTarget } from '../../drop-targets.js';
import { dropOnFolder } from '../../drop-action.js';
import { extractDropFiles, importDropFilesInto } from '../../external-drop.js';

export async function renderFiler(path, navigate) {
  const root = document.createElement('div');
  root.className = 'cb-filer';

  // Toolbar: Back / Forward / Up + editable path. Nav buttons are
  // disabled when their action isn't valid. The path is an <input> that
  // looks flat until focused — Enter navigates, Escape (or blur)
  // reverts. Built on <cb-toolbar> so mobile touch-target sizing applies
  // automatically.
  const toolbar = document.createElement('cb-toolbar');
  toolbar.className = 'cb-filer-toolbar';

  toolbar.appendChild(iconBtn('px-arrow-left',  'Back',    navigate.goBack,    !navigate.canGoBack?.()));
  toolbar.appendChild(iconBtn('px-arrow-right', 'Forward', navigate.goForward, !navigate.canGoForward?.()));
  toolbar.appendChild(iconBtn('px-arrow-up',    'Up',      navigate.goUp,      !navigate.canGoUp?.()));

  const addr = document.createElement('input');
  addr.type = 'text';
  addr.className = 'cb-input-flat cb-filer-path';
  addr.value = path;
  addr.spellcheck = false;
  addr.autocapitalize = 'off';
  addr.autocomplete = 'off';
  addr.addEventListener('focus', () => addr.select());
  addr.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const raw = addr.value.trim();
      if (!raw) { addr.value = path; addr.blur(); return; }
      // Normalize before validating so trailing slashes don't trip stat.
      const target = raw === '/' ? '/' : raw.replace(/\/+$/, '') || '/';
      if (target === path) { addr.blur(); return; }
      if (target !== '/') {
        const s = await vfsStat(target).catch(() => null);
        if (!s || s.type !== 'folder') {
          // Bad path — flash a revert + reselect so the user can retry.
          addr.value = path;
          addr.select();
          return;
        }
      }
      navigate(target);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      addr.value = path;
      addr.blur();
    }
  });
  // Silent revert if the user clicks away without committing — keeps the
  // displayed path in sync with the actual current folder.
  addr.addEventListener('blur', () => { addr.value = path; });
  toolbar.appendChild(addr);

  root.appendChild(toolbar);

  // Body grid
  const grid = document.createElement('div');
  grid.className = 'cb-filer-grid';
  root.appendChild(grid);

  // The grid itself accepts drops — dropping anywhere on bare grid
  // area lands in the current folder. Tile drops stopPropagation so
  // their inner-folder handling wins. dropOnFolder handles same-folder
  // and self-drop guards.
  if (isWritablePath(path) && !isUserReadOnly(path)) {
    grid.dataset.folderDropPath = path;
    makeFolderDropTarget(grid, async (srcPaths) => {
      for (const sp of srcPaths) await dropOnFolder(sp, path);
    }, {
      onExternalDrop: async (dt) => {
        const files = await extractDropFiles(dt);
        if (files.length) await importDropFilesInto(files, path);
      },
    });
  }

  let entries = [];
  try {
    entries = await vfsList(path);
  } catch (e) {
    const err = document.createElement('div');
    err.className = 'cb-filer-error cb-selectable';
    err.textContent = 'Cannot list ' + path + ': ' + e.message;
    grid.appendChild(err);
  }

  // Sort: folders first, then by name.
  entries.sort((a, b) => {
    const af = a.type === 'folder';
    const bf = b.type === 'folder';
    if (af !== bf) return af ? -1 : 1;
    return (a.label || a.name).localeCompare(b.label || b.name);
  });

  for (const entry of entries) {
    grid.appendChild(buildTile(entry, navigate, grid));
  }

  // Click on bare grid area deselects any selected tile (matches the
  // desktop behavior).
  wireGridDeselect(grid, '.cb-filer-tile');

  // Drag-to-select on the grid. Skip when the pointerdown landed on a
  // tile (tile owns it) — the marquee starts only on the empty area.
  // Containment clamps the rectangle to the grid's visible bounds and
  // scrollContainer triggers auto-scroll when the cursor reaches an
  // edge so the user can sweep through a long folder.
  wireMarquee({
    trigger: grid,
    appendTo: grid,
    getTiles: () => [...grid.querySelectorAll('.cb-filer-tile')],
    shouldStart: (e) => !(e.target.closest && e.target.closest('.cb-filer-tile')),
    containment: grid,
    scrollContainer: grid,
  });

  // Right-click on empty grid area → folder menu (New, Refresh).
  // Skip if it landed on a tile (tile's own handler runs).
  grid.addEventListener('contextmenu', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    if (target.closest('.cb-filer-tile')) return;
    e.preventDefault();
    openFolderMenu(e.clientX, e.clientY, path, {
      onRefresh: () => navigate(path, { replace: true }),
    });
  });

  // Status footer
  const status = document.createElement('cb-statusbar');
  status.className = 'cb-filer-status cb-selectable';
  status.textContent = entries.length + ' item' + (entries.length === 1 ? '' : 's');
  root.appendChild(status);

  return root;
}

function buildTile(entry, navigate, grid) {
  const tile = document.createElement('div');
  tile.className = 'cb-filer-tile';
  tile.dataset.path = entry.path;
  // Mark folder tiles as valid drop destinations when writes are
  // allowed there. The shared drag layer (drop-targets.js) picks these
  // up by attribute, so the same attribute works for desktop icon drags
  // and Filer tile drags.
  if (entry.type === 'folder' && isWritablePath(entry.path) && !isUserReadOnly(entry.path)) {
    tile.dataset.folderDropPath = entry.path;
  }

  const glyph = document.createElement('div');
  glyph.className = 'cb-filer-glyph';
  if (entry.type === 'alias' || entry.type === 'shortcut') {
    glyph.classList.add('cb-alias-glyph');
  } else if (entry.type === 'folder' && isSharedPath(entry.path)) {
    glyph.classList.add('cb-shared-glyph');
  }
  if (!paintGlyph(glyph, glyphForEntry(entry))) {
    const mini = document.createElement('div');
    mini.className = 'cb-filer-mini';
    glyph.appendChild(mini);
  }
  tile.appendChild(glyph);

  const name = document.createElement('div');
  name.className = 'cb-filer-name cb-selectable';
  name.dataset.role = 'name';
  name.textContent = entry.label || entry.name;
  tile.appendChild(name);

  const openThisEntry = async () => {
    if (entry.type === 'folder') {
      navigate(entry.path);
      return;
    }
    // Lazy import to avoid the openEntry → render circular dep.
    const { openEntry } = await import('./index.js');
    openEntry(entry);
  };
  // Shared selection + dblclick-open + contextmenu wiring. Container
  // is the grid we'll be appended to.
  wireTileBehaviors(tile, grid, /** @type {any} */ ({
    onOpen:        openThisEntry,
    onContextMenu: (e) => openIconMenu(e.clientX, e.clientY, entry, {
      onOpen: async (en) => {
        if (en.type === 'folder') { navigate(en.path); return; }
        const { openEntry } = await import('./index.js');
        openEntry(en);
      },
    }),
  }));

  // HTML5 drag-and-drop. Every tile is a drag source; folder tiles
  // (when writable) are also drop targets.
  wireTileDrag(tile, entry);

  return tile;
}

function parentOf(path) {
  if (path === '/') return '/';
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

function iconBtn(iconClass, title, onClick, disabled) {
  const b = document.createElement('button');
  b.className = 'cb-toolbar-btn cb-toolbar-btn--icon';
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', title);
  if (disabled) b.disabled = true;
  const icon = document.createElement('span');
  icon.className = 'px-icon ' + iconClass;
  b.appendChild(icon);
  if (!disabled && onClick) b.addEventListener('click', onClick);
  return b;
}

