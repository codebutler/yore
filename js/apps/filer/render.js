// Build the filer body: address bar + body (icon grid OR cb-table list)
// + status footer. Async because vfs.list is async.
//
// View modes: 'icons' (default) and 'list'. Toggle via toolbar buttons;
// choice persists globally in localStorage ('filer.viewMode').

import { list as vfsList, stat as vfsStat, isWritablePath, isSharedPath, isUserReadOnly } from '../../vfs/index.js';
import { createFolderView } from '../../folder-view.js';
import { openIconMenu, openFolderMenu } from '../../icon-menu.js';
import { createGlyph, glyphForEntry } from '../../icon-glyph.js';
import { wireTileBehaviors, wireGridDeselect, wireMarquee } from '../../icon-tile.js';
import { wireTileDrag } from './tile-drag.js';
import { makeDraggable, makeFolderDropTarget } from '../../drop-targets.js';
import { dropOnFolder } from '../../drop-action.js';
import { extractDropFiles, importDropFilesInto } from '../../external-drop.js';

const VIEW_KEY = 'filer.viewMode';
function getViewMode() {
  try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'icons'; }
  catch { return 'icons'; }
}
function setViewMode(mode) {
  try { localStorage.setItem(VIEW_KEY, mode); } catch {}
}

/**
 * @param {string} path
 * @param {any} navigate
 * @param {{ selectedPaths?: Set<string> }} [opts]
 */
export async function renderFiler(path, navigate, opts = {}) {
  const selectedPaths = opts.selectedPaths || new Set();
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

  // View-mode toggle (icons | list). Default = icons. Single button —
  // its icon shows the OTHER mode (i.e., what the click will switch to),
  // matching the "click here to do X" affordance. Tooltip names the
  // destination too.
  const mode = getViewMode();
  const other = mode === 'icons' ? 'list' : 'icons';
  const otherIcon  = other === 'list' ? 'px-bulletlist' : 'px-grid-2x2';
  const otherLabel = other === 'list' ? 'List view' : 'Icon view';
  toolbar.appendChild(viewBtn(otherIcon, 'Switch to ' + otherLabel, false, () => {
    setViewMode(other);
    navigate(path, { replace: true });
  }));

  root.appendChild(toolbar);

  let entries = [];
  let listErr = null;
  try {
    entries = await vfsList(path);
  } catch (e) {
    listErr = e;
  }

  // Sort: folders first, then by name.
  entries.sort((a, b) => {
    const af = a.type === 'folder';
    const bf = b.type === 'folder';
    if (af !== bf) return af ? -1 : 1;
    return (a.label || a.name).localeCompare(b.label || b.name);
  });

  // Body — branched by view mode. Both shapes share the same drop-on-
  // folder + right-click handling at the outer level.
  let body;
  if (mode === 'list') {
    body = buildListBody(path, entries, listErr, navigate, selectedPaths);
    root.appendChild(body);
  } else {
    // Icon mode now comes from the shared folder-view module.
    const view = createFolderView({
      path,
      viewMode: 'icons',
      multi: true,
      selection: selectedPaths,
      onOpen: async (entry) => {
        if (entry.type === 'folder') return navigate(entry.path);
        const { openEntry } = await import('./index.js');
        openEntry(entry);
      },
      onSelectionChange: (paths) => {
        const win = root.closest('cb-window');
        if (win) /** @type {any} */ (win)._filerSelectedPaths = paths;
      },
    });
    body = view.el;
    root.appendChild(body);
  }

  // Status footer
  const status = document.createElement('cb-statusbar');
  status.className = 'cb-filer-status';
  status.textContent = entries.length + ' item' + (entries.length === 1 ? '' : 's');
  root.appendChild(status);

  return root;
}

function buildIconBody(path, entries, listErr, navigate, selectedPaths) {
  const grid = document.createElement('div');
  grid.className = 'cb-filer-grid';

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

  if (listErr) {
    const err = document.createElement('div');
    err.className = 'cb-filer-error cb-selectable';
    err.textContent = 'Cannot list ' + path + ': ' + listErr.message;
    grid.appendChild(err);
  }

  for (const entry of entries) {
    const tile = buildTile(entry, navigate, grid);
    if (selectedPaths && selectedPaths.has(entry.path)) tile.classList.add('is-selected');
    grid.appendChild(tile);
  }

  wireGridDeselect(grid, '.cb-filer-tile');
  wireMarquee({
    trigger: grid,
    appendTo: grid,
    getTiles: () => [...grid.querySelectorAll('.cb-filer-tile')],
    shouldStart: (e) => !(e.target.closest && e.target.closest('.cb-filer-tile')),
    containment: grid,
    scrollContainer: grid,
  });

  grid.addEventListener('contextmenu', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    if (target.closest('.cb-filer-tile')) return;
    e.preventDefault();
    openFolderMenu(e.clientX, e.clientY, path, {
      onRefresh: () => navigate(path, { replace: true }),
    });
  });

  return grid;
}

function buildListBody(path, entries, listErr, navigate, selectedPaths) {
  const wrap = document.createElement('div');
  wrap.className = 'cb-filer-list-wrap';

  if (isWritablePath(path) && !isUserReadOnly(path)) {
    wrap.dataset.folderDropPath = path;
    makeFolderDropTarget(wrap, async (srcPaths) => {
      for (const sp of srcPaths) await dropOnFolder(sp, path);
    }, {
      onExternalDrop: async (dt) => {
        const files = await extractDropFiles(dt);
        if (files.length) await importDropFilesInto(files, path);
      },
    });
  }

  if (listErr) {
    const err = document.createElement('div');
    err.className = 'cb-filer-error cb-selectable';
    err.textContent = 'Cannot list ' + path + ': ' + listErr.message;
    wrap.appendChild(err);
    return wrap;
  }

  const table = /** @type {any} */ (document.createElement('cb-table'));
  table.setAttribute('persist', 'filer.list');
  table.columns = [
    { id: 'name', header: 'Name', sortable: true, width: 280,
      accessor: (r) => (r.label || r.name || '').toLowerCase(),
      cell: (r) => {
        const wrap = document.createElement('span');
        wrap.className = 'cb-filer-list-name';
        wrap.appendChild(createGlyph(glyphForEntry(r), {
          className: 'cb-filer-list-glyph',
          isAlias: r.type === 'alias' || r.type === 'shortcut',
          isShared: r.type === 'folder' && isSharedPath(r.path),
        }));
        const label = document.createElement('span');
        label.textContent = r.label || r.name || '';
        wrap.appendChild(label);
        return wrap;
      },
    },
    { id: 'type', header: 'Kind', sortable: true, width: 110,
      accessor: (r) => kindLabel(r) },
    { id: 'size', header: 'Size', sortable: true, width: 90, align: 'right',
      accessor: (r) => r.type === 'folder' ? -1 : (r.size || 0),
      cell: (r) => r.type === 'folder' ? '—' : formatBytes(r.size || 0) },
    { id: 'modified', header: 'Modified', sortable: true, width: 150,
      accessor: (r) => r.modifiedAt || 0,
      cell: (r) => r.modifiedAt ? new Date(r.modifiedAt).toLocaleString() : '—' },
  ];
  table.data = entries;

  // Single-click selects, double-click activates — OS-list semantics
  // rather than hyperlink-style "click to open". Multi-select via
  // Meta/Ctrl (toggle) and Shift (range from anchor). Selection
  // survives refresh + view-mode toggle via win._filerSelectedPaths
  // (snapshot/restore in refresh()). We stash the current selection
  // on the table element so the snapshot can read it back later.
  const entryPaths = new Set(entries.map((e) => e.path));
  /** @type {Set<string>} */
  const sel = new Set();
  if (selectedPaths) for (const p of selectedPaths) if (entryPaths.has(p)) sel.add(p);
  let anchor = null;
  for (const p of sel) { anchor = p; break; }
  table._filerSelectedPaths = sel;
  table.rowClass = (r) => (sel.has(r.path) ? 'is-selected' : null);
  table.addEventListener('row-click', (e) => {
    const row = e.detail.row;
    const ev = e.detail.originalEvent;
    // Visible order reflects current sort — read from tanstack.
    const orderedRows = (table._table?.getRowModel?.()?.rows || []).map((r) => r.original);
    if (ev && ev.shiftKey && anchor) {
      const aIdx = orderedRows.findIndex((r) => r.path === anchor);
      const bIdx = orderedRows.findIndex((r) => r.path === row.path);
      if (aIdx >= 0 && bIdx >= 0) {
        const [lo, hi] = aIdx < bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
        sel.clear();
        for (let i = lo; i <= hi; i++) sel.add(orderedRows[i].path);
      } else {
        sel.clear(); sel.add(row.path); anchor = row.path;
      }
    } else if (ev && (ev.metaKey || ev.ctrlKey)) {
      if (sel.has(row.path)) sel.delete(row.path);
      else sel.add(row.path);
      anchor = row.path;
    } else {
      sel.clear();
      sel.add(row.path);
      anchor = row.path;
    }
    table.refresh();
  });
  const activate = async (entry) => {
    if (entry.type === 'folder') {
      navigate(entry.path);
      return;
    }
    const { openEntry } = await import('./index.js');
    openEntry(entry);
  };
  table.addEventListener('row-dblclick', (e) => activate(e.detail.row));
  table.addEventListener('contextmenu', (e) => {
    const trEl = /** @type {HTMLElement} */ (e.target).closest('tbody tr');
    if (!trEl) {
      e.preventDefault();
      openFolderMenu(e.clientX, e.clientY, path, {
        onRefresh: () => navigate(path, { replace: true }),
      });
      return;
    }
    // Find the entry for this row by index.
    const idx = Array.prototype.indexOf.call(trEl.parentElement.children, trEl);
    const rows = table._table?.getRowModel?.()?.rows || [];
    const entry = rows[idx]?.original;
    if (!entry) return;
    e.preventDefault();
    openIconMenu(e.clientX, e.clientY, entry, { onOpen: activate });
  });
  // Per-row drag wiring: source for every row (drag out to host OS or
  // into a folder), drop target for folder rows. Mirrors the icon-mode
  // tile wiring in tile-drag.js — same makeDraggable / makeFolderDrop-
  // Target helpers, just hung off a <tr> rather than a tile div. Fires
  // on every re-render (selection change, sort) so multi-drag picks up
  // the current selection set without stale state.
  table.onRowEl = (tr, entry) => {
    makeDraggable(tr, entry.path, {
      getDragPaths: () => {
        if (!sel.has(entry.path)) return [entry.path];
        const paths = [...sel];
        return paths.length > 1 ? paths : [entry.path];
      },
      onDragStart: ({ paths }) => {
        if (paths.length <= 1) return;
        const pathSet = new Set(paths);
        for (const otherTr of table.querySelectorAll('tbody tr')) {
          const idx = Array.prototype.indexOf.call(otherTr.parentElement.children, otherTr);
          const rows = table._table?.getRowModel?.()?.rows || [];
          const e = rows[idx]?.original;
          if (e && pathSet.has(e.path)) otherTr.classList.add('dragging');
        }
      },
      onDragEnd: () => {
        for (const t of table.querySelectorAll('tbody tr.dragging')) {
          t.classList.remove('dragging');
        }
      },
    });
    if (entry.type === 'folder' && isWritablePath(entry.path) && !isUserReadOnly(entry.path)) {
      makeFolderDropTarget(tr, async (srcPaths) => {
        for (const sp of srcPaths) await dropOnFolder(sp, entry.path);
      }, {
        accept: (sps) => sps.every((sp) => sp !== entry.path),
        onExternalDrop: async (dt) => {
          const files = await extractDropFiles(dt);
          if (files.length) await importDropFilesInto(files, entry.path);
        },
      });
    }
  };

  wrap.appendChild(table);
  return wrap;
}

function kindLabel(entry) {
  if (entry.type === 'folder')   return 'Folder';
  if (entry.type === 'alias')    return 'Alias';
  if (entry.type === 'shortcut') return 'Shortcut';
  return entry.type || 'File';
}

function formatBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function viewBtn(iconClass, title, active, onClick) {
  const b = document.createElement('button');
  b.className = 'cb-toolbar-btn cb-toolbar-btn--icon';
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', title);
  if (active) b.dataset.active = '1';
  const icon = document.createElement('span');
  icon.className = 'px-icon ' + iconClass;
  b.appendChild(icon);
  if (onClick) b.addEventListener('click', onClick);
  return b;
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

  tile.appendChild(createGlyph(glyphForEntry(entry), {
    className: 'cb-filer-glyph',
    isAlias: entry.type === 'alias' || entry.type === 'shortcut',
    isShared: entry.type === 'folder' && isSharedPath(entry.path),
    fallbackClass: 'cb-glyph-fallback',
  }));

  const name = document.createElement('div');
  name.className = 'cb-filer-name';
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

