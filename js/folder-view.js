// Shared folder-view component. Both Filer and the file picker mount
// this to render a directory's contents — icon grid OR list table.
// The module owns selection, marquee, drag/drop, context menus, and
// inline rename. It does NOT own chrome (toolbar / sidebar / status /
// OK button) or persistence (localStorage). Consumers wrap it and
// drive it via the returned handle.
//
//   const view = createFolderView({
//     path:            '/Home',
//     viewMode:        'icons',          // 'icons' | 'list'
//     multi:           false,            // true → range/Cmd select
//     selection:       new Set(),        // initial selection (paths)
//     selectableTypes: null,             // null = all, or ['image']
//     readOnly:        false,            // disable rename + drop-into
//     onOpen:          (entry) => {...}, // dblclick / Enter
//     onSelectionChange: (paths) => {},  // Set<path>
//   });
//   container.appendChild(view.el);
//
// Handle: { el, refresh, navigate, setViewMode, getSelection,
//           setSelection, destroy }.

import {
  list as vfsList,
  isWritablePath,
  isSharedPath,
  isUserReadOnly,
} from './vfs/index.js';
import { createGlyph, glyphForEntry } from './icon-glyph.js';
import { wireTileBehaviors, wireGridDeselect, wireMarquee } from './icon-tile.js';
import { makeDraggable, makeFolderDropTarget } from './drop-targets.js';
import { dropOnFolder } from './drop-action.js';
import { extractDropFiles, importDropFilesInto } from './external-drop.js';
import { openIconMenu, openFolderMenu } from './icon-menu.js';

function sortEntries(entries) {
  return entries.slice().sort((a, b) => {
    const af = a.type === 'folder';
    const bf = b.type === 'folder';
    if (af !== bf) return af ? -1 : 1;
    return (a.label || a.name).localeCompare(b.label || b.name);
  });
}

function cssEscape(s) {
  return (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(s) : String(s).replace(/"/g, '\\"');
}

/**
 * @param {{
 *   path: string,
 *   viewMode?: 'icons' | 'list',
 *   multi?: boolean,
 *   selection?: Set<string> | Iterable<string>,
 *   selectableTypes?: string[] | null,
 *   readOnly?: boolean,
 *   onOpen?: (entry: any) => void,
 *   onSelectionChange?: (paths: Set<string>) => void,
 * }} opts
 */
export function createFolderView(opts) {
  let currentPath = opts.path;
  let mode = opts.viewMode === 'list' ? 'list' : 'icons';
  /** @type {Set<string>} */
  let selectionSet = new Set(opts.selection || []);
  /** @type {string | null} */
  let anchor = null;
  const multi = !!opts.multi;
  const selectableTypes = opts.selectableTypes || null;
  const readOnly = !!opts.readOnly;
  const onOpen = opts.onOpen || (() => {});
  const onSelectionChange = opts.onSelectionChange || (() => {});

  const root = document.createElement('div');
  root.className = 'cb-folder-view';
  root.dataset.viewMode = mode;

  // Fire-and-forget — handle errors locally so callers stay sync.
  function render() {
    doRender().catch((err) => {
      console.error('[folder-view] render:', err);
      while (root.firstChild) root.removeChild(root.firstChild);
      const errEl = document.createElement('div');
      errEl.className = 'cb-folder-view-error cb-selectable';
      errEl.textContent = 'Render failed: ' + (err?.message || err);
      root.appendChild(errEl);
    });
  }

  async function doRender() {
    while (root.firstChild) root.removeChild(root.firstChild);
    let entries = [];
    let listErr = null;
    try { entries = await vfsList(currentPath); }
    catch (e) { listErr = /** @type {Error} */ (e); }
    entries = sortEntries(entries);
    if (mode === 'list') {
      root.appendChild(buildListBody(entries, listErr));
    } else {
      root.appendChild(buildIconBody(entries, listErr));
    }
  }

  function notifySelection() {
    onSelectionChange(new Set(selectionSet));
  }

  function buildIconBody(entries, listErr) {
    const grid = document.createElement('div');
    grid.className = 'cb-folder-view-grid';

    const folderWritable = isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;
    if (folderWritable) {
      grid.dataset.folderDropPath = currentPath;
      makeFolderDropTarget(grid, async (srcPaths) => {
        for (const sp of srcPaths) await dropOnFolder(sp, currentPath);
      }, {
        onExternalDrop: async (dt) => {
          const files = await extractDropFiles(dt);
          if (files.length) await importDropFilesInto(files, currentPath);
        },
      });
    }

    if (listErr) {
      const err = document.createElement('div');
      err.className = 'cb-folder-view-error cb-selectable';
      err.textContent = 'Cannot list ' + currentPath + ': ' + listErr.message;
      grid.appendChild(err);
    }

    for (const entry of entries) {
      const tile = buildTile(entry, grid);
      if (selectionSet.has(entry.path)) tile.classList.add('is-selected');
      grid.appendChild(tile);
    }

    wireGridDeselect(grid, '.cb-folder-view-tile');
    wireMarquee({
      trigger: grid,
      appendTo: grid,
      getTiles: () => [...grid.querySelectorAll('.cb-folder-view-tile')],
      shouldStart: (e) => !(e.target.closest && e.target.closest('.cb-folder-view-tile')),
      containment: grid,
      scrollContainer: grid,
    });

    // After a marquee or stock click, sync selectionSet from the DOM.
    grid.addEventListener('click', () => syncSelectionFromGrid(grid));
    // Marquee finishes with pointerup (its synthetic click is swallowed).
    // Sync selection on pointerup so marquee result lands in selectionSet.
    grid.addEventListener('pointerup', () => syncSelectionFromGrid(grid));

    grid.addEventListener('contextmenu', (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      if (target.closest('.cb-folder-view-tile')) return;
      e.preventDefault();
      openFolderMenu(e.clientX, e.clientY, currentPath, {
        onRefresh: () => refresh(),
      });
    });

    return grid;
  }

  function syncSelectionFromGrid(grid) {
    const next = new Set();
    for (const tile of grid.querySelectorAll('.cb-folder-view-tile.is-selected')) {
      if (/** @type {HTMLElement} */ (tile).dataset.path) next.add(/** @type {HTMLElement} */ (tile).dataset.path);
    }
    const same = next.size === selectionSet.size && [...next].every((p) => selectionSet.has(p));
    selectionSet = next;
    if (!same) notifySelection();
  }

  function buildTile(entry, grid) {
    const tile = document.createElement('div');
    tile.className = 'cb-folder-view-tile';
    tile.dataset.path = entry.path;
    if (entry.type === 'folder' && isWritablePath(entry.path) && !isUserReadOnly(entry.path) && !readOnly) {
      tile.dataset.folderDropPath = entry.path;
    }
    if (selectableTypes && entry.type !== 'folder' && !selectableTypes.includes(entry.type)) {
      tile.dataset.selectable = 'false';
    }

    tile.appendChild(createGlyph(glyphForEntry(entry), {
      className: 'cb-folder-view-glyph',
      isAlias: entry.type === 'alias' || entry.type === 'shortcut',
      isShared: entry.type === 'folder' && isSharedPath(entry.path),
      fallbackClass: 'cb-glyph-fallback',
    }));

    const name = document.createElement('div');
    name.className = 'cb-folder-view-name';
    name.dataset.role = 'name';
    name.textContent = entry.label || entry.name;
    tile.appendChild(name);

    wireTileBehaviors(tile, grid, /** @type {any} */ ({
      onOpen: () => onOpen(entry),
      onContextMenu: (e) => openIconMenu(e.clientX, e.clientY, entry, {
        onOpen: (en) => onOpen(en),
      }),
    }));

    // wireTileBehaviors stopPropagation prevents the grid-level click
    // listener from firing on tile clicks. Sync selection here so
    // selectionSet + onSelectionChange stay in step with the DOM.
    tile.addEventListener('click', () => syncSelectionFromGrid(grid));

    // Drag wiring (formerly in js/apps/filer/tile-drag.js). Selectable
    // source even for read-only entries — drop targets handle rejection.
    makeDraggable(tile, entry.path, {
      getDragPaths: () => {
        if (!tile.classList.contains('is-selected')) return [entry.path];
        const paths = [...grid.querySelectorAll('.cb-folder-view-tile.is-selected')]
          .map((t) => /** @type {HTMLElement} */ (t).dataset.path).filter(Boolean);
        return paths.length > 1 ? paths : [entry.path];
      },
      onDragStart: ({ paths }) => {
        if (paths.length <= 1) return;
        for (const p of paths) {
          const t = grid.querySelector(`.cb-folder-view-tile[data-path="${cssEscape(p)}"]`);
          if (t) t.classList.add('dragging');
        }
      },
      onDragEnd: () => {
        for (const t of grid.querySelectorAll('.cb-folder-view-tile.dragging')) {
          t.classList.remove('dragging');
        }
      },
    });
    const targetPath = tile.dataset.folderDropPath;
    if (targetPath) {
      makeFolderDropTarget(tile, async (srcPaths) => {
        for (const sp of srcPaths) await dropOnFolder(sp, targetPath);
      }, {
        accept: (sps) => sps.every((sp) => sp !== entry.path),
        onExternalDrop: async (dt) => {
          const files = await extractDropFiles(dt);
          if (files.length) await importDropFilesInto(files, targetPath);
        },
      });
    }
    return tile;
  }

  function buildListBody(entries, listErr) {
    // Placeholder until Task 3 — fall back to the icon body so Filer keeps
    // working even if a caller flips to 'list' mode before Task 3 ships.
    return buildIconBody(entries, listErr);
  }

  function setViewMode(next) {
    if (next !== 'icons' && next !== 'list') return;
    if (next === mode) return;
    mode = next;
    root.dataset.viewMode = mode;
    render();
  }

  function navigate(path) {
    currentPath = path;
    selectionSet.clear();
    anchor = null;
    notifySelection();
    render();
  }

  function refresh() { render(); }

  function getSelection() {
    return new Set(selectionSet);
  }

  function setSelection(set) {
    selectionSet = new Set(set);
    anchor = null;
    notifySelection();
    render();
  }

  function destroy() {
    while (root.firstChild) root.removeChild(root.firstChild);
  }

  render();
  return { el: root, refresh, navigate, setViewMode, getSelection, setSelection, destroy };
}
