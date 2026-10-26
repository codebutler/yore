import { notify } from "../../sdk/system/notify.ts";
import { commitFileTileRename } from "../../sdk/gui/desktop.ts";
import { IconGridLabel, commitIconGridLabelRename } from "../../sdk/gui/desktop.ts";
// Shared folder-view component. Both Filer and the file picker mount
// this to render a directory's contents — icon grid, list table, or
// Miller columns (the NeXT/Finder column browser).
// The module owns selection, marquee, drag/drop, context menus, and
// inline rename. It does NOT own chrome (toolbar / sidebar / status /
// OK button) or persistence (localStorage). Consumers wrap it and
// drive it via the returned handle.
//
//   const view = createFolderView({
//     path:            '/Home',
//     viewMode:        'icons',          // 'icons' | 'list' | 'columns'
//     multi:           false,            // true → range/Cmd select
//     selection:       new Set(),        // initial selection (paths)
//     selectableTypes: null,             // null = all, or ['image']
//     readOnly:        false,            // disable rename + drop-into
//     onOpen:          (entry) => {...}, // dblclick / Enter
//     onSelectionChange: (paths) => {},  // Set<path>
//   });
//   view.mountInto(container);
//
// Handle: { mountInto, refresh, navigate, setViewMode, getSelection,
//           setSelection, getEntry, browsedFolder, destroy }.
//
// Column mode: the leftmost column is always the navigated folder
// (`path`); the path bar and places tree already cover its ancestors. A
// single click on a folder row DRILLS — its contents open in a new column
// to the right, anything further right closes — and selects it when the
// picker mode allows. Drill and select are separate on purpose: a
// file-only picker still has to browse through folders it can't pick. The
// column stack is derived from `(path, focus)` — the last-clicked entry —
// so it survives a refresh() in place, and a rebuild that passes the same
// selection back in re-opens the same drill. The entire view is a semantic widget
// tree; native drag/drop and painting stay behind the renderer contract.

import { acceptsFile } from "../../sdk/system/dialog/internal/file-accept.ts";
import {
  list as vfsList,
  isWritablePath,
  isSharedPath,
  isUserReadOnly,
} from "../../sdk/system/files.ts";
import { glyphForEntry, upgradeGlyphSpecWhenDetected } from "../../sdk/system/icons.ts";
// IconGrid owns tile selection, marquee, context projection, and spatial
// keyboard navigation. Folder View routes finite key values into the current
// grid and receives selected path ids back.
import { getSyncStatus, subscribeSyncStatus } from "../../sdk/system/sync/internal/status.ts";
import { dropKeys, dropOnFolder } from "./drop-action.ts";
import { importExternalDropFilesInto } from "./external-drop.ts";
import { prepareFileDragSnapshot } from "../../sdk/system/files/internal/file-transfer.ts";
import { openIconMenu, openFolderMenu } from "./icon-menu.ts";
import type { DialogParent } from "../../sdk/system/dialog.ts";
import { isDropletEntry } from "../../sdk/system/scripting/internal/droplet-manifest.ts";
import {
  Box,
  DataTable,
  Icon,
  IconGrid,
  accentColor,
  dangerColor,
  signal,
  type FileTile,
  type FileTileSync,
  type IconGridKeyInput,
  type Widget,
  Text,
  ListView,
  type ListViewRow,
} from "../../sdk/gui/toolkit.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";

interface FolderViewHost {
  child: (widget: Widget) => unknown;
}

export interface FolderViewHandle {
  mountInto: (host: FolderViewHost) => void;
  refresh: () => void;
  currentPath: () => string;
  navigate: (path: string) => void;
  setViewMode: (mode: string) => void;
  getSelection: () => Set<string>;
  setSelection: (paths: Set<string> | Iterable<string>) => void;
  setEntries: (entries: unknown[] | null) => void;
  /** The rendered entry for `path` (any column / the current listing). */
  getEntry: (path: string) => FolderEntry | undefined;
  /** The folder a save should land in. In column mode that is the focused
   *  folder (or a focused file's parent), which is known before the drilled
   *  column's listing returns. Otherwise the navigated folder. */
  browsedFolder: () => string;
  handleArrowKey: (e: IconGridKeyInput) => boolean;
  /** Whether the list view's table holds the keyboard focus. */
  listHasFocus: () => boolean;
  destroy: () => void;
}

// The slice of a VFS entry this view reads — structural, since entries
// arrive both from vfsList (FileEntry) and from a caller-supplied override
// (Filer's Find results), and only these fields are ever touched here.
export interface FolderEntry {
  path: string;
  type: string;
  label?: string;
  name?: string;
  size?: number;
  modifiedAt?: number;
  [key: string]: unknown;
}

export type FolderViewMode = "icons" | "list" | "columns";

// One Miller column: a folder's listing in its own vertical scroller.
interface FolderColumn {
  path: string;
  box: Box;
  entries: FolderEntry[];
  rows: Map<string, Widget>;
  labels: Map<string, IconGridLabel>;
}

interface ColumnListing {
  path: string;
  entries: FolderEntry[];
  err: Error | null;
  fresh: boolean;
}

const COLUMN_WIDTH = 200;

function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function joinPath(dir: string, name: string): string {
  return dir === "/" ? "/" + name : dir + "/" + name;
}

/** Whether `path` lies strictly below folder `root`. */
function isUnder(path: string, root: string): boolean {
  if (path === root) return false;
  return root === "/" ? path.startsWith("/") : path.startsWith(root + "/");
}

/**
 * Plain column click. Unselectable files are ignored, the way list and icon
 * views ignore them — moving focus and clearing the selection would drop a
 * directory picker's chosen folder. An unselectable folder still takes focus
 * so the browser can drill, without wiping a selection this mode can't replace.
 */
export function columnPlainClick(
  entry: { type: string } | null,
  selectable: boolean,
  path: string,
  selection: ReadonlySet<string>,
): { focus: string; selection: ReadonlySet<string> } | null {
  if (entry && !selectable && entry.type !== "folder") return null;
  if (entry && !selectable) return { focus: path, selection };
  return { focus: path, selection: new Set([path]) };
}

/**
 * Next row for an arrow key. Unselectable files are skipped so a dimmed row
 * in a type-filtered picker does not trap keyboard focus. Unselectable
 * folders still count: the browser has to be able to land on them.
 * Returns null when every row in that direction is an unselectable file.
 */
export function columnArrowIndex(
  entries: readonly { type: string; selectable: boolean }[],
  from: number,
  step: 1 | -1,
): number | null {
  if (!entries.length) return null;
  const start = from < 0 ? (step > 0 ? -1 : entries.length) : from;
  for (let index = start + step; index >= 0 && index < entries.length; index += step) {
    const entry = entries[index]!;
    if (entry.selectable || entry.type === "folder") return index;
  }
  return null;
}

/**
 * Paths from `selection` that a list or icon view of `listing` can show.
 * A column drill selects entries that are not children of the current folder;
 * leaving columns has to drop those or Quick Look and Enter act on a row the
 * new view does not contain.
 */
export function selectionShownInListing(
  selection: Iterable<string>,
  listing: Iterable<string>,
): string[] {
  const visible = new Set(listing);
  return [...selection].filter((path) => visible.has(path));
}

/**
 * Save destination for column view. The drilled column is appended only after
 * its listing returns, so the last rendered column is still the parent during
 * that wait. A focused folder is already the destination; a focused file saves
 * into its parent.
 */
export function columnSaveFolder(
  currentPath: string,
  focusPath: string | null,
  focusIsFolder: boolean,
): string {
  if (!focusPath || (focusPath !== currentPath && !isUnder(focusPath, currentPath))) {
    return currentPath;
  }
  if (focusIsFolder) return focusPath;
  const parent = parentOf(focusPath);
  if (parent === currentPath || isUnder(parent, currentPath)) return parent;
  return currentPath;
}

/**
 * A column strip is reusable only while its root column is still `currentPath`.
 * Navigation updates the path before the new listing returns. Keeping the
 * previous strip through that gap leaves the old folder's rows mounted, and an
 * in-flight drill reconciliation can paint them again after the path changed.
 */
export function columnStripReusable(rootColumnPath: string | null, currentPath: string): boolean {
  return rootColumnPath !== null && rootColumnPath === currentPath;
}

// The icon menu renames/versions by inode id, so keep the entry's real id
// and fall back to its path only when the listing carries none (the menu's
// own contract). Overwriting it with the path made every Rename ENOENT.
function menuEntry(entry: FolderEntry) {
  return {
    ...entry,
    id: typeof entry.id === "string" ? entry.id : entry.path,
    type: entry.type || "file",
  };
}

function sortEntries(entries: FolderEntry[]) {
  return entries.slice().sort((a: FolderEntry, b: FolderEntry) => {
    const af = a.type === "folder";
    const bf = b.type === "folder";
    if (af !== bf) return af ? -1 : 1;
    return ((a.label || a.name) as string).localeCompare((b.label || b.name) as string);
  });
}

/** A path's sync state as a file tile's syncing badge. */
function tileSync(state: string): FileTileSync {
  return state === "syncing-up" ? "up" : state === "syncing-down" ? "down" : null;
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

/**
 * @param {{
 *   path: string,
 *   viewMode?: 'icons' | 'list' | 'columns',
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
  viewMode?: FolderViewMode;
  multi?: boolean;
  selection?: Set<string> | Iterable<string>;
  selectableTypes?: string[] | null;
  acceptFolders?: boolean;
  fileAccept?: string;
  readOnly?: boolean;
  onOpen?: (entry: FolderEntry) => void;
  onSelectionChange?: (paths: Set<string>) => void;
  onListChange?: (entries: FolderEntry[]) => void;
  entries?: unknown[] | null;
  /** Focus the list view's table once it is built: the view it replaces
   *  held the keys (Filer opening a folder from the keyboard). */
  focusList?: boolean;
  /** The window this folder is shown in. Forwarded to the icon menu so its
   *  dialogs (delete confirm, version history) open as sheets on that window
   *  instead of desktop-wide modals. The desktop passes nothing. */
  parent?: DialogParent;
}): FolderViewHandle {
  let currentPath = opts.path;
  let mode: FolderViewMode =
    opts.viewMode === "list" || opts.viewMode === "columns" ? opts.viewMode : "icons";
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

  const root = new Box().flexCol().grow().minH(0);

  // Icon mode's toolkit IconGrid instance — each render builds a fresh one
  // (mirrors the pre-widget "fresh grid div every render" shape); we hold
  // the latest so doRender (next render) and destroy() can dispose it
  // (unwires its marquee and interaction state).
  // null in list mode / before the first icon-mode render.
  /** @type {{ dispose: () => void } | null} */
  let iconGrid: IconGrid | null = null;
  // List mode rebuilds its table on every listing (opening a folder, a file
  // landing in this one). When the old table held the keys, the new one takes
  // them, so the arrows keep walking rows instead of falling to the window.
  let listGrid: DataTable | null = null;
  let listFocused = false;
  // Latched before the old table is disposed: removing a focused element
  // reports a blur, which would otherwise clear listFocused first.
  let refocusList = !!opts.focusList;
  let body: Widget | null = null;
  let renderGeneration = 0;
  let destroyed = false;
  // The latest current-folder listing (every mode) — getEntry()'s fallback.
  let lastEntries: FolderEntry[] = [];

  // Column mode. The strip survives refresh() so each column keeps its
  // scroll position; `columns` is the rendered stack, left to right.
  // `focus` is the last-clicked entry (it may be unselectable — a folder in
  // a file-only picker); `selected` mirrors selectionSet so row highlights
  // are reactive instead of rebuilt.
  let columnStrip: Box | null = null;
  let columns: FolderColumn[] = [];
  let columnGeneration = 0;
  const focus = signal<string | null>(deepestUnder(selectionSet));
  const selected = signal<ReadonlySet<string>>(new Set(selectionSet));

  // The deepest selected path below the current folder — where a rebuilt
  // column view re-opens its drill.
  function deepestUnder(paths: Iterable<string>): string | null {
    let best: string | null = null;
    for (const p of paths) {
      if (isUnder(p, currentPath) && (!best || p.length > best.length)) best = p;
    }
    return best;
  }

  function resetColumns() {
    columnGeneration += 1;
    columnStrip = null;
    columns = [];
  }

  // Fire-and-forget — handle errors locally so callers stay sync.
  function render() {
    if (destroyed) return;
    const generation = ++renderGeneration;
    doRender(generation).catch((err) => {
      if (destroyed || generation !== renderGeneration) return;
      console.error("[folder-view] render:", err);
      iconGrid = null;
      resetColumns();
      body?.dispose();
      body = new Text()
        .style("inline")
        .p(12)
        .foreground(dangerColor())
        .uiFont()
        .selectable()
        .text("Render failed: " + (err?.message || err));
      root.replaceChildren([body]);
    });
  }

  // Column mode needs a real folder: Find results (entriesOverride) don't
  // share a parent, so they fall back to the list table.
  function showingColumns() {
    return mode === "columns" && !entriesOverride;
  }

  async function listFolderEntries(path: string): Promise<FolderEntry[]> {
    const entries = (await vfsList(path)) as unknown as FolderEntry[];
    // Neighbors is a sibling of Yore Computer in the places sidebar.
    return path === "/" ? entries.filter((entry) => entry.path !== "/Neighbors") : entries;
  }

  async function doRender(generation: number) {
    // A column strip is re-listed in place only while it still shows this
    // folder. A path change rebuilds it so the previous folder's rows are
    // gone before the new listing returns.
    const keepStrip =
      showingColumns() &&
      columnStrip !== null &&
      body === columnStrip &&
      columnStripReusable(columns[0]?.path ?? null, currentPath);
    if (!keepStrip) {
      refocusList ||= listFocused;
      iconGrid = null;
      resetColumns();
      body?.dispose();
      body = null;
      root.clearChildren();
    }
    let entries: FolderEntry[] = [];
    let listErr: Error | null = null;
    if (entriesOverride) {
      // Caller-supplied entries (e.g. Filer's Find results). Sort is still
      // applied so folders cluster at the top — matches the listing path.
      entries = entriesOverride;
    } else {
      try {
        entries = await listFolderEntries(currentPath);
      } catch (e) {
        listErr = e as Error;
      }
    }
    if (destroyed || generation !== renderGeneration) return;
    entries = sortEntries(entries);
    lastEntries = entries;
    onListChange(entries);
    if (destroyed || generation !== renderGeneration) return;
    if (showingColumns()) {
      if (!columnStrip) {
        columnStrip = buildColumnStrip();
        body = columnStrip;
        root.replaceChildren([body]);
      }
      await syncColumns({ path: currentPath, entries, err: listErr, fresh: true });
      return;
    }
    listGrid = null;
    if (mode === "list" || mode === "columns") {
      body = buildListBody(entries, listErr);
    } else {
      body = buildIconBody(entries, listErr);
    }
    root.replaceChildren([body]);
    focusRebuiltList();
  }

  function focusRebuiltList() {
    if (refocusList) listGrid?.focus(true);
    refocusList = false;
  }

  function notifySelection() {
    selected.set(new Set(selectionSet));
    onSelectionChange(new Set(selectionSet));
  }

  function buildIconBody(entries: FolderEntry[], listErr: Error | null) {
    const grid = new IconGrid();
    iconGrid = grid;

    // Drop-into-folder targets the *current* folder — for search results
    // (entriesOverride) the visible entries don't share a parent, so the
    // grid background isn't a meaningful drop target.
    const folderWritable =
      !entriesOverride && isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;
    if (folderWritable) configureFolderDropTarget(grid, currentPath);

    if (listErr) {
      grid.child(
        new Text()
          .style("inline")
          .p(12)
          .foreground(dangerColor())
          .uiFont()
          .selectable()
          .text("Cannot list " + currentPath + ": " + listErr.message),
      );
    }

    const tiles = new Map<string, { entry: FolderEntry; tile: FileTile }>();
    for (const entry of entries) {
      const tile = grid.fileTile(
        {
          id: entry.path,
          selected: selectionSet.has(entry.path),
          selectable: isGridEntrySelectable(entry),
          dimmed: entry.type !== "folder" && !isGridEntrySelectable(entry),
          title: (entry.label || entry.name) as string,
          isAlias: entry.type === "alias" || entry.type === "shortcut",
          isShared: entry.type === "folder" && isSharedPath(entry.path),
          syncing: tileSync(getSyncStatus(entry.path)),
        },
        glyphForEntry(entry),
      );
      tile.own(
        subscribeSyncStatus((path, state) => {
          if (path === entry.path) tile.syncing(tileSync(state));
        }),
      );
      upgradeGlyphSpecWhenDetected(entry, (spec) => tile.spec(spec));
      configureGridTile(entry, grid.tileWidget(entry.path)!, grid);
      tiles.set(entry.path, { entry, tile });
    }

    grid.onOpen((path) => {
      const at = tiles.get(path);
      if (at) onOpen(at.entry);
    });
    grid.onTileContextMenu(({ id, x, y }) => {
      const at = tiles.get(id);
      if (!at) return;
      openIconMenu(x, y, menuEntry(at.entry), {
        onOpen: (en) => onOpen(en as FolderEntry),
        onRename: (onCommit) => void commitFileTileRename(at.tile, onCommit),
        parent: opts.parent ?? null,
      });
    });
    grid.onSelectionChange(syncSelectionFromGrid);

    grid.onEmptyContextMenu((event) => {
      openFolderMenu(event.x, event.y, currentPath, {
        onRefresh: () => refresh(),
        parent: opts.parent ?? null,
      });
    });

    return new Box().flexCol().grow().minH(0).child(grid);
  }

  function syncSelectionFromGrid(ids: readonly string[]) {
    const next = new Set(ids);
    const same = next.size === selectionSet.size && [...next].every((p) => selectionSet.has(p));
    selectionSet = next;
    if (!same) notifySelection();
  }

  function isGridEntrySelectable(entry: FolderEntry): boolean {
    if (entry.type === "folder") return acceptFolders;
    return (
      (!selectableTypes || selectableTypes.includes(entry.type)) &&
      acceptsFile(
        opts.fileAccept,
        entry.name || entry.path.slice(entry.path.lastIndexOf("/") + 1),
        typeof entry.mime === "string" ? entry.mime : undefined,
      )
    );
  }

  function configureGridTile(entry: FolderEntry, tile: Widget, grid: IconGrid): void {
    let draggingPaths: readonly string[] = [];
    const priorOpacity = new Map<string, number | undefined>();
    widgetKernel(tile).fileDragSource({
      paths: () => {
        const paths = grid.selectedIds();
        if (!paths.includes(entry.path)) return [entry.path];
        return paths.length > 1 ? paths : [entry.path];
      },
      prepareExport: (paths) => prepareFileDragSnapshot(paths),
      onExportError: (error) =>
        notify(
          `Couldn’t export selection: ${error instanceof Error ? error.message : String(error)}`,
        ),
      onStart: (paths) => {
        draggingPaths = paths;
        for (const p of paths) {
          const widget = grid.tileWidget(p);
          if (!widget) continue;
          priorOpacity.set(p, widgetKernel(widget).state.paint.opacity);
          widget.opacity(0.5);
        }
      },
      onEnd: () => {
        for (const path of draggingPaths) {
          const tile = grid.tileWidget(path);
          if (tile) widgetKernel(tile).paint({ opacity: priorOpacity.get(path) });
        }
        priorOpacity.clear();
        draggingPaths = [];
      },
    });

    const targetPath =
      entry.type === "folder" &&
      isWritablePath(entry.path) &&
      !isUserReadOnly(entry.path) &&
      !readOnly
        ? entry.path
        : null;
    if (targetPath) {
      widgetKernel(tile).fileDropTarget({
        accepts: (paths) => paths.every((path) => path !== entry.path),
        onDrop: async (srcPaths, point) => {
          for (const sp of srcPaths) await dropOnFolder(sp, targetPath, dropKeys(point));
        },
        onExternalDropError: (error) =>
          notify(
            `Couldn’t read dropped files: ${error instanceof Error ? error.message : String(error)}`,
          ),
        onExternalDrop: async (files) => {
          if (files.length) await importExternalDropFilesInto(files, targetPath);
        },
      });
    } else if (isDropletEntry(entry)) {
      // Droplet tiles (a stamped .wren script) accept file drops — each
      // dropped path dispatches to the droplet's Main.onOpen(path)
      // handler.
      widgetKernel(tile).fileDropTarget({
        accepts: (paths) => paths.every((path) => path !== entry.path),
        onDrop: async (srcPaths) => {
          const { openPathsWithDroplet } = await import("../../sdk/wren/droplets.ts");
          await openPathsWithDroplet(entry, [...srcPaths]);
        },
      });
    }
  }

  function configureFolderDropTarget(widget: Widget, targetPath: string): void {
    widgetKernel(widget).fileDropTarget({
      onDrop: async (paths, point) => {
        for (const path of paths) await dropOnFolder(path, targetPath, dropKeys(point));
      },
      onExternalDropError: (error) =>
        notify(
          `Couldn’t read dropped files: ${error instanceof Error ? error.message : String(error)}`,
        ),
      onExternalDrop: async (files) => {
        if (files.length) await importExternalDropFilesInto(files, targetPath);
      },
    });
  }

  function buildListBody(entries: readonly FolderEntry[], listErr: Error | null) {
    const wrap = new Box().flexCol().grow().minH(0).relative();

    // See buildIconBody — no drop-into-folder when displaying override
    // entries (search results don't share a parent folder).
    const folderWritable =
      !entriesOverride && isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;

    if (listErr) {
      return wrap.child(
        new Text()
          .style("inline")
          .p(12)
          .foreground(dangerColor())
          .uiFont()
          .selectable()
          .text("Cannot list " + currentPath + ": " + listErr.message),
      );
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
    const rowWidgets = new Map<string, Widget>();
    const rowLabels = new Map<string, IconGridLabel>();

    const byPath = new Map(entries.map((e) => [e.path, e]));
    // The Name cell is built once per entry and kept across selection
    // changes (the table disposes a cell widget only when its row leaves).
    const nameCells = new Map<string, Widget>();
    for (const r of entries) {
      const label = new IconGridLabel(r.label || r.name || "");
      rowLabels.set(r.path, label);
      nameCells.set(
        r.path,
        new Text()
          .style("inline")
          .inlineFlex()
          .items("center")
          .gap(6)
          .child(rowGlyph(r))
          .child(label),
      );
    }
    const rowsNow = () =>
      entries.map((r) => ({
        id: r.path,
        cells: [
          nameCells.get(r.path)!,
          kindLabel(r),
          r.type === "folder" ? "—" : formatBytes(r.size || 0),
          r.modifiedAt ? new Date(r.modifiedAt).toLocaleString() : "—",
        ],
        sortKeys: [
          (r.label || r.name || "").toLowerCase(),
          kindLabel(r),
          r.type === "folder" ? -1 : r.size || 0,
          r.modifiedAt || 0,
        ],
        selected: sel.has(r.path),
        muted: r.type !== "folder" && !isGridEntrySelectable(r),
      }));

    function commitSelection() {
      selectionSet = new Set(sel);
      _anchor = anch;
      notifySelection();
      grid.data(rowsNow());
    }

    const grid = new DataTable()
      .rowSelection()
      .onRowClick(({ id, shift, ctrlOrMeta }) => {
        const row = byPath.get(id);
        if (!row) return;
        if (!isGridEntrySelectable(row)) {
          return; // row isn't selectable in this picker mode
        }
        const orderedRows = grid.visibleRowIds();
        if (multi && shift && anch) {
          const aIdx = orderedRows.indexOf(anch);
          const bIdx = orderedRows.indexOf(row.path);
          if (aIdx >= 0 && bIdx >= 0) {
            const [lo, hi] = aIdx < bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
            sel.clear();
            for (let i = lo; i <= hi; i++) {
              const ranged = byPath.get(orderedRows[i]);
              if (ranged && isGridEntrySelectable(ranged)) sel.add(orderedRows[i]);
            }
          } else {
            sel.clear();
            sel.add(row.path);
            anch = row.path;
          }
        } else if (multi && ctrlOrMeta) {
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
      .onRowDblClick((id) => {
        const row = byPath.get(id);
        if (row) onOpen(row);
      })
      .onRowContextMenu((event) => {
        const entry = byPath.get(event.id);
        if (!entry) return;
        openIconMenu(event.x, event.y, menuEntry(entry), {
          onOpen: (value) => onOpen(value as FolderEntry),
          onRename: (onCommit) => {
            const label = rowLabels.get(entry.path);
            if (label) void commitIconGridLabelRename(label, onCommit);
          },
          parent: opts.parent ?? null,
        });
      })
      .onEmptyContextMenu((event) => {
        openFolderMenu(event.x, event.y, currentPath, {
          onRefresh: () => refresh(),
          parent: opts.parent ?? null,
        });
      })
      .persist("folder-view.list");
    grid.onRowBuilt((id) => {
      const entry = byPath.get(id);
      const row = grid.rowWidget(id);
      if (!entry || !row) return;
      rowWidgets.set(entry.path, row);
      wireRowTransfer(
        row.cursor("default"),
        entry,
        () => sel,
        (path) => rowWidgets.get(path),
      );
    });
    if (multi) grid.multiSelect();
    widgetKernel(grid).onFocusEvent((event) => {
      if (event.id === grid.id) listFocused = event.focused;
    });
    listGrid = grid;
    const tableSlot = new Box().flexCol().grow().minH(0).child(grid);

    grid
      .columns([
        { id: "name", header: "Name", sortable: true, width: 280 },
        { id: "type", header: "Kind", sortable: true, width: 110 },
        { id: "size", header: "Size", sortable: true, width: 90, align: "right" },
        { id: "modified", header: "Modified", sortable: true, width: 150 },
      ])
      .data(rowsNow());
    if (folderWritable) configureFolderDropTarget(grid, currentPath);

    return wrap.child(tableSlot);
  }

  // The 18px entry glyph list rows and column rows share (alias / shared /
  // sync badges, and the magic-detected icon upgrade).
  function rowGlyph(entry: FolderEntry): Icon {
    const syncStatus = getSyncStatus(entry.path);
    const glyph = new Icon(glyphForEntry(entry), {
      box: 18,
      icon: 18,
      overlay: 18,
      overlayOffset: -2,
      inside: 18,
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
    return glyph;
  }

  // Drag source (the whole selection when the row is part of it) plus a
  // drop target on writable folder rows — shared by list and column rows.
  function wireRowTransfer(
    row: Widget,
    entry: FolderEntry,
    selection: () => ReadonlySet<string>,
    widgetFor: (path: string) => Widget | undefined,
  ): void {
    let draggingPaths: readonly string[] = [];
    const priorOpacity = new Map<string, number | undefined>();
    widgetKernel(row).fileDragSource({
      paths: () => {
        const sel = selection();
        if (!sel.has(entry.path)) return [entry.path];
        const paths = [...sel];
        return paths.length > 1 ? paths : [entry.path];
      },
      prepareExport: (paths) => prepareFileDragSnapshot(paths),
      onExportError: (error) =>
        notify(
          `Couldn’t export selection: ${error instanceof Error ? error.message : String(error)}`,
        ),
      onStart: (paths) => {
        draggingPaths = paths;
        for (const path of paths) {
          const widget = widgetFor(path);
          if (!widget) continue;
          priorOpacity.set(path, widgetKernel(widget).state.paint.opacity);
          widget.opacity(0.5);
        }
      },
      onEnd: () => {
        for (const path of draggingPaths) {
          const tile = widgetFor(path);
          if (tile) widgetKernel(tile).paint({ opacity: priorOpacity.get(path) });
        }
        priorOpacity.clear();
        draggingPaths = [];
      },
    });
    if (
      entry.type === "folder" &&
      isWritablePath(entry.path) &&
      !isUserReadOnly(entry.path) &&
      !readOnly
    ) {
      widgetKernel(row).fileDropTarget({
        accepts: (paths) => paths.every((path) => path !== entry.path),
        onDrop: async (paths, point) => {
          for (const path of paths) await dropOnFolder(path, entry.path, dropKeys(point));
        },
        onExternalDropError: (error) =>
          notify(
            `Couldn’t read dropped files: ${error instanceof Error ? error.message : String(error)}`,
          ),
        onExternalDrop: async (files) => {
          if (files.length) await importExternalDropFilesInto(files, entry.path);
        },
      });
    }
  }

  function isFolderWritable(path: string): boolean {
    return isWritablePath(path) && !isUserReadOnly(path) && !readOnly;
  }

  // ── Column mode ────────────────────────────────────────────────────────

  function buildColumnStrip(): Box {
    const strip = new Box().flexRow().items("stretch").grow().minH(0).minW(0).scrollX();
    // Right-click past the last column acts on the deepest open folder.
    strip.onRightClick((event) => {
      openFolderMenu(event.x, event.y, browsedFolder(), {
        onRefresh: () => refresh(),
        parent: opts.parent ?? null,
      });
      return { type: "consume" };
    });
    return strip;
  }

  // The folders whose listings form the stack: the current folder, then
  // every folder between it and the focus. A focused FOLDER's own contents
  // are appended once its entry type is known (syncColumns).
  function columnChain(f: string | null): string[] {
    const chain = [currentPath];
    if (!f || !isUnder(f, currentPath)) return chain;
    const rel = currentPath === "/" ? f.slice(1) : f.slice(currentPath.length + 1);
    let dir = currentPath;
    for (const segment of rel.split("/").slice(0, -1)) {
      dir = joinPath(dir, segment);
      chain.push(dir);
    }
    return chain;
  }

  async function listColumn(
    path: string,
    index: number,
    seed: ColumnListing | undefined,
  ): Promise<ColumnListing> {
    if (seed && index === 0 && seed.path === path) return seed;
    const cached = columns[index];
    if (!seed && cached?.path === path) {
      return { path, entries: cached.entries, err: null, fresh: false };
    }
    try {
      const entries = await listFolderEntries(path);
      return { path, entries: sortEntries(entries), err: null, fresh: true };
    } catch (e) {
      return { path, entries: [], err: e as Error, fresh: true };
    }
  }

  // Reconcile the rendered stack with `(currentPath, focus)`. With a seed
  // (a full refresh) every column re-lists; without one (a click or key)
  // unchanged columns keep their widgets, rows and scroll offsets.
  async function syncColumns(seed?: ColumnListing): Promise<void> {
    const strip = columnStrip;
    if (!strip) return;
    const generation = ++columnGeneration;
    const f = focus.get();
    const chain = columnChain(f);
    const listings: ColumnListing[] = [];
    for (let i = 0; i < chain.length; i++) listings.push(await listColumn(chain[i], i, seed));
    // Drill: a lone focused folder previews its contents one column right.
    const focused = f ? listings[listings.length - 1].entries.find((e) => e.path === f) : null;
    if (f && focused?.type === "folder" && selectionSet.size <= 1) {
      listings.push(await listColumn(f, listings.length, seed));
    }
    if (
      destroyed ||
      generation !== columnGeneration ||
      strip !== columnStrip ||
      !columnStripReusable(chain[0], currentPath)
    ) {
      return;
    }

    const previous = columns;
    const next: FolderColumn[] = listings.map((listing, i) => {
      const existing = previous[i];
      if (existing && existing.path === listing.path) {
        if (listing.fresh) fillColumn(existing, listing);
        return existing;
      }
      const column = createColumn(listing.path);
      fillColumn(column, listing);
      return column;
    });
    const added = next.length > 0 && next[next.length - 1] !== previous[next.length - 1];
    columns = next;
    strip.replaceChildren(next.map((c) => c.box));
    for (const column of previous) if (!next.includes(column)) column.box.dispose();
    if (added) reveal(next[next.length - 1].box);
  }

  // Scroll a freshly mounted widget into view once the renderer has it.
  function reveal(widget: Widget, block: "nearest" | "end" = "nearest") {
    setTimeout(() => {
      if (!destroyed && widget.lifecycle === "mounted") widget.scrollIntoView(block);
    }, 0);
  }

  function createColumn(path: string): FolderColumn {
    const box = widgetKernel(
      new Box()
        .flexCol()
        .flexNone()
        .w(COLUMN_WIDTH)
        .minH(0)
        .padY(2)
        .scrollY()
        .thinScrollbar()
        .borderRight(accentColor(0.2)),
    )
      .semantics({ role: "list" })
      .ariaLabel(path === "/" ? "Yore Computer" : path.slice(path.lastIndexOf("/") + 1));
    const column: FolderColumn = { path, box, entries: [], rows: new Map(), labels: new Map() };
    // Clicking a column's empty space backs the focus out to that column's
    // folder (Finder's behavior) — rows consume their own presses.
    box.onClick(() => {
      focusEntry(path === currentPath ? null : path);
    });
    box.onRightClick((event) => {
      openFolderMenu(event.x, event.y, path, {
        onRefresh: () => refresh(),
        parent: opts.parent ?? null,
      });
      return { type: "consume" };
    });
    if (isFolderWritable(path)) configureFolderDropTarget(box, path);
    return column;
  }

  function fillColumn(column: FolderColumn, listing: ColumnListing): void {
    const old = [...column.box.childNodes];
    column.entries = listing.entries;
    column.rows.clear();
    column.labels.clear();
    const children: Widget[] = listing.err
      ? [
          new Text()
            .style("inline")
            .p(8)
            .foreground(dangerColor())
            .uiFont()
            .selectable()
            .normalWhitespace()
            .text("Cannot list " + listing.path + ": " + listing.err.message),
        ]
      : [
          new ListView<string>()

            .picking(false)
            .onRowNeeded(({ index, row }) => {
              const entry = listing.entries[index];
              if (entry) buildColumnRow(entry, column, row);
            })
            .rows(
              listing.entries.map((entry) => ({
                id: entry.path,
                label: (entry.label || entry.name || "") as string,
              })),
            )
            .thinScrollbar()
            .grow()
            .minH(0),
        ];
    column.box.replaceChildren(children);
    for (const node of old) node.dispose();
  }

  function buildColumnRow(entry: FolderEntry, column: FolderColumn, host: ListViewRow): Widget {
    const selectable = isGridEntrySelectable(entry);
    const label = new IconGridLabel((entry.label || entry.name || "") as string)
      .grow()
      .minW(0)
      .nowrap()
      .ellipsis();
    column.labels.set(entry.path, label);
    const chevron =
      entry.type === "folder"
        ? new Icon("chevron-right").w(12).h(12).flexNone().opacity(0.6)
        : undefined;
    // Highlighted when selected, when it's an unselectable focus, or when
    // it's a folder on the drill path to the focus (the open columns).
    const highlighted = {
      get: () => {
        const f = focus.get();
        if (selected.get().has(entry.path)) return true;
        if (f === entry.path) return !selectable;
        return !!f && isUnder(f, entry.path);
      },
    };
    const row = widgetKernel(
      host
        .leading(rowGlyph(entry))
        .trailing(chevron ?? null)
        .bindSelected(highlighted)
        .padY(2)
        .padX(6)
        .gap(6)
        .cursor("default"),
    )
      .semantics({ role: "listitem" })
      .ariaLabel((entry.label || entry.name || "") as string)
      .child(label);
    if (!selectable && entry.type !== "folder") row.opacity(0.45);
    column.rows.set(entry.path, row);
    wireRowTransfer(
      row,
      entry,
      () => selectionSet,
      (path) => rowWidget(path),
    );
    row.onClick((sample) => {
      if (sample.clickCount > 1) onOpen(entry);
      else clickColumnEntry(entry, column, sample);
      return { type: "consume" };
    });
    row.onRightClick((event) => {
      openIconMenu(event.x, event.y, menuEntry(entry), {
        onOpen: (value) => onOpen(value as FolderEntry),
        onRename: (onCommit) => {
          const label = column.labels.get(entry.path);
          if (label) void commitIconGridLabelRename(label, onCommit);
        },
        parent: opts.parent ?? null,
      });
      return { type: "consume" };
    });
    return row;
  }

  function rowWidget(path: string): Widget | undefined {
    for (const column of columns) {
      const row = column.rows.get(path);
      if (row) return row;
    }
    return undefined;
  }

  function clickColumnEntry(
    entry: FolderEntry,
    column: FolderColumn,
    info: { shift: boolean; ctrl: boolean; meta: boolean },
  ): void {
    const f = focus.get();
    const sameColumn = !!f && parentOf(f) === column.path;
    if (!isGridEntrySelectable(entry) && entry.type !== "folder") return;
    if (multi && sameColumn && (info.ctrl || info.meta)) {
      const next = new Set(selectionSet);
      if (next.has(entry.path)) next.delete(entry.path);
      else if (isGridEntrySelectable(entry)) next.add(entry.path);
      applyColumnFocus(entry.path, next);
      return;
    }
    if (multi && sameColumn && info.shift && _anchor) {
      const paths = column.entries.map((e) => e.path);
      const a = paths.indexOf(_anchor);
      const b = paths.indexOf(entry.path);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const next = new Set(
          column.entries
            .slice(lo, hi + 1)
            .filter(isGridEntrySelectable)
            .map((e) => e.path),
        );
        applyColumnFocus(entry.path, next, false);
        return;
      }
    }
    focusEntry(entry.path);
  }

  // Plain single focus: select the entry when this picker mode allows it.
  // `null` clears the focus back to the current folder.
  function focusEntry(path: string | null): void {
    if (!path) {
      applyColumnFocus(null, new Set());
      return;
    }
    const entry = getEntry(path);
    const pickable = entry ? isGridEntrySelectable(entry) : true;
    const next = columnPlainClick(
      entry ? { type: entry.type } : null,
      pickable,
      path,
      selectionSet,
    );
    if (!next) return;
    applyColumnFocus(next.focus, new Set(next.selection));
  }

  function applyColumnFocus(path: string | null, next: Set<string>, moveAnchor = true): void {
    if (moveAnchor) _anchor = path;
    selectionSet = next;
    focus.set(path);
    notifySelection();
    void syncColumns();
  }

  // ←/→ move between columns, ↑/↓ within the focused column.
  function handleColumnKey(e: IconGridKeyInput): boolean {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    const f = focus.get();
    const index = f ? columns.findIndex((c) => c.path === parentOf(f)) : -1;
    const column = index >= 0 ? columns[index] : columns[0];
    if (!column) return false;
    const move = (target: FolderColumn, path: string | undefined) => {
      if (!path) return;
      focusEntry(path);
      const row = target.rows.get(path);
      if (row?.lifecycle === "mounted") row.scrollIntoView("nearest");
    };
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const at = f ? column.entries.findIndex((entry) => entry.path === f) : -1;
      const step = e.key === "ArrowDown" ? 1 : -1;
      const to = columnArrowIndex(
        column.entries.map((entry) => ({
          type: entry.type,
          selectable: isGridEntrySelectable(entry),
        })),
        at,
        step,
      );
      if (to !== null) move(column, column.entries[to]?.path);
      return true;
    }
    const firstLandable = (target: FolderColumn) => {
      const to = columnArrowIndex(
        target.entries.map((entry) => ({
          type: entry.type,
          selectable: isGridEntrySelectable(entry),
        })),
        -1,
        1,
      );
      return to === null ? undefined : target.entries[to]?.path;
    };
    if (e.key === "ArrowRight") {
      if (!f) {
        move(column, firstLandable(column));
        return true;
      }
      const drilled = columns[index + 1];
      if (drilled && drilled.path === f) move(drilled, firstLandable(drilled));
      return true;
    }
    if (e.key === "ArrowLeft") {
      if (index > 0) move(columns[index - 1], column.path);
      return true;
    }
    return false;
  }

  function getEntry(path: string): FolderEntry | undefined {
    for (const column of columns) {
      const entry = column.entries.find((e) => e.path === path);
      if (entry) return entry;
    }
    return lastEntries.find((e) => e.path === path);
  }

  function browsedFolder(): string {
    if (!showingColumns()) return currentPath;
    const f = focus.get();
    const entry = f ? getEntry(f) : undefined;
    return columnSaveFolder(currentPath, f, entry?.type === "folder");
  }

  // The surrounding window/dialog routes finite key values here; IconGrid
  // owns the spatial navigation algorithm and emits the resulting ids.
  function handleArrowKey(e: IconGridKeyInput): boolean {
    if (showingColumns()) return handleColumnKey(e);
    return iconGrid?.handleKey(e) ?? false;
  }

  function setViewMode(next: string) {
    if (next !== "icons" && next !== "list" && next !== "columns") return;
    if (next === mode) return;
    // Column view can select a file in a drilled column. List and icon views
    // only show the current folder, so a selection that isn't in that listing
    // would stay in getSelection() with no row — Quick Look opens it, Enter
    // cannot resolve it.
    if ((next === "icons" || next === "list") && showingColumns()) {
      const listing = columns[0]?.entries.length ? columns[0].entries : lastEntries;
      if (listing.length) {
        const kept = selectionShownInListing(
          selectionSet,
          listing.map((entry) => entry.path),
        );
        if (kept.length !== selectionSet.size) {
          selectionSet = new Set(kept);
          if (_anchor && !selectionSet.has(_anchor)) _anchor = kept[0] ?? null;
          notifySelection();
        }
      }
    }
    mode = next;
    focus.set(deepestUnder(selectionSet));
    render();
  }

  function navigate(path: string) {
    currentPath = path;
    selectionSet.clear();
    _anchor = null;
    focus.set(null);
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
    focus.set(deepestUnder(selectionSet));
    notifySelection();
    render();
  }

  // Swap the entries override (array of VFS entries) and re-render. Pass
  // null to revert to the path-based listing. Used by Filer's Find to flip
  // the view between recursive search results and the live folder.
  function setEntries(next: unknown[] | null) {
    // Reverting to the folder when it already shows the folder changes
    // nothing — and must keep the selection: Filer's find settles this way
    // as a window opens, which deselected the file a `file:` link revealed.
    if (next === null && entriesOverride === null) return;
    entriesOverride = Array.isArray(next) ? (next as FolderEntry[]) : null;
    selectionSet.clear();
    _anchor = null;
    focus.set(null);
    notifySelection();
    render();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    renderGeneration += 1;
    iconGrid = null;
    resetColumns();
    body = null;
    // The window/dialog renderer may already have disposed the owned widget
    // tree before the caller's async cleanup resumes. Widget disposal is
    // deliberately idempotent; mutating children first is not.
    root.dispose();
  }

  render();
  return {
    mountInto(host: FolderViewHost) {
      host.child(root);
    },
    refresh,
    currentPath: () => currentPath,
    navigate,
    setViewMode,
    getSelection,
    setSelection,
    setEntries,
    getEntry,
    browsedFolder,
    handleArrowKey,
    listHasFocus: () => listFocused,
    destroy,
  };
}
