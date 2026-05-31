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

import { list as vfsList, isWritablePath, isSharedPath, isUserReadOnly } from "./vfs/index.js";
import { createGlyph, glyphForEntry } from "./icon-glyph.js";
import { wireTileBehaviors, wireGridDeselect, wireMarquee, arrowKeyTileNav } from "./icon-tile.js";
import { makeDraggable, makeFolderDropTarget } from "./drop-targets.js";
import { dropOnFolder } from "./drop-action.js";
import { extractDropFiles, importDropFilesInto } from "./external-drop.js";
import { openIconMenu, openFolderMenu } from "./icon-menu.js";
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

// Folder-view chrome — icon grid + list-table body shared by Filer and the
// file picker. Both consumers render inside shadow roots, so the rules ship
// two ways: injected globally for any light-DOM caller, and as a constructable
// sheet (folderViewSheet) consumers adopt into their own shadow roots. Selectors
// unchanged from the former css/cb-folder-view.css.
const FOLDER_VIEW_CSS = `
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
  color: rgb(var(--c-error, 200 60 60) / 1);
  font-family: 'VT323', monospace;
}
`;

injectGlobalCss(FOLDER_VIEW_CSS);

let _shadowSheet = null;
/**
 * Constructable stylesheet for shadow-root adoption. Filer + the file picker
 * pass this into mountWindow's `styles` so the listing paints inside their
 * isolated shadow roots.
 * @returns {CSSStyleSheet | null}
 */
export function folderViewSheet() {
  if (_shadowSheet) return _shadowSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(FOLDER_VIEW_CSS);
  } catch {
    sheet.replace(FOLDER_VIEW_CSS).catch(() => {});
  }
  _shadowSheet = sheet;
  return _shadowSheet;
}

function sortEntries(entries) {
  return entries.slice().sort((a, b) => {
    const af = a.type === "folder";
    const bf = b.type === "folder";
    if (af !== bf) return af ? -1 : 1;
    return (a.label || a.name).localeCompare(b.label || b.name);
  });
}

function kindLabel(entry) {
  if (entry.type === "folder") return "Folder";
  if (entry.type === "alias") return "Alias";
  if (entry.type === "shortcut") return "Shortcut";
  return entry.type || "File";
}

function formatBytes(n) {
  if (!n) return "0 B";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

function cssEscape(s) {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : String(s).replace(/"/g, '\\"');
}

/**
 * @param {{
 *   path: string,
 *   viewMode?: 'icons' | 'list',
 *   multi?: boolean,
 *   selection?: Set<string> | Iterable<string>,
 *   selectableTypes?: string[] | null,
 *   acceptFolders?: boolean,
 *   readOnly?: boolean,
 *   onOpen?: (entry: any) => void,
 *   onSelectionChange?: (paths: Set<string>) => void,
 *   onListChange?: (entries: any[]) => void,
 * }} opts
 */
export function createFolderView(opts) {
  let currentPath = opts.path;
  let mode = opts.viewMode === "list" ? "list" : "icons";
  /** @type {Set<string>} */
  let selectionSet = new Set(opts.selection || []);
  /** @type {string | null} */
  let _anchor = null;
  const multi = !!opts.multi;
  const selectableTypes = opts.selectableTypes || null;
  // When false, folder tiles are non-selectable (e.g. picker 'file' mode).
  // Defaults to true for backward compatibility.
  const acceptFolders = opts.acceptFolders !== false;
  const readOnly = !!opts.readOnly;
  const onOpen = opts.onOpen || (() => {});
  const onSelectionChange = opts.onSelectionChange || (() => {});
  // Called after each listing fetch+sort with the entries — lets a
  // consumer drive its own status bar without re-fetching the directory.
  const onListChange = opts.onListChange || (() => {});

  const root = document.createElement("div");
  root.className = "cb-folder-view";
  root.dataset.viewMode = mode;

  // wireMarquee installs a pointerdown listener on the grid and returns
  // an unwire fn. Each render builds a fresh grid; we hold the latest
  // unwire so doRender (next render) and destroy() can tear it down.
  /** @type {(() => void) | null} */
  let unwireMarquee = null;

  // Fire-and-forget — handle errors locally so callers stay sync.
  function render() {
    doRender().catch((err) => {
      console.error("[folder-view] render:", err);
      while (root.firstChild) root.removeChild(root.firstChild);
      const errEl = document.createElement("div");
      errEl.className = "cb-folder-view-error cb-selectable";
      errEl.textContent = "Render failed: " + (err?.message || err);
      root.appendChild(errEl);
    });
  }

  async function doRender() {
    if (unwireMarquee) {
      unwireMarquee();
      unwireMarquee = null;
    }
    while (root.firstChild) root.removeChild(root.firstChild);
    let entries = [];
    let listErr = null;
    try {
      entries = await vfsList(currentPath);
    } catch (e) {
      listErr = /** @type {Error} */ (e);
    }
    entries = sortEntries(entries);
    onListChange(entries);
    if (mode === "list") {
      root.appendChild(buildListBody(entries, listErr));
    } else {
      root.appendChild(buildIconBody(entries, listErr));
    }
  }

  function notifySelection() {
    onSelectionChange(new Set(selectionSet));
  }

  function buildIconBody(entries, listErr) {
    const grid = document.createElement("div");
    grid.className = "cb-folder-view-grid";

    const folderWritable = isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;
    if (folderWritable) {
      grid.dataset.folderDropPath = currentPath;
      makeFolderDropTarget(
        grid,
        async (srcPaths) => {
          for (const sp of srcPaths) await dropOnFolder(sp, currentPath);
        },
        {
          onExternalDrop: async (dt) => {
            const files = await extractDropFiles(dt);
            if (files.length) await importDropFilesInto(files, currentPath);
          },
        },
      );
    }

    if (listErr) {
      const err = document.createElement("div");
      err.className = "cb-folder-view-error cb-selectable";
      err.textContent = "Cannot list " + currentPath + ": " + listErr.message;
      grid.appendChild(err);
    }

    for (const entry of entries) {
      const tile = buildTile(entry, grid);
      if (selectionSet.has(entry.path)) tile.classList.add("is-selected");
      grid.appendChild(tile);
    }

    wireGridDeselect(grid, ".cb-folder-view-tile");
    unwireMarquee = wireMarquee({
      trigger: grid,
      appendTo: grid,
      getTiles: () => [...grid.querySelectorAll(".cb-folder-view-tile")],
      shouldStart: (e) => !(e.target.closest && e.target.closest(".cb-folder-view-tile")),
      containment: grid,
      scrollContainer: grid,
    });

    // After a marquee or stock click, sync selectionSet from the DOM.
    grid.addEventListener("click", () => syncSelectionFromGrid(grid));
    // Marquee finishes with pointerup (its synthetic click is swallowed).
    // Sync selection on pointerup so marquee result lands in selectionSet.
    grid.addEventListener("pointerup", () => syncSelectionFromGrid(grid));

    grid.addEventListener("contextmenu", (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      if (target.closest(".cb-folder-view-tile")) return;
      e.preventDefault();
      // Consume so the event doesn't reach document-level handlers
      // (e.g. the desktop's Toys/New menu) when hosted outside a window.
      e.stopPropagation();
      openFolderMenu(e.clientX, e.clientY, currentPath, {
        onRefresh: () => refresh(),
      });
    });

    return grid;
  }

  function syncSelectionFromGrid(grid) {
    const next = new Set();
    for (const tile of grid.querySelectorAll(".cb-folder-view-tile.is-selected")) {
      const t = /** @type {HTMLElement} */ (tile);
      // Skip tiles that can't be a result: filtered-out files
      // (data-selectable=false) and navigate-only folders.
      if (t.dataset.selectable === "false" || t.dataset.navigateOnly === "true") continue;
      if (t.dataset.path) next.add(t.dataset.path);
    }
    const same = next.size === selectionSet.size && [...next].every((p) => selectionSet.has(p));
    selectionSet = next;
    if (!same) notifySelection();
  }

  function buildTile(entry, grid) {
    const tile = document.createElement("div");
    tile.className = "cb-folder-view-tile";
    tile.dataset.path = entry.path;
    if (
      entry.type === "folder" &&
      isWritablePath(entry.path) &&
      !isUserReadOnly(entry.path) &&
      !readOnly
    ) {
      tile.dataset.folderDropPath = entry.path;
    }
    if (entry.type === "folder") {
      // Folders are always navigable (double-click descends), so they
      // must never render as disabled. When the consumer won't accept a
      // folder as the result (acceptFolders === false), mark it
      // navigate-only — excluded from the selection set but NOT dimmed.
      if (!acceptFolders) tile.dataset.navigateOnly = "true";
    } else if (selectableTypes && !selectableTypes.includes(entry.type)) {
      tile.dataset.selectable = "false";
    }

    tile.appendChild(
      createGlyph(glyphForEntry(entry), {
        isAlias: entry.type === "alias" || entry.type === "shortcut",
        isShared: entry.type === "folder" && isSharedPath(entry.path),
        fallbackClass: "cb-glyph-fallback",
      }),
    );

    const name = document.createElement("div");
    name.className = "cb-folder-view-name";
    name.dataset.role = "name";
    name.textContent = entry.label || entry.name;
    tile.appendChild(name);

    wireTileBehaviors(
      tile,
      grid,
      /** @type {any} */ ({
        onOpen: () => onOpen(entry),
        onContextMenu: (e) =>
          openIconMenu(e.clientX, e.clientY, entry, {
            onOpen: (en) => onOpen(en),
            // Scope inline-rename's tile lookup to this view's root (a shadow
            // root when the host app is isolated, e.g. Filer).
            root: /** @type {any} */ (e.target).getRootNode(),
          }),
      }),
    );

    // wireTileBehaviors stopPropagation prevents the grid-level click
    // listener from firing on tile clicks. Sync selection here so
    // selectionSet + onSelectionChange stay in step with the DOM.
    tile.addEventListener("click", () => syncSelectionFromGrid(grid));

    // Drag wiring (formerly in js/apps/filer/tile-drag.js). Selectable
    // source even for read-only entries — drop targets handle rejection.
    makeDraggable(tile, entry.path, {
      getDragPaths: () => {
        if (!tile.classList.contains("is-selected")) return [entry.path];
        const paths = [...grid.querySelectorAll(".cb-folder-view-tile.is-selected")]
          .map((t) => /** @type {HTMLElement} */ (t).dataset.path)
          .filter(Boolean);
        return paths.length > 1 ? paths : [entry.path];
      },
      onDragStart: ({ paths }) => {
        if (paths.length <= 1) return;
        for (const p of paths) {
          const t = grid.querySelector(`.cb-folder-view-tile[data-path="${cssEscape(p)}"]`);
          if (t) t.classList.add("dragging");
        }
      },
      onDragEnd: () => {
        for (const t of grid.querySelectorAll(".cb-folder-view-tile.dragging")) {
          t.classList.remove("dragging");
        }
      },
    });
    const targetPath = tile.dataset.folderDropPath;
    if (targetPath) {
      makeFolderDropTarget(
        tile,
        async (srcPaths) => {
          for (const sp of srcPaths) await dropOnFolder(sp, targetPath);
        },
        {
          accept: (sps) => sps.every((sp) => sp !== entry.path),
          onExternalDrop: async (dt) => {
            const files = await extractDropFiles(dt);
            if (files.length) await importDropFilesInto(files, targetPath);
          },
        },
      );
    }
    return tile;
  }

  function buildListBody(entries, listErr) {
    const wrap = document.createElement("div");
    wrap.className = "cb-folder-view-list-wrap";

    const folderWritable = isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;
    if (folderWritable) {
      wrap.dataset.folderDropPath = currentPath;
      makeFolderDropTarget(
        wrap,
        async (srcPaths) => {
          for (const sp of srcPaths) await dropOnFolder(sp, currentPath);
        },
        {
          onExternalDrop: async (dt) => {
            const files = await extractDropFiles(dt);
            if (files.length) await importDropFilesInto(files, currentPath);
          },
        },
      );
    }

    if (listErr) {
      const err = document.createElement("div");
      err.className = "cb-folder-view-error cb-selectable";
      err.textContent = "Cannot list " + currentPath + ": " + listErr.message;
      wrap.appendChild(err);
      return wrap;
    }

    const table = /** @type {any} */ (document.createElement("cb-table"));
    table.setAttribute("persist", "folder-view.list");
    table.columns = [
      {
        id: "name",
        header: "Name",
        sortable: true,
        width: 280,
        accessor: (r) => (r.label || r.name || "").toLowerCase(),
        cell: (r) => {
          const wrap = document.createElement("span");
          wrap.className = "cb-folder-view-list-name";
          // 18px glyph for the list-view name cell — tighter than the
          // default 28×28 so it lines up with the row's text height.
          // The shared .cb-glyph rules size from these vars (was the
          // former .cb-folder-view-list-glyph class).
          const listGlyph = createGlyph(glyphForEntry(r), {
            isAlias: r.type === "alias" || r.type === "shortcut",
            isShared: r.type === "folder" && isSharedPath(r.path),
          });
          listGlyph.style.setProperty("--cb-glyph-size", "18px");
          listGlyph.style.setProperty("--cb-glyph-icon", "18px");
          wrap.appendChild(listGlyph);
          const label = document.createElement("span");
          label.textContent = r.label || r.name || "";
          wrap.appendChild(label);
          return wrap;
        },
      },
      { id: "type", header: "Kind", sortable: true, width: 110, accessor: (r) => kindLabel(r) },
      {
        id: "size",
        header: "Size",
        sortable: true,
        width: 90,
        align: "right",
        accessor: (r) => (r.type === "folder" ? -1 : r.size || 0),
        cell: (r) => (r.type === "folder" ? "—" : formatBytes(r.size || 0)),
      },
      {
        id: "modified",
        header: "Modified",
        sortable: true,
        width: 150,
        accessor: (r) => r.modifiedAt || 0,
        cell: (r) => (r.modifiedAt ? new Date(r.modifiedAt).toLocaleString() : "—"),
      },
    ];
    table.data = entries;

    // Row selection. Honors `multi` for range/Cmd; single-pick clears on
    // every plain click.
    const entryPaths = new Set(entries.map((e) => e.path));
    /** @type {Set<string>} */
    const sel = new Set();
    for (const p of selectionSet) if (entryPaths.has(p)) sel.add(p);
    let anch = null;
    for (const p of sel) {
      anch = p;
      break;
    }

    function commitSelection() {
      selectionSet = new Set(sel);
      _anchor = anch;
      notifySelection();
      table.refresh();
    }

    table.rowClass = (r) => (sel.has(r.path) ? "is-selected" : null);
    table.addEventListener("row-click", (e) => {
      const row = e.detail.row;
      const ev = e.detail.originalEvent;
      if (
        row.type === "folder"
          ? !acceptFolders
          : selectableTypes && !selectableTypes.includes(row.type)
      ) {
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
          sel.clear();
          sel.add(row.path);
          anch = row.path;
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

    table.addEventListener("row-dblclick", (e) => onOpen(e.detail.row));

    table.addEventListener("contextmenu", (e) => {
      const trEl = /** @type {HTMLElement} */ (e.target).closest("tbody tr");
      // Consume so the event doesn't reach document-level handlers
      // (e.g. the desktop's Toys/New menu) when hosted outside a window.
      e.stopPropagation();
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
      openIconMenu(e.clientX, e.clientY, entry, {
        onOpen: (en) => onOpen(en),
        root: /** @type {any} */ (e.target).getRootNode(),
      });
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
          for (const otherTr of table.querySelectorAll("tbody tr")) {
            const idx = Array.prototype.indexOf.call(otherTr.parentElement.children, otherTr);
            const rows = table._table?.getRowModel?.()?.rows || [];
            const e = rows[idx]?.original;
            if (e && pathSet.has(e.path)) otherTr.classList.add("dragging");
          }
        },
        onDragEnd: () => {
          for (const t of table.querySelectorAll("tbody tr.dragging")) {
            t.classList.remove("dragging");
          }
        },
      });
      if (
        entry.type === "folder" &&
        isWritablePath(entry.path) &&
        !isUserReadOnly(entry.path) &&
        !readOnly
      ) {
        makeFolderDropTarget(
          tr,
          async (srcPaths) => {
            for (const sp of srcPaths) await dropOnFolder(sp, entry.path);
          },
          {
            accept: (sps) => sps.every((sp) => sp !== entry.path),
            onExternalDrop: async (dt) => {
              const files = await extractDropFiles(dt);
              if (files.length) await importDropFilesInto(files, entry.path);
            },
          },
        );
      }
    };

    wrap.appendChild(table);
    return wrap;
  }

  // Arrow-key tile navigation (icon mode only — list mode has no tiles,
  // so the handler no-ops there). Built once; queries tiles live so it
  // picks up each re-render. After a move it syncs selectionSet from the
  // DOM so the selection model + onSelectionChange stay in step — without
  // this, arrow-navigation would move the visible highlight but leave the
  // selection model (and selection-survives-refresh) stale.
  const arrowNav = arrowKeyTileNav({
    getTiles: () => [...root.querySelectorAll(".cb-folder-view-tile")],
  });
  function handleArrowKey(e) {
    const consumed = arrowNav(e);
    if (consumed) {
      const grid = /** @type {HTMLElement | null} */ (root.querySelector(".cb-folder-view-grid"));
      if (grid) syncSelectionFromGrid(grid);
    }
    return consumed;
  }

  function setViewMode(next) {
    if (next !== "icons" && next !== "list") return;
    if (next === mode) return;
    mode = next;
    root.dataset.viewMode = mode;
    render();
  }

  function navigate(path) {
    currentPath = path;
    selectionSet.clear();
    _anchor = null;
    notifySelection();
    render();
  }

  function refresh() {
    render();
  }

  function getSelection() {
    return new Set(selectionSet);
  }

  function setSelection(set) {
    selectionSet = new Set(set);
    _anchor = null;
    notifySelection();
    render();
  }

  function destroy() {
    if (unwireMarquee) {
      unwireMarquee();
      unwireMarquee = null;
    }
    while (root.firstChild) root.removeChild(root.firstChild);
  }

  render();
  return {
    el: root,
    refresh,
    navigate,
    setViewMode,
    getSelection,
    setSelection,
    handleArrowKey,
    destroy,
  };
}
