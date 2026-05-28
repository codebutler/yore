# Folder View Extraction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extract Filer's directory-listing body (tiles, list table, selection, marquee, drag/drop, context menu, inline rename) into a shared `js/folder-view.js` so the file picker can host the same UI. Then teach the picker to use it, including Back/Forward/Up navigation and opt-in multi-pick.

**Architecture:** Body-only shared module. `createFolderView({...}) → { el, refresh, navigate, setViewMode, getSelection, setSelection, destroy }`. The module owns the listing + interaction; consumers own toolbar/sidebar/status/OK chrome. No `localStorage` inside the module — caller persists view mode. Filer wraps it in its window toolbar (Back/Forward/Up + address bar); picker wraps it in its sidebar + crumb topbar + Back/Forward/Up.

**Tech Stack:** Vanilla ES modules. No build, no test framework. Verification is `bunx tsc -p jsconfig.json` for type-cleanness + manual reload in the running Playwright-driven dev server at `http://localhost:8080`. CLAUDE.md and the spec are authoritative; reread before starting.

**Spec:** `docs/superpowers/specs/2026-05-24-folder-view-extraction-design.md`

**Project notes the engineer needs:**
- `bunx`, not `npx`. Sandbox-bypass needed for tsc: run `bunx tsc -p jsconfig.json` via Bash with `dangerouslyDisableSandbox: true`.
- Dev server is already running. Don't start one. Reload via Playwright `browser_navigate` + interaction checks.
- App CSS files use `@scope (cb-window[app="<id>"])` for app-local rules. The new `cb-folder-view.css` is NOT app-scoped — it's a system primitive used by both Filer (an app) and the picker (a modal). It's loaded once via `css/main.css`.
- The "no cross-app imports" rule: `js/folder-view.js` is top-level. Filer and picker both import from it. Neither imports the other.
- The current state of the picker (sidebar, crumbs, view toggle) is in `js/file-picker.js` after commit `b0e8122`. Read it before Task 5.

---

## Task 1: Scaffold the shared module

**Files:**
- Create: `js/folder-view.js`
- Create: `css/cb-folder-view.css`
- Modify: `css/main.css` (add the new @import)

The factory exists with the full surface but its body is a placeholder — it renders the listing using inline code copied from Filer in later tasks. Filer continues to work unchanged during this task.

- [ ] **Step 1: Create `css/cb-folder-view.css` with the file header comment.**

```css
/* Shared folder-view component — directory listing body used by Filer
   and the file picker. Owns the icon grid + list table; consumers
   wrap it with their own chrome (toolbar / sidebar / status). Not
   @scope'd to an app — it's a system primitive.

   Selector prefix: .cb-folder-view-*

   Styles populated in Task 4 (move from js/apps/filer/style.css). */
```

- [ ] **Step 2: Add `@import "cb-folder-view.css";` to `css/main.css` immediately after `cb-file-picker.css`.**

The exact line to find is `@import "cb-file-picker.css";` (line 15). Add the new line directly below it.

- [ ] **Step 3: Create `js/folder-view.js` with the factory shell.**

```js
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

  // Bodies are built in Task 2 (icon) + Task 3 (list).
  async function render() {
    while (root.firstChild) root.removeChild(root.firstChild);
    // Placeholder until Tasks 2/3 land.
    const placeholder = document.createElement('div');
    placeholder.textContent = '(folder view placeholder)';
    root.appendChild(placeholder);
  }

  function notifySelection() {
    onSelectionChange(new Set(selectionSet));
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
    // Marquee + autoscroll cleanup happens in Tasks 2/3.
    while (root.firstChild) root.removeChild(root.firstChild);
  }

  render();
  return { el: root, refresh, navigate, setViewMode, getSelection, setSelection, destroy };
}
```

- [ ] **Step 4: Type-check.**

Run via Bash (use `dangerouslyDisableSandbox: true`):
```
bunx tsc -p jsconfig.json 2>&1 | grep -E "folder-view|cb-folder-view"
```
Expected output: empty (no errors in the new files).

- [ ] **Step 5: Commit.**

```
git add js/folder-view.js css/cb-folder-view.css css/main.css
git commit -m "feat(folder-view): scaffold shared module"
```

---

## Task 2: Move icon-grid body into folder-view.js

**Files:**
- Modify: `js/folder-view.js`
- Modify: `js/apps/filer/render.js`

Move Filer's `buildIconBody` + `buildTile` + the `wireTileDrag` body into `folder-view.js` so the shared module renders the icon mode. Filer's `renderFiler` continues to render the list mode itself for now (Task 3 moves that). After this task, Filer in icon mode is fully driven by `createFolderView`.

- [ ] **Step 1: Add the icon-grid build into `js/folder-view.js`.**

Inside `createFolderView`, replace the placeholder `render()` body. Add the following imports at the top of `js/folder-view.js`:

```js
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
```

Add a sort helper at module scope (above `createFolderView`):

```js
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
```

Replace the `render()` placeholder with the dispatch + icon-body builder:

```js
async function render() {
  while (root.firstChild) root.removeChild(root.firstChild);
  let entries = [];
  let listErr = null;
  try { entries = await vfsList(currentPath); }
  catch (e) { listErr = e; }
  entries = sortEntries(entries);
  if (mode === 'list') {
    root.appendChild(buildListBody(entries, listErr));
  } else {
    root.appendChild(buildIconBody(entries, listErr));
  }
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

  // After a marquee finishes, sync selectionSet from the DOM and notify.
  grid.addEventListener('marquee-commit', () => syncSelectionFromGrid(grid));
  // Fallback: a stock click also reconciles (wireGridDeselect cleared
  // selection in the empty-area case).
  grid.addEventListener('click', () => syncSelectionFromGrid(grid));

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
    if (tile.dataset.path) next.add(tile.dataset.path);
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

  // Drag wiring (formerly in js/apps/filer/tile-drag.js). Selectable
  // source even for read-only entries — drop targets handle rejection.
  makeDraggable(tile, entry.path, {
    getDragPaths: () => {
      if (!tile.classList.contains('is-selected')) return [entry.path];
      const paths = [...grid.querySelectorAll('.cb-folder-view-tile.is-selected')]
        .map((t) => t.dataset.path).filter(Boolean);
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
```

Note: the `marquee-commit` event listener is defensive — `wireMarquee` doesn't emit one today. We rely on the `click` listener for sync. Leave the listener in place; if `wireMarquee` ever emits it, the sync still works.

- [ ] **Step 2: Rewire Filer's icon-mode body to use `createFolderView`.**

In `js/apps/filer/render.js`, change the body-build block. Find:

```js
let body;
if (mode === 'list') {
  body = buildListBody(path, entries, listErr, navigate, selectedPaths);
} else {
  body = buildIconBody(path, entries, listErr, navigate, selectedPaths);
}
root.appendChild(body);
```

Replace the icon branch only — list mode still uses Filer's local `buildListBody` until Task 3. Add an import at the top:

```js
import { createFolderView } from '../../folder-view.js';
```

Replace the body-build block with:

```js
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
```

Filer's icon mode will now visually use the new `.cb-folder-view-grid` / `.cb-folder-view-tile` classes — until Task 4 moves the CSS, those tiles will be unstyled. That's expected for this task; verify in Step 3 by toggling Filer to list mode (still styled) to confirm the rewiring works.

- [ ] **Step 3: Type-check + visual smoke test.**

```
bunx tsc -p jsconfig.json 2>&1 | grep -E "folder-view|filer/render"
```
Expected: empty.

In the running browser, reload `http://localhost:8080`. Open Filer (Start menu → Filer or click /PC on the desktop). Confirm:
- Icon mode renders entries (unstyled, but each entry has a glyph + name).
- Click a tile → it gets `.is-selected`.
- Right-click a tile → context menu opens.
- Dblclick a folder → navigates into it.
- Switch to list mode via the toolbar button → list mode renders as before (Filer's local code).

Don't worry about CSS yet — selector renames land in Task 4.

- [ ] **Step 4: Commit.**

```
git add js/folder-view.js js/apps/filer/render.js
git commit -m "feat(folder-view): move icon-grid body into shared module"
```

---

## Task 3: Move list-table body into folder-view.js

**Files:**
- Modify: `js/folder-view.js`
- Modify: `js/apps/filer/render.js`

Move Filer's `buildListBody` + the cb-table column defs + `kindLabel` + `formatBytes` into `folder-view.js`. Replace the placeholder `buildListBody` from Task 2. After this task, Filer is fully driven by `createFolderView` in both modes.

- [ ] **Step 1: Add helpers + the list body to `js/folder-view.js`.**

Add at module scope (next to `sortEntries`):

```js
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
```

Replace the placeholder `buildListBody(entries, listErr)` with the real implementation. The body of the function (about 130 lines) is a direct port of Filer's current `buildListBody` (`js/apps/filer/render.js:189-353`) with these substitutions:

- `path` → `currentPath` (closed-over)
- `navigate` → use `onOpen` for activation, `refresh` for refresh
- `selectedPaths` → `selectionSet` (closed-over)
- The persist key `'filer.list'` becomes `null` for now — read-back happens via the caller passing `persist` via a future option. Use `'folder-view.list'` as a shared key for now.
- `wireTileDrag` is no longer imported; row drag wiring stays inline (same shape as Filer's current row drag block).
- `openEntry` import (Filer-internal) is replaced by `onOpen`.

Concrete replacement:

```js
function buildListBody(entries, listErr) {
  const wrap = document.createElement('div');
  wrap.className = 'cb-folder-view-list-wrap';

  const folderWritable = isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;
  if (folderWritable) {
    wrap.dataset.folderDropPath = currentPath;
    makeFolderDropTarget(wrap, async (srcPaths) => {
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
    wrap.appendChild(err);
    return wrap;
  }

  const table = /** @type {any} */ (document.createElement('cb-table'));
  table.setAttribute('persist', 'folder-view.list');
  table.columns = [
    { id: 'name', header: 'Name', sortable: true, width: 280,
      accessor: (r) => (r.label || r.name || '').toLowerCase(),
      cell: (r) => {
        const wrap = document.createElement('span');
        wrap.className = 'cb-folder-view-list-name';
        wrap.appendChild(createGlyph(glyphForEntry(r), {
          className: 'cb-folder-view-list-glyph',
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

  // Row selection. Honors `multi` for range/Cmd; single-pick clears on
  // every plain click.
  const entryPaths = new Set(entries.map((e) => e.path));
  /** @type {Set<string>} */
  const sel = new Set();
  for (const p of selectionSet) if (entryPaths.has(p)) sel.add(p);
  let anch = null;
  for (const p of sel) { anch = p; break; }

  function commitSelection() {
    selectionSet = new Set(sel);
    anchor = anch;
    notifySelection();
    table.refresh();
  }

  table.rowClass = (r) => (sel.has(r.path) ? 'is-selected' : null);
  table.addEventListener('row-click', (e) => {
    const row = e.detail.row;
    const ev = e.detail.originalEvent;
    if (selectableTypes && row.type !== 'folder' && !selectableTypes.includes(row.type)) {
      return; // row isn't selectable in this picker mode
    }
    const orderedRows = (table._table?.getRowModel?.()?.rows || []).map((r) => r.original);
    if (multi && ev && ev.shiftKey && anch) {
      const aIdx = orderedRows.findIndex((r) => r.path === anch);
      const bIdx = orderedRows.findIndex((r) => r.path === row.path);
      if (aIdx >= 0 && bIdx >= 0) {
        const [lo, hi] = aIdx < bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
        sel.clear();
        for (let i = lo; i <= hi; i++) sel.add(orderedRows[i].path);
      } else {
        sel.clear(); sel.add(row.path); anch = row.path;
      }
    } else if (multi && ev && (ev.metaKey || ev.ctrlKey)) {
      if (sel.has(row.path)) sel.delete(row.path);
      else sel.add(row.path);
      anch = row.path;
    } else {
      sel.clear();
      sel.add(row.path);
      anch = row.path;
    }
    commitSelection();
  });

  table.addEventListener('row-dblclick', (e) => onOpen(e.detail.row));

  table.addEventListener('contextmenu', (e) => {
    const trEl = /** @type {HTMLElement} */ (e.target).closest('tbody tr');
    if (!trEl) {
      e.preventDefault();
      openFolderMenu(e.clientX, e.clientY, currentPath, {
        onRefresh: () => refresh(),
      });
      return;
    }
    const idx = Array.prototype.indexOf.call(trEl.parentElement.children, trEl);
    const rows = table._table?.getRowModel?.()?.rows || [];
    const entry = rows[idx]?.original;
    if (!entry) return;
    e.preventDefault();
    openIconMenu(e.clientX, e.clientY, entry, { onOpen: (en) => onOpen(en) });
  });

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
    if (entry.type === 'folder' && isWritablePath(entry.path) && !isUserReadOnly(entry.path) && !readOnly) {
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
```

- [ ] **Step 2: Remove the now-dead list-body code from Filer.**

In `js/apps/filer/render.js`:

1. Delete the local `buildListBody` function (currently `js/apps/filer/render.js:189-353`).
2. Delete `kindLabel` and `formatBytes` (now in folder-view.js).
3. Update the body-build block to route both modes through `createFolderView`:

```js
const view = createFolderView({
  path,
  viewMode: mode,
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
root.appendChild(view.el);
```

Remove the now-unused imports at the top of `render.js`:
- `createGlyph`, `glyphForEntry` (now used only by folder-view)
- `wireTileBehaviors`, `wireGridDeselect`, `wireMarquee` (same)
- `wireTileDrag` (replaced — Task 5 deletes the file)
- `makeDraggable`, `makeFolderDropTarget` (now used only by folder-view)
- `dropOnFolder` (same)
- `extractDropFiles`, `importDropFilesInto` (same)
- `openIconMenu`, `openFolderMenu` (same)
- `isWritablePath`, `isSharedPath`, `isUserReadOnly` (same)

Keep only what `renderFiler` still references directly: `vfsList`, `vfsStat`, and the local `iconBtn`/`viewBtn` helpers.

- [ ] **Step 3: Type-check + visual check.**

```
bunx tsc -p jsconfig.json 2>&1 | grep -E "folder-view|filer/render"
```
Expected: empty.

Reload Filer. Confirm both icon and list modes render (still unstyled in icon mode — Task 4). In list mode confirm columns Name/Kind/Size/Modified are present with the same widths.

- [ ] **Step 4: Commit.**

```
git add js/folder-view.js js/apps/filer/render.js
git commit -m "feat(folder-view): move list-table body into shared module"
```

---

## Task 4: Move CSS into cb-folder-view.css

**Files:**
- Modify: `css/cb-folder-view.css`
- Modify: `js/apps/filer/style.css`

Move the listing styles out of Filer's `style.css` into `cb-folder-view.css`, renaming every `cb-filer-grid` / `cb-filer-tile` / `cb-filer-list-*` / `cb-filer-name` / `cb-filer-glyph` / `cb-filer-error` selector to its `cb-folder-view-*` equivalent. After this task Filer's icon mode is styled again.

- [ ] **Step 1: Write `css/cb-folder-view.css`.**

Replace the file (currently just the header comment) with:

```css
/* Shared folder-view component — directory listing body used by Filer
   and the file picker. Owns the icon grid + list table; consumers
   wrap it with their own chrome. */

.cb-folder-view {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* ── List-view body ──────────────────────────────────────────────── */
.cb-folder-view-list-wrap {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}
.cb-folder-view-list-wrap > cb-table {
  flex: 1 1 auto;
  min-height: 0;
}
.cb-folder-view-list-wrap > cb-table tbody tr:hover { cursor: var(--cursor-default); }
.cb-folder-view-list-wrap > cb-table tbody tr.dragging { opacity: 0.5; }
.cb-folder-view-list-wrap > cb-table tbody tr.drop-target {
  outline: 1px solid rgb(var(--c-accent) / 0.85);
  outline-offset: -1px;
}
.cb-folder-view-list-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.cb-folder-view-list-glyph {
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.cb-folder-view-list-glyph .px-icon,
.cb-folder-view-list-glyph img {
  width: 18px;
  height: 18px;
}

/* ── Icon-view body ──────────────────────────────────────────────── */
.cb-folder-view-grid {
  flex: 1 1 auto;
  /* Positioning context for the absolute-positioned drag-select marquee
     (see .cb-marquee in cb-desktop-icon.css). */
  position: relative;
  display: grid;
  grid-template-columns: repeat(auto-fill, 80px);
  gap: 8px;
  padding: 10px;
  align-content: start;
  justify-content: start;
  overflow-y: auto;
  background-image:
    linear-gradient(to right, rgb(var(--c-accent) / 0.02) 1px, transparent 1px),
    linear-gradient(to bottom, rgb(var(--c-accent) / 0.02) 1px, transparent 1px);
  background-size: 10px 10px;
}

.cb-folder-view-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 6px 4px;
  width: 80px;
  font-family: 'VT323', monospace;
  font-size: 13px;
  color: rgb(var(--c-fg) / 0.85);
}
.cb-folder-view-tile.is-selected {
  background: rgb(var(--c-accent) / 0.18);
  outline: 1px dashed rgb(var(--c-accent) / 0.55);
}
.cb-folder-view-tile.drop-target {
  background: rgb(var(--c-accent) / 0.28);
  outline: 1px solid rgb(var(--c-accent) / 0.85);
}
.cb-folder-view-tile.dragging {
  opacity: 0.5;
}
.cb-folder-view-tile[data-selectable="false"] {
  opacity: 0.45;
}
/* Unfocused window: muted gray selection, matching the desktop's
   inactive treatment. Only fires when the view is hosted inside a
   cb-window (Filer). Picker dialogs aren't .active-tracked, so this
   rule is a no-op there. */
cb-window:not(.active) .cb-folder-view-tile.is-selected {
  background: rgb(var(--c-fg) / 0.08);
  outline-color: rgb(var(--c-fg) / 0.35);
}

.cb-folder-view-name {
  text-align: center;
  word-break: break-word;
  max-width: 76px;
  line-height: 1.1;
}

.cb-folder-view-error {
  padding: 12px;
  color: #f44;
  font-family: 'VT323', monospace;
}
```

- [ ] **Step 2: Trim `js/apps/filer/style.css`.**

Replace the file's body (currently 145 lines) with only the chrome that stays Filer-specific:

```css
/* Filer window — toolbar + status footer. The listing body now comes
   from the shared folder-view component (css/cb-folder-view.css). */

.cb-filer {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.cb-filer-toolbar,
.cb-filer-status {
  flex: 0 0 auto;
}

/* Nav toolbar: Back / Forward / Up + editable path input on the same row. */
.cb-filer-toolbar {
  gap: 2px;
  padding: 3px 6px;
}
.cb-filer-path {
  flex: 1 1 auto;
  margin-left: 6px;
}
```

- [ ] **Step 3: Visual check.**

Reload `http://localhost:8080`. Open Filer.

Confirm icon mode is now styled identically to before the refactor — 80px tiles, 10px padding, scanline-style grid background, dashed-outline selection. Try:
- Marquee-drag — selection rectangle paints, multiple tiles select.
- Shift-click a tile → range selection works.
- Cmd-click → toggle works.
- Drag a tile → opacity dims; drop over another folder → drop-target outline appears.
- Right-click empty area → folder context menu opens.
- Right-click a tile → entry context menu opens.

Confirm list mode also looks identical to before — column headers Name/Kind/Size/Modified, sortable, sticky, resizable.

- [ ] **Step 4: Commit.**

```
git add css/cb-folder-view.css js/apps/filer/style.css
git commit -m "feat(folder-view): move CSS into shared stylesheet"
```

---

## Task 5: Delete tile-drag.js and finish Filer cleanup

**Files:**
- Delete: `js/apps/filer/tile-drag.js`
- Modify: `js/apps/filer/render.js` (any leftover dead imports)
- Modify: `js/apps/filer/index.js` (if it references tile-drag.js)

After Task 2 absorbed the tile-drag logic into folder-view.js, this file has no remaining importers.

- [ ] **Step 1: Confirm nothing imports `tile-drag.js`.**

```
grep -rn "tile-drag" js
```
Expected output: empty.

If anything still references it, fix the reference before deletion.

- [ ] **Step 2: Delete the file.**

```
git rm js/apps/filer/tile-drag.js
```

- [ ] **Step 3: Confirm `js/apps/filer/render.js` is the smaller, cleaner form.**

Open `js/apps/filer/render.js`. It should be ~140 lines, holding only: `renderFiler`, the toolbar wiring, `iconBtn`, `viewBtn`, and `parentOf`. No `buildIconBody`, `buildListBody`, `buildTile`, `kindLabel`, or `formatBytes`. Imports should be the trimmed set from Task 3 plus `createFolderView`.

- [ ] **Step 4: Type-check + reload.**

```
bunx tsc -p jsconfig.json 2>&1 | grep -E "filer|folder-view"
```
Expected: empty.

Reload Filer. Confirm everything still works.

- [ ] **Step 5: Commit.**

```
git add js/apps/filer
git commit -m "refactor(filer): drop tile-drag.js (absorbed into folder-view)"
```

---

## Task 6: Rewire picker to use folder-view (single-pick only)

**Files:**
- Modify: `js/file-picker.js`
- Modify: `css/cb-file-picker.css`

Replace the picker's bespoke `renderList` painting with a `createFolderView`. Picker stays single-pick. Back/Forward/Up and `multi` come in Tasks 7+8.

- [ ] **Step 1: Read current picker state.**

Read `js/file-picker.js` end-to-end. Note the existing surface: `pickPath` factory, sidebar, crumbs, view-toggle, status row, OK/Cancel. The bespoke `renderList` function is what gets replaced.

- [ ] **Step 2: Replace renderList with a folder-view mount.**

In `js/file-picker.js`:

Replace the import line `import { createGlyph, glyphForEntry } from './icon-glyph.js';` with `import { createFolderView } from './folder-view.js';`. The picker no longer paints glyphs directly.

Remove the `import { list as vfsList } from './vfs/index.js';` line if it exists — folder-view handles the list.

Remove the `renderList` function and the `list.dataset.view = viewMode;` setup. The picker's listing host element is now whatever folder-view returns.

Replace the local listing element with a folder-view handle:

```js
let selectedPaths = /** @type {Set<string>} */ (new Set());
let lastSelectedEntry = /** @type {any} */ (null);

const view = createFolderView({
  path: currentPath,
  viewMode,
  multi: false,
  selectableTypes: accept,
  onOpen: (entry) => {
    if (entry.type === 'folder') {
      view.navigate(entry.path);
      currentPath = entry.path;
      renderCrumbs();
      renderSidebar();
      return;
    }
    if (!isEntrySelectable(entry)) return;
    selectedPaths = new Set([entry.path]);
    lastSelectedEntry = entry;
    updateStatus();
    updatePrimary();
    // Dblclick on a file = confirm the dialog.
    const primary = document.querySelector('.cb-dialog .cb-dialog-btn.primary');
    if (primary && !primary.hasAttribute('disabled')) {
      /** @type {HTMLButtonElement} */ (primary).click();
    }
  },
  onSelectionChange: (paths) => {
    selectedPaths = paths;
    // Track the most-recently-added path so single-pick callers get a
    // sensible "the focused row" answer at Enter time.
    if (paths.size > 0) {
      // pick the last entry in iteration order
      let last = null;
      for (const p of paths) last = p;
      lastSelectedEntry = { path: last };
    } else {
      lastSelectedEntry = null;
    }
    updateStatus();
    updatePrimary();
  },
});

function isEntrySelectable(entry) {
  if (mode === 'directory') return entry.type === 'folder';
  if (mode === 'file')      return entry.type !== 'folder';
  if (accept && entry.type !== 'folder') return accept.includes(entry.type);
  return true;
}
```

Update the topbar mount so the folder-view sits below it. The picker DOM is currently:

```
wrap.cb-file-picker
  body.cb-file-picker-body
    sidebar.cb-file-picker-sidebar
    pane.cb-file-picker-pane
      topbar (crumbs + view toggle)
      list.cb-file-picker-list  ← REPLACE this with view.el
  status.cb-file-picker-status
```

Replace `list` (the local listing div) with `view.el`. The view-toggle button now calls `view.setViewMode(v)` instead of swapping `data-view` on a local div.

Update `navigateTo`:

```js
function navigateTo(nextPath) {
  currentPath = nextPath || '/';
  selectedPaths = new Set();
  lastSelectedEntry = null;
  renderSidebar();
  renderCrumbs();
  updateStatus();
  updatePrimary();
  view.navigate(currentPath);
}
```

Update `updateStatus`:

```js
function updateStatus() {
  if (selectedPaths.size > 0 && lastSelectedEntry) {
    status.textContent = lastSelectedEntry.path;
  } else {
    status.textContent = hintForMode(mode);
  }
}
```

Update the Enter-guard at the bottom of `pickPath`:

```js
if (!ok || selectedPaths.size === 0) return null;
const last = lastSelectedEntry?.path;
return last || null;
```

- [ ] **Step 3: Update `css/cb-file-picker.css`.**

Find the block currently styling `.cb-file-picker-list` and its `[data-view]` variants. Replace with a small block that sizes the embedded folder-view to fill the pane:

```css
/* The folder-view fills the pane between the topbar and the status
   footer. Inner sizing (grid layout, list-wrap flex) comes from
   cb-folder-view.css. */
.cb-file-picker-pane > .cb-folder-view {
  flex: 1 1 auto;
  min-height: 0;
}
```

Delete the now-dead `.cb-file-picker-list`, `.cb-file-picker-row`, `.cb-file-picker-row-glyph`, `.cb-file-picker-row-name`, `.cb-file-picker-empty` blocks (folder-view owns these).

- [ ] **Step 4: Type-check + visual check.**

```
bunx tsc -p jsconfig.json 2>&1 | grep -E "file-picker|folder-view"
```
Expected: empty.

In the browser, drive the picker via Playwright:

```js
const { pickPath } = await import('/js/file-picker.js');
pickPath({ mode: 'any', startPath: '/Home' });
```

Confirm:
- Sidebar still works (clicking PC / Home / Desktop / Documents / Network navigates).
- Crumb bar still works.
- View toggle still works (list ↔ icons).
- Composite icons render correctly in both modes (Desktop folder shows folder + grid emblem).
- Click a file → status row shows path, Choose button enables.
- Dblclick a folder → navigates in.
- Dblclick a file → dialog resolves with that path.
- Marquee in icon mode selects (visually — single-pick still returns one).
- Right-click an entry → context menu opens.
- Drag an entry out → drag image appears.
- Drop into a folder → file moves (if writable).

- [ ] **Step 5: Commit.**

```
git add js/file-picker.js css/cb-file-picker.css
git commit -m "feat(picker): route listing through shared folder-view"
```

---

## Task 7: Add Back/Forward/Up + history to the picker

**Files:**
- Modify: `js/file-picker.js`
- Modify: `css/cb-file-picker.css`

The picker grows three buttons (Back / Forward / Up) to the left of the crumb bar. The picker tracks its own history stack. The folder-view is unaware.

- [ ] **Step 1: Add history state + helpers near the top of `pickPath`.**

```js
/** @type {string[]} */
const history = [currentPath];
let cursor = 0;

function canGoBack()    { return cursor > 0; }
function canGoForward() { return cursor < history.length - 1; }
function canGoUp()      { return currentPath !== '/'; }

function pushHistory(next) {
  // Truncate forward stack, then push.
  history.length = cursor + 1;
  history.push(next);
  cursor = history.length - 1;
}

function goBack() {
  if (!canGoBack()) return;
  cursor -= 1;
  currentPath = history[cursor];
  applyHistoryNavigation();
}
function goForward() {
  if (!canGoForward()) return;
  cursor += 1;
  currentPath = history[cursor];
  applyHistoryNavigation();
}
function goUp() {
  if (!canGoUp()) return;
  const i = currentPath.lastIndexOf('/');
  const next = i <= 0 ? '/' : currentPath.slice(0, i);
  navigateTo(next); // navigateTo handles history push + view.navigate
}

function applyHistoryNavigation() {
  // Same as navigateTo but does NOT push history (we're moving the
  // cursor within an existing stack).
  selectedPaths = new Set();
  lastSelectedEntry = null;
  renderSidebar();
  renderCrumbs();
  renderNavButtons();
  updateStatus();
  updatePrimary();
  view.navigate(currentPath);
}
```

- [ ] **Step 2: Change `navigateTo` to push history.**

```js
function navigateTo(nextPath) {
  const next = nextPath || '/';
  if (next === currentPath) return;
  currentPath = next;
  pushHistory(next);
  selectedPaths = new Set();
  lastSelectedEntry = null;
  renderSidebar();
  renderCrumbs();
  renderNavButtons();
  updateStatus();
  updatePrimary();
  view.navigate(currentPath);
}
```

The `onOpen` callback for folder entries in Task 6 currently calls `view.navigate(entry.path)` directly — change it to call `navigateTo(entry.path)` instead, so history captures every descent:

```js
onOpen: (entry) => {
  if (entry.type === 'folder') {
    navigateTo(entry.path);
    return;
  }
  // ... rest unchanged
},
```

- [ ] **Step 3: Add the three buttons to the topbar.**

In the topbar build (currently `topbar.appendChild(crumbs); topbar.appendChild(views);`), prepend a nav group:

```js
const navBtns = document.createElement('div');
navBtns.className = 'cb-file-picker-nav';
topbar.insertBefore(navBtns, crumbs);

function renderNavButtons() {
  while (navBtns.firstChild) navBtns.removeChild(navBtns.firstChild);
  navBtns.appendChild(makeNavBtn('px-arrow-left',  'Back',    goBack,    !canGoBack()));
  navBtns.appendChild(makeNavBtn('px-arrow-right', 'Forward', goForward, !canGoForward()));
  navBtns.appendChild(makeNavBtn('px-arrow-up',    'Up',      goUp,      !canGoUp()));
}

function makeNavBtn(iconClass, label, onClick, disabled) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'cb-file-picker-nav-btn';
  b.title = label;
  b.setAttribute('aria-label', label);
  if (disabled) b.setAttribute('disabled', '');
  const i = document.createElement('span');
  i.className = 'px-icon ' + iconClass;
  b.appendChild(i);
  if (!disabled) b.addEventListener('click', onClick);
  return b;
}
```

Call `renderNavButtons()` once at the bottom of the picker setup (next to `renderSidebar(); renderCrumbs(); ...`).

- [ ] **Step 4: Add CSS for the nav group.**

In `css/cb-file-picker.css`, add next to the `.cb-file-picker-views` block:

```css
/* Back / Forward / Up — left of the crumbs in the picker topbar.
   Same visual treatment as the view-mode toggle. */
.cb-file-picker-nav {
  display: flex;
  border: 1px solid rgb(var(--c-accent) / 0.35);
  background: rgb(var(--c-accent) / 0.06);
}
.cb-file-picker-nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  padding: 0;
  font: inherit;
  background: transparent;
  border: 0;
  color: inherit;
  cursor: var(--cursor-pointer);
}
.cb-file-picker-nav-btn + .cb-file-picker-nav-btn {
  border-left: 1px solid rgb(var(--c-accent) / 0.35);
}
.cb-file-picker-nav-btn:hover:not([disabled]) { background: rgb(var(--c-accent) / 0.12); }
.cb-file-picker-nav-btn[disabled] {
  opacity: 0.4;
  cursor: var(--cursor-default);
}
.cb-file-picker-nav-btn .px-icon { font-size: 16px; }
```

- [ ] **Step 5: Visual check.**

Reload, open the picker. Confirm:
- Three nav buttons appear to the left of the crumbs.
- Back/Forward are disabled initially; Up is disabled when at `/`.
- Dblclick into a folder → Back enables.
- Click Back → returns to prior path; Forward enables.
- Click Forward → re-enters.
- Navigate somewhere new after Back → Forward disables (forward stack truncated).
- Click Up → goes to parent.

- [ ] **Step 6: Commit.**

```
git add js/file-picker.js css/cb-file-picker.css
git commit -m "feat(picker): add Back/Forward/Up navigation with history"
```

---

## Task 8: Add `multi: true` option to pickPath

**Files:**
- Modify: `js/file-picker.js`

Allow callers to opt into multi-select. When set, `pickPath` returns `string[] | null` and the folder-view is configured with `multi: true`. Existing single-pick callers are unchanged.

- [ ] **Step 1: Thread the option.**

Update the `pickPath` signature at the top of the function:

```js
export async function pickPath({
  title,
  mode = 'any',
  startPath = '/',
  okLabel = 'Choose',
  accept,
  multi = false,
} = {}) {
```

Update the `createFolderView` call to pass `multi`:

```js
const view = createFolderView({
  path: currentPath,
  viewMode,
  multi: !!multi,
  selectableTypes: accept,
  // ... rest unchanged
});
```

- [ ] **Step 2: Update onOpen + onSelectionChange to handle multi.**

```js
onOpen: (entry) => {
  if (entry.type === 'folder') {
    navigateTo(entry.path);
    return;
  }
  if (!isEntrySelectable(entry)) return;
  // In multi mode, dblclick adds to the selection rather than auto-
  // confirming (the user finishes via OK once they've picked all
  // they want). In single mode, dblclick still confirms.
  if (multi) {
    const next = new Set(selectedPaths);
    next.add(entry.path);
    view.setSelection(next);
    return;
  }
  selectedPaths = new Set([entry.path]);
  lastSelectedEntry = entry;
  updateStatus();
  updatePrimary();
  const primary = document.querySelector('.cb-dialog .cb-dialog-btn.primary');
  if (primary && !primary.hasAttribute('disabled')) {
    /** @type {HTMLButtonElement} */ (primary).click();
  }
},
```

Update `updateStatus` to show counts in multi:

```js
function updateStatus() {
  if (selectedPaths.size === 0) {
    status.textContent = hintForMode(mode);
    return;
  }
  if (selectedPaths.size === 1 && lastSelectedEntry) {
    status.textContent = lastSelectedEntry.path;
    return;
  }
  status.textContent = selectedPaths.size + ' items selected';
}
```

- [ ] **Step 3: Update the return statement.**

Replace the existing final block:

```js
if (!ok || selectedPaths.size === 0) return null;
if (multi) return [...selectedPaths];
const last = lastSelectedEntry?.path;
return last || null;
```

- [ ] **Step 4: Update the JSDoc parameter block at the top of pickPath.**

```js
/** @param {{ title?: string, mode?: string, startPath?: string, okLabel?: string, accept?: string[], multi?: boolean }} [opts] */
```

- [ ] **Step 5: Visual check.**

Reload, open the picker once with `multi: true`:

```js
const { pickPath } = await import('/js/file-picker.js');
pickPath({ mode: 'file', startPath: '/Home', multi: true }).then((r) => console.log('result:', r));
```

Confirm:
- Click a file → selects.
- Shift-click another file → range selects.
- Cmd-click another → toggles.
- Status row reads "N items selected".
- Click Choose → returns array; check `console.log` output.

Then open once WITHOUT `multi`:

```js
pickPath({ mode: 'file', startPath: '/Home' }).then((r) => console.log('result:', r));
```

Confirm: single selection only, dblclick on a file confirms, returns a string.

- [ ] **Step 6: Commit.**

```
git add js/file-picker.js
git commit -m "feat(picker): add multi:true option for multi-select"
```

---

## Task 9: Final verification

**Files:** none modified

End-to-end parity check across Filer and the picker before declaring the refactor complete.

- [ ] **Step 1: Reload Filer and walk the full parity matrix.**

Open Filer to `/Home`. In sequence:
- Switch between icon and list mode via the toolbar button — selection should survive across the switch.
- Click a tile, Shift-click another → range select.
- Cmd-click a third → toggles.
- Marquee-drag → selects intersecting tiles.
- Drag a tile out → drag image floats; opacity dims.
- Drop into a sibling folder → file moves.
- Drag an external file from the host OS in → imported.
- Right-click empty area → folder menu opens with Refresh, New Folder, etc.
- Right-click a tile → entry menu opens.
- Slow-double-click a name → inline rename activates.
- In list mode, click column headers → sort flips. Resize a column → width persists across reload.

If any of these fails, fix in Filer or folder-view before continuing.

- [ ] **Step 2: Reload and walk the picker parity matrix.**

Trigger the picker from any caller (e.g. Wire's "Add Folder to Share" via Settings > Sharing, or just call `pickPath` from devtools). In sequence:
- Sidebar navigation works (PC/Home/Desktop/Documents/Network).
- Crumb navigation works.
- Back/Forward/Up work (Step 5 of Task 7).
- View-toggle swaps icons ↔ list.
- All the Filer parity behaviors from Step 1 (selection, marquee, drag, drop, context menu, inline rename, list-mode sort).
- Dblclick a file → resolves dialog (single mode).
- Multi mode (set via devtools): Shift/Cmd selection populates the result array.
- Composite folder icons render correctly in both modes.

- [ ] **Step 3: Type-check one more time.**

```
bunx tsc -p jsconfig.json 2>&1
```

Save the output and compare to `git log --diff-filter=A --name-only origin/main..HEAD` results — there should be no new errors introduced by any of the moved code. Pre-existing project-wide errors (web-llm, butler, sheet/overlay) are unchanged.

- [ ] **Step 4: If all parity checks pass, declare done.**

No commit needed for this task (verification only). If anything's broken, file a follow-up commit with the fix per the same migration sequence — the structural extraction is sound, late fixes live in `js/folder-view.js`.

---

## Self-Review Notes

1. **Spec coverage:** Every section of the design doc is covered by a task — module factory (Task 1), icon body (Task 2), list body (Task 3), CSS (Task 4), tile-drag cleanup (Task 5), picker rewire (Task 6), Back/Forward/Up (Task 7), `multi: true` (Task 8), verification (Task 9). The risks called out in the spec (drift between Filer and folder-view, growing module size) are addressed by step-3 visual checks per task and by Task 9's parity walk.

2. **Placeholder scan:** No TBD/TODO/handwave steps. Each step has a concrete command, code block, or named action.

3. **Type consistency:** `selectionSet` (closed-over Set) is the single source of truth in folder-view; `selectedPaths` (closed-over Set) is the picker's mirror; the cb-table local `sel` is per-render scratch sync'd to `selectionSet` via `commitSelection()`. `onSelectionChange` always emits a freshly cloned Set. `view.navigate(path)` is the only way to change `currentPath` from outside (both Filer and picker use it).

4. **No tests required.** The codebase has no test framework; verification is type-check + manual reload. Each task's step 4-5 enumerates the specific behaviors to manually verify after the change lands. CLAUDE.md's "verify visually before reporting done" rule applies.
