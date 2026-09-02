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
//
// ── FOLDER_VIEW_CSS / folderViewSheet() ──
// Shell-migration epic #420, picker-family PR-A2. This module builds the
// `.yore-folder-view*` DOM itself (the flex container, list-mode chrome —
// `-list-wrap`/`-list-name`/`-list-glyph` — and icon-mode tile content —
// `-tile`/`-glyph`/`-name` — plus the shared `-error` state), so it owns
// their styling too, same posture as js/icon-tile.js's iconTileSheet() for
// the marquee/rename micro-DOM it builds. `css/yore-folder-view.css` used to
// carry these rules as a separately-adopted sheet; retired in favor of ONE
// lazily-constructed CSSStyleSheet a caller drops into its own
// `styles: [...]` array (filer-window.ts, file-picker.js's pickerSheets),
// exactly like iconTileSheet(). IconGrid (sdk/gui/toolkit.ts) still owns the
// grid CONTAINER's layout as fluent styles (see PR-A1) — this sheet only
// covers content this module paints itself.
//   - `folderViewSheet()` — lazily constructs (once) and returns the shared
//     CSSStyleSheet instance. Never called at module scope: this module
//     sits in js/main.js's eager static import graph (see the note below),
//     and must stay importable headless per the bun-test rule — no DOM at
//     module load, and `CSSStyleSheet` doesn't exist outside a browser.

import { list as vfsList, isWritablePath, isSharedPath, isUserReadOnly } from "./vfs/index.ts";
import { glyphForEntry, upgradeGlyphSpecWhenDetected } from "./icon-glyph.ts";
// IconGrid owns tile selection, marquee, context projection, and spatial
// keyboard navigation. Folder View routes finite key values into the current
// grid and receives selected path ids back.
import { getSyncStatus, subscribeSyncStatus } from "./folder-sync/status.ts";
import { makeDraggable, makeFolderDropTarget } from "./drop-targets.ts";
import { dropOnFolder } from "./drop-action.ts";
import { extractDropFiles, importDropFilesInto } from "./external-drop.ts";
import { openIconMenu, openFolderMenu } from "./icon-menu.ts";
import { isDropletEntry } from "./scripting/droplet-manifest.ts";
import type { IconGrid, IconGridKeyInput } from "../sdk/gui/toolkit.ts";
import type { Box } from "../sdk/gui/internal/legacy/box.ts";
// `sdk/gui/toolkit.ts` (DataTable in list mode, IconGrid in icon mode) is
// loaded lazily at the point of use.

export interface FolderViewHandle {
  mountInto: (host: Box) => void;
  refresh: () => void;
  navigate: (path: string) => void;
  setViewMode: (mode: string) => void;
  getSelection: () => Set<string>;
  setSelection: (paths: Set<string> | Iterable<string>) => void;
  setEntries: (entries: unknown[] | null) => void;
  handleArrowKey: (e: IconGridKeyInput) => boolean;
  destroy: () => void;
}

const FOLDER_VIEW_CSS = `
.yore-folder-view {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* ── List-view body ──────────────────────────────────────────────── */
.yore-folder-view-list-wrap {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}
/* Folder View still owns native file drag/drop decoration while DataTable
   owns the table's ordinary presentation through widget modifiers. */
.yore-folder-view-list-wrap tbody tr:hover { cursor: var(--cursor-default); }
.yore-folder-view-list-wrap tbody tr.dragging { opacity: 0.5; }
.yore-folder-view-list-wrap tbody tr.drop-target {
  outline: 1px solid rgb(var(--c-accent) / 0.85);
  outline-offset: -1px;
}
.yore-folder-view-list-glyph {
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.yore-folder-view-list-glyph .px-icon,
.yore-folder-view-list-glyph img {
  width: 18px;
  height: 18px;
}

/* ── Icon-view body ──────────────────────────────────────────────── */
/* The grid container and tile interaction contract belong to IconGrid.
   Folder View still paints its specialized glyph/name/drag content inside
   the owned tile Widgets, so that app-specific styling remains here. */

.yore-folder-view-tile {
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
.yore-folder-view-tile[aria-selected="true"] {
  background: rgb(var(--c-accent) / 0.18);
  outline: 1px dashed rgb(var(--c-accent) / 0.55);
}
.yore-folder-view-tile.drop-target {
  background: rgb(var(--c-accent) / 0.28);
  outline: 1px solid rgb(var(--c-accent) / 0.85);
}
.yore-folder-view-tile.dragging {
  opacity: 0.5;
}
.yore-folder-view-tile[data-selectable="false"] {
  opacity: 0.45;
}
/* Unfocused window: muted gray selection, matching the desktop's
   inactive treatment. Only fires when the view is hosted inside a
   yore-window (Filer). Picker dialogs aren't .active-tracked, so this
   rule is a no-op there. Tag-agnostic union (Phase 3c's mountWindow
   cutover) so this still matches a WindowSurface .yore-window div. */
.yore-window:not(.active) .yore-folder-view-tile[aria-selected="true"] {
  background: rgb(var(--c-fg) / 0.08);
  outline-color: rgb(var(--c-fg) / 0.35);
}

.yore-folder-view-name {
  text-align: center;
  word-break: break-word;
  max-width: 76px;
  line-height: 1.1;
}

.yore-folder-view-error {
  padding: 12px;
  color: rgb(var(--c-error, 200 60 60) / 1);
  font-family: 'VT323', monospace;
}
`;

let folderSheet: CSSStyleSheet | null = null;

// Lazily constructs (once) and returns the shared CSSStyleSheet — for a
// shadow-DOM caller to include in its own `styles: [...]` array. Never
// invoked at module scope (see the header note above).
export function folderViewSheet() {
  if (!folderSheet) {
    folderSheet = new CSSStyleSheet();
    folderSheet.replaceSync(FOLDER_VIEW_CSS);
  }
  return folderSheet;
}

// The slice of a VFS entry this view reads — structural, since entries
// arrive both from vfsList (VfsEntry) and from a caller-supplied override
// (Filer's Find results), and only these fields are ever touched here.
interface FolderEntry {
  path: string;
  type: string;
  label?: string;
  name?: string;
  size?: number;
  modifiedAt?: number;
  [key: string]: unknown;
}

function sortEntries(entries: FolderEntry[]) {
  return entries.slice().sort((a: FolderEntry, b: FolderEntry) => {
    const af = a.type === "folder";
    const bf = b.type === "folder";
    if (af !== bf) return af ? -1 : 1;
    return ((a.label || a.name) as string).localeCompare((b.label || b.name) as string);
  });
}

function kindLabel(entry: { type: string }) {
  if (entry.type === "folder") return "Folder";
  if (entry.type === "alias") return "Alias";
  if (entry.type === "shortcut") return "Shortcut";
  return entry.type || "File";
}

function formatBytes(n: number) {
  if (!n) return "0 B";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

function cssEscape(s: string) {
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
 *   onOpen?: (entry: FolderEntry) => void,
 *   onSelectionChange?: (paths: Set<string>) => void,
 *   onListChange?: (entries: FolderEntry[]) => void,
 *   entries?: unknown[] | null,
 * }} opts
 */
export function createFolderView(opts: {
  path: string;
  viewMode?: "icons" | "list";
  multi?: boolean;
  selection?: Set<string> | Iterable<string>;
  selectableTypes?: string[] | null;
  acceptFolders?: boolean;
  readOnly?: boolean;
  onOpen?: (entry: FolderEntry) => void;
  onSelectionChange?: (paths: Set<string>) => void;
  onListChange?: (entries: FolderEntry[]) => void;
  entries?: unknown[] | null;
}): FolderViewHandle {
  let currentPath = opts.path;
  let mode = opts.viewMode === "list" ? "list" : "icons";
  /** @type {Set<string>} */
  let selectionSet: Set<string> = new Set(opts.selection || []);
  /** @type {string | null} */
  let _anchor: string | null = null;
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
  // Explicit entries override — when non-null, render these instead of
  // calling vfsList(currentPath). Used by Filer's Find to show recursive
  // search results. setEntries() swaps the override and re-renders;
  // pass null to drop back to path-based listing.
  /** @type {FolderEntry[] | null} */
  let entriesOverride: FolderEntry[] | null = Array.isArray(opts.entries)
    ? (opts.entries as FolderEntry[])
    : null;

  const root = document.createElement("div");
  root.className = "yore-folder-view";
  root.dataset.viewMode = mode;

  // Icon mode's toolkit IconGrid instance — each render builds a fresh one
  // (mirrors the pre-widget "fresh grid div every render" shape); we hold
  // the latest so doRender (next render) and destroy() can dispose it
  // (unwires its marquee listener and private stylesheet observer).
  // null in list mode / before the first icon-mode render.
  /** @type {{ dispose: () => void } | null} */
  let iconGrid: IconGrid | null = null;
  let listGrid: { dispose: () => void } | null = null;

  // Fire-and-forget — handle errors locally so callers stay sync.
  function render() {
    doRender().catch((err) => {
      console.error("[folder-view] render:", err);
      root.replaceChildren();
      const errEl = document.createElement("div");
      errEl.className = "yore-folder-view-error yore-selectable";
      errEl.textContent = "Render failed: " + (err?.message || err);
      root.appendChild(errEl);
    });
  }

  async function doRender() {
    if (iconGrid) {
      iconGrid.dispose();
      iconGrid = null;
    }
    if (listGrid) {
      listGrid.dispose();
      listGrid = null;
    }
    root.replaceChildren();
    let entries: FolderEntry[] = [];
    let listErr: Error | null = null;
    if (entriesOverride) {
      // Caller-supplied entries (e.g. Filer's Find results). Sort is still
      // applied so folders cluster at the top — matches the listing path.
      entries = entriesOverride;
    } else {
      try {
        entries = (await vfsList(currentPath)) as unknown as FolderEntry[];
      } catch (e) {
        listErr = e as Error;
      }
    }
    entries = sortEntries(entries);
    onListChange(entries);
    if (mode === "list") {
      root.appendChild(await buildListBody(entries, listErr));
    } else {
      root.appendChild(await buildIconBody(entries, listErr));
    }
  }

  function notifySelection() {
    onSelectionChange(new Set(selectionSet));
  }

  async function buildIconBody(entries: FolderEntry[], listErr: Error | null) {
    const [{ Box }, { Glyph, IconGrid, IconGridLabel, Span, dangerColor, foregroundColor }] =
      await Promise.all([
        import("../sdk/gui/internal/legacy/box.ts"),
        import("../sdk/gui/toolkit.ts"),
      ]);
    const grid = new IconGrid();
    iconGrid = grid;

    // Drop-into-folder targets the *current* folder — for search results
    // (entriesOverride) the visible entries don't share a parent, so the
    // grid background isn't a meaningful drop target.
    const folderWritable =
      !entriesOverride && isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;
    if (folderWritable) {
      makeFolderDropTarget(
        root,
        async (srcPaths) => {
          for (const sp of srcPaths) await dropOnFolder(sp, currentPath);
        },
        {
          onExternalDrop: async (dt: DataTransfer) => {
            const files = extractDropFiles(dt);
            if (files.length) await importDropFilesInto(files, currentPath);
          },
        },
      );
    }

    if (listErr) {
      grid.child(
        new Span()
          .p(12)
          .color(dangerColor())
          .mono()
          .selectable()
          .text("Cannot list " + currentPath + ": " + listErr.message),
      );
    }

    for (const entry of entries) {
      const syncStatus = getSyncStatus(entry.path);
      const glyph = new Glyph(glyphForEntry(entry), {
        box: 28,
        icon: 24,
        overlay: 12,
        overlayOffset: -2,
        badge: 9,
        isAlias: entry.type === "alias" || entry.type === "shortcut",
        isShared: entry.type === "folder" && isSharedPath(entry.path),
        isSyncing: syncStatus !== "idle",
      });
      if (syncStatus !== "idle") {
        glyph.tooltip(syncStatus === "syncing-up" ? "Uploading…" : "Downloading…");
      }
      glyph.own(
        subscribeSyncStatus((path, state) => {
          if (path === entry.path) glyph.syncing(state !== "idle");
        }),
      );
      upgradeGlyphSpecWhenDetected(entry, (spec) => glyph.spec(spec));

      const content = new Span()
        .flexCol()
        .items("center")
        .gap(2)
        .mono()
        .size(13)
        .color(foregroundColor(0.85))
        .child(glyph)
        .child(
          new IconGridLabel((entry.label || entry.name) as string)
            .maxW(76)
            .lineHeight(1.1)
            .textAlign("center")
            .wordBreak("break-word"),
        );
      grid.tile(content, {
        id: entry.path,
        selected: selectionSet.has(entry.path),
        selectable: isGridEntrySelectable(entry),
        onOpen: () => onOpen(entry),
        onContext: ({ x, y }) =>
          openIconMenu(x, y, entry, {
            onOpen: (en) => onOpen(en as FolderEntry),
            // Scope inline-rename's tile lookup to this view's root (a
            // shadow root when the host app is isolated, e.g. Filer).
            root: root.getRootNode(),
          }),
      });
    }

    grid.onSelectionChange(syncSelectionFromGrid);

    grid.onEmptyContextMenu((event) => {
      openFolderMenu(event.x, event.y, currentPath, {
        onRefresh: () => refresh(),
      });
    });

    const host = new Box().flexCol().grow().minH(0).child(grid);
    const hostElement = host.__deprecated_el;
    const gridElement = hostElement.querySelector<HTMLElement>('[role="grid"]');
    if (!gridElement) throw new Error("IconGrid did not mount its grid surface");
    const tiles = [...gridElement.querySelectorAll<HTMLElement>('[role="gridcell"]')];
    for (const [index, tile] of tiles.entries()) {
      const entry = entries[index];
      if (entry) wireGridTile(entry, tile, gridElement, grid);
    }
    return hostElement;
  }

  function syncSelectionFromGrid(ids: ReadonlySet<string>) {
    const next = new Set(ids);
    const same = next.size === selectionSet.size && [...next].every((p) => selectionSet.has(p));
    selectionSet = next;
    if (!same) notifySelection();
  }

  function isGridEntrySelectable(entry: FolderEntry): boolean {
    if (entry.type === "folder") return acceptFolders;
    return !selectableTypes || selectableTypes.includes(entry.type);
  }

  function wireGridTile(
    entry: FolderEntry,
    tile: HTMLElement,
    gridElement: HTMLElement,
    grid: IconGrid,
  ): void {
    tile.className = "yore-folder-view-tile";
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

    // Drag wiring (formerly in js/apps/filer/tile-drag.js). Selectable
    // source even for read-only entries — drop targets handle rejection.
    makeDraggable(tile, entry.path, {
      getDragPaths: () => {
        if (!grid.selectedIds().has(entry.path)) return [entry.path];
        const paths = [...grid.selectedIds()];
        return paths.length > 1 ? paths : [entry.path];
      },
      onDragStart: ({ paths }) => {
        if (paths.length <= 1) return;
        for (const p of paths) {
          const t = gridElement.querySelector(
            `.yore-folder-view-tile[data-path="${cssEscape(p)}"]`,
          );
          if (t) t.classList.add("dragging");
        }
      },
      onDragEnd: () => {
        for (const t of gridElement.querySelectorAll(".yore-folder-view-tile.dragging")) {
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
          onExternalDrop: async (dt: DataTransfer) => {
            const files = extractDropFiles(dt);
            if (files.length) await importDropFilesInto(files, targetPath);
          },
        },
      );
    } else if (isDropletEntry(entry)) {
      // Droplet tiles (a stamped .wren script) accept file drops — each
      // dropped path dispatches to the droplet's Main.onOpen(path)
      // handler.
      makeFolderDropTarget(
        tile,
        async (srcPaths) => {
          const { openPathsWithDroplet } = await import("./scripting/droplets.ts");
          await openPathsWithDroplet(entry, srcPaths);
        },
        { accept: (sps) => sps.every((sp) => sp !== entry.path) },
      );
    }
  }

  async function buildListBody(entries: readonly FolderEntry[], listErr: Error | null) {
    const [{ Box: ToolkitBox }, { DataTable, Glyph, Span }] = await Promise.all([
      import("../sdk/gui/internal/legacy/box.ts"),
      import("../sdk/gui/toolkit.ts"),
    ]);
    const wrap = document.createElement("div");
    wrap.className = "yore-folder-view-list-wrap";

    // See buildIconBody — no drop-into-folder when displaying override
    // entries (search results don't share a parent folder).
    const folderWritable =
      !entriesOverride && isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;
    if (folderWritable) {
      wrap.dataset.folderDropPath = currentPath;
      makeFolderDropTarget(
        wrap,
        async (srcPaths) => {
          for (const sp of srcPaths) await dropOnFolder(sp, currentPath);
        },
        {
          onExternalDrop: async (dt: DataTransfer) => {
            const files = extractDropFiles(dt);
            if (files.length) await importDropFilesInto(files, currentPath);
          },
        },
      );
    }

    if (listErr) {
      const err = document.createElement("div");
      err.className = "yore-folder-view-error yore-selectable";
      err.textContent = "Cannot list " + currentPath + ": " + listErr.message;
      wrap.appendChild(err);
      return wrap;
    }

    // Row selection. Honors `multi` for range/Cmd; single-pick clears on
    // every plain click. Declared before the grid so its onRowClick/
    // onRowDblClick callbacks (passed at construction) can close over it.
    const entryPaths = new Set(entries.map((e) => e.path));
    /** @type {Set<string>} */
    const sel: Set<string> = new Set();
    for (const p of selectionSet) if (entryPaths.has(p)) sel.add(p);
    let anch: string | null = null;
    for (const p of sel) {
      anch = p;
      break;
    }

    function commitSelection() {
      selectionSet = new Set(sel);
      _anchor = anch;
      notifySelection();
      grid.refresh();
    }

    const grid = new DataTable<FolderEntry>()
      .onRowClick((row, index, info) => {
        if (
          row.type === "folder"
            ? !acceptFolders
            : selectableTypes && !selectableTypes.includes(row.type)
        ) {
          return; // row isn't selectable in this picker mode
        }
        const orderedRows = grid.visibleRows();
        if (multi && info.shift && anch) {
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
        } else if (multi && info.ctrlOrMeta) {
          if (sel.has(row.path)) sel.delete(row.path);
          else sel.add(row.path);
          anch = row.path;
        } else {
          sel.clear();
          sel.add(row.path);
          anch = row.path;
        }
        commitSelection();
      })
      .onRowDblClick((row) => onOpen(row))
      .persist("folder-view.list")
      .rowClass((row) => (sel.has(row.path) ? "is-selected" : null));
    const tableSlot = new ToolkitBox().flexCol().grow().minH(0).child(grid);
    listGrid = tableSlot;
    const tableHost = tableSlot.__deprecated_el;

    grid
      .columns([
        {
          id: "name",
          header: "Name",
          sortable: true,
          width: 280,
          accessor: (r) => (r.label || r.name || "").toLowerCase(),
          cell: (r) => {
            const syncStatus = getSyncStatus(r.path);
            const glyph = new Glyph(glyphForEntry(r), {
              box: 18,
              icon: 18,
              overlay: 8,
              overlayOffset: 0,
              badge: 8,
              isAlias: r.type === "alias" || r.type === "shortcut",
              isShared: r.type === "folder" && isSharedPath(r.path),
              isSyncing: syncStatus !== "idle",
            });
            if (syncStatus !== "idle") {
              glyph.tooltip(syncStatus === "syncing-up" ? "Uploading…" : "Downloading…");
            }
            glyph.own(
              subscribeSyncStatus((path, state) => {
                if (path === r.path) glyph.syncing(state !== "idle");
              }),
            );
            upgradeGlyphSpecWhenDetected(r, (spec) => glyph.spec(spec));
            return new Span()
              .inlineFlex()
              .items("center")
              .gap(6)
              .child(glyph)
              .child(new Span(r.label || r.name || ""));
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
      ])
      .data(entries);

    const onTableContext = (e: MouseEvent) => {
      const trEl = (e.target as HTMLElement).closest("tbody tr");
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
      const idx = Array.prototype.indexOf.call(trEl.parentElement!.children, trEl);
      const rows = grid.visibleRows();
      const entry = rows[idx];
      if (!entry) return;
      e.preventDefault();
      openIconMenu(e.clientX, e.clientY, entry, {
        onOpen: (en) => onOpen(en as FolderEntry),
        root: (e.target as Node).getRootNode(),
      });
    };
    tableHost.addEventListener("contextmenu", onTableContext);
    tableSlot.own(() => tableHost.removeEventListener("contextmenu", onTableContext));

    // Folder View remains one of the explicitly DOM-owned applications for
    // now. DataTable owns table construction and sorting; this local observer
    // decorates each newly rendered row with the existing file drag/drop
    // behavior without exposing row elements through DataTable's public API.
    const wiredRows = new WeakSet<HTMLTableRowElement>();
    const wireTableRows = (): void => {
      const rows = grid.visibleRows();
      for (const [index, tr] of tableHost.querySelectorAll("tbody tr").entries()) {
        if (!(tr instanceof HTMLTableRowElement) || wiredRows.has(tr)) continue;
        const entry = rows[index];
        if (!entry) continue;
        wiredRows.add(tr);
        makeDraggable(tr, entry.path, {
          getDragPaths: () => {
            if (!sel.has(entry.path)) return [entry.path];
            const paths = [...sel];
            return paths.length > 1 ? paths : [entry.path];
          },
          onDragStart: ({ paths }) => {
            if (paths.length <= 1) return;
            const pathSet = new Set(paths);
            const visibleRows = grid.visibleRows();
            for (const [otherIndex, otherTr] of tableHost.querySelectorAll("tbody tr").entries()) {
              const otherEntry = visibleRows[otherIndex];
              if (otherEntry && pathSet.has(otherEntry.path)) otherTr.classList.add("dragging");
            }
          },
          onDragEnd: () => {
            for (const tr of tableHost.querySelectorAll("tbody tr.dragging")) {
              tr.classList.remove("dragging");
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
              onExternalDrop: async (dt: DataTransfer) => {
                const files = extractDropFiles(dt);
                if (files.length) await importDropFilesInto(files, entry.path);
              },
            },
          );
        }
      }
    };
    const rowObserver = new MutationObserver(wireTableRows);
    rowObserver.observe(tableHost, { childList: true, subtree: true });
    tableSlot.own(() => rowObserver.disconnect());
    wireTableRows();

    wrap.appendChild(tableHost);
    return wrap;
  }

  // The surrounding window/dialog routes finite key values here; IconGrid
  // owns the spatial navigation algorithm and emits the resulting ids.
  function handleArrowKey(e: IconGridKeyInput): boolean {
    return iconGrid?.handleKey(e) ?? false;
  }

  function setViewMode(next: string) {
    if (next !== "icons" && next !== "list") return;
    if (next === mode) return;
    mode = next;
    root.dataset.viewMode = mode;
    render();
  }

  function navigate(path: string) {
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

  function setSelection(set: Iterable<string>) {
    selectionSet = new Set(set);
    _anchor = null;
    notifySelection();
    render();
  }

  // Swap the entries override (array of VFS entries) and re-render. Pass
  // null to revert to the path-based listing. Used by Filer's Find to flip
  // the view between recursive search results and the live folder.
  function setEntries(next: unknown[] | null) {
    entriesOverride = Array.isArray(next) ? (next as FolderEntry[]) : null;
    selectionSet.clear();
    _anchor = null;
    notifySelection();
    render();
  }

  function destroy() {
    if (iconGrid) {
      iconGrid.dispose();
      iconGrid = null;
    }
    if (listGrid) {
      listGrid.dispose();
      listGrid = null;
    }
    root.replaceChildren();
  }

  render();
  return {
    mountInto(host: Box) {
      host.__deprecated_el.append(root);
    },
    refresh,
    navigate,
    setViewMode,
    getSelection,
    setSelection,
    setEntries,
    handleArrowKey,
    destroy,
  };
}
