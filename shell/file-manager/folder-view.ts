import { isAliasEntry } from "../../sdk/system/files/internal/alias-entry.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { effect, untrack } from "../../sdk/std/signal.ts";
import { hiddenFilesShown, shownEntries } from "../../sdk/system/files/hidden.ts";
import { isMobile, isTouch } from "../../sdk/system/environment.ts";
import { notify } from "../../sdk/system/notify.ts";
import { commitFileTileRename, fileTileWidth, makeFileTile } from "../../sdk/gui/desktop.ts";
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
//     path:            folder('home'),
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
// (`path`); the path field and places tree already cover its ancestors. A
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
  isWritablePath,
  isSharedPath,
  isUserReadOnly,
  watch as vfsWatch,
  type FileWatch,
} from "../../sdk/system/files.ts";
import { listForView } from "../../sdk/system/files/internal/files-binding.ts";
import { glyphForEntry, type GlyphSpec } from "../../sdk/system/icons.ts";
import { upgradeGlyph, type ThumbnailEntry } from "../../sdk/system/icons/internal/thumbnails.ts";
import { flagLog } from "../../sdk/platform/perf-debug.ts";
// IconGrid owns tile selection, marquee, context projection, and spatial
// keyboard navigation. Folder View routes finite key values into the current
// grid and receives selected path ids back.
import {
  getSyncStatus,
  subscribeSyncStatus,
  type PathSyncState,
} from "../../sdk/system/sync/internal/status.ts";
import { dropKeys, dropOnFolder } from "./drop-action.ts";
import { importExternalDropFilesInto } from "./external-drop.ts";
import { failureText } from "./file-operations.ts";
import { prepareFileDragSnapshot } from "../../sdk/system/files/internal/file-transfer.ts";
import {
  mayRename,
  openIconMenu,
  openFolderMenu,
  renameEntry,
  type EditName,
} from "./icon-menu.ts";
import type { DialogParent } from "../../sdk/system/dialog.ts";
import { dropOpener } from "./droplets.ts";
import {
  Box,
  DataTable,
  Icon,
  IconGrid,
  dangerColor,
  foregroundColor,
  signal,
  type FileTile,
  type FileTileSync,
  type IconGridFileTileOptions,
  type IconGridKeyInput,
  type Widget,
  Text,
  ColumnBrowser,
  type ColumnBrowserItem,
  type ListViewRow,
} from "../../sdk/gui/toolkit.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { itemAt } from "../../sdk/std/array.ts";
import {
  connect as connectNeighbor,
  hostAt,
  mountVolume as mountNeighborVolume,
  volumeAt,
} from "../../sdk/system/neighbors/internal/service.ts";
import { neighborPanelSpec, neighborStatePanel, volumePanelSpec } from "./neighbor-state-panel.ts";
import { dateTimeText } from "../../sdk/system/time-format.ts";
import { inTurns } from "../in-turns.ts";

interface FolderViewHost {
  child: (widget: Widget) => unknown;
}

export interface FolderViewHandle {
  mountInto: (host: FolderViewHost) => void;
  refresh: () => void;
  currentPath: () => string;
  navigate: (path: string) => void;
  setViewMode: (mode: string) => void;
  /** The files that can be picked from now on (`fileAccept`). */
  setFileAccept: (accept: string | undefined) => void;
  /** The icon view's picture size, in pixels (glyphs and thumbnails). */
  setIconSize: (px: number) => void;
  getSelection: () => Set<string>;
  setSelection: (paths: Set<string> | Iterable<string>) => void;
  /** The rendered entry for `path` (any column / the current listing). */
  getEntry: (path: string) => FolderEntry | undefined;
  /** Gives an entry's better glyphs as they come, for a box of `size` pixels:
   *  its detected type's, then its picture. None once `signal` ends. */
  upgradeGlyph: (
    entry: ThumbnailEntry,
    size: number,
    apply: (spec: GlyphSpec) => void,
    signal: AbortSignal,
  ) => void;
  /** The folder a save should land in. In column mode that is the focused
   *  folder (or a focused file's parent), which is known before the drilled
   *  column's listing returns. Otherwise the navigated folder. */
  browsedFolder: () => string;
  handleArrowKey: (e: IconGridKeyInput) => boolean;
  /** Opens an entry as a double-click does (a neighbor host connects, an
   *  unmounted volume mounts, then the caller's onOpen runs): for a
   *  consumer's own Enter key. */
  open: (entry: FolderEntry) => void;
  /** Whether one file is selected whose name may be changed. */
  canRename: () => boolean;
  /** Edits the selected file's name in place. */
  renameSelected: () => void;
  /** Whether the list view's table holds the keyboard focus. */
  listHasFocus: () => boolean;
  destroy: () => void;
}

// The slice of a VFS entry this view reads — structural, since entries
// arrive both from listForView (FileEntry) and from a caller-supplied override
// (a caller's own entries), and only these fields are ever touched here.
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

// One Miller column: a folder's listing, as the ColumnBrowser shows it.
interface FolderColumn {
  path: string;
  entries: FolderEntry[];
  /** What the browser was given for this listing: one for each of `entries`. A
   *  file that is as it was has the same one, and with it its row. */
  items: readonly ColumnBrowserItem[];
  labels: Map<string, IconGridLabel>;
  err: Error | null;
  /** The run of `syncColumns` that listed it: a later one says more. */
  generation: number;
}

interface ColumnListing {
  path: string;
  entries: FolderEntry[];
  err: Error | null;
  /** The run that listed it; null when it is what the column shows already. */
  generation: number | null;
}

type ColumnSeed = Omit<ColumnListing, "generation">;

const COLUMN_WIDTH = 200;
/** The icon view's picture size unless a caller chooses one. */
export const DEFAULT_ICON_SIZE = 24;

function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

/** Whether two listings say the same of a file. */
function sameEntry(a: FolderEntry, b: FolderEntry): boolean {
  if (a === b) return true;
  const one = a as unknown as Record<string, unknown>;
  const other = b as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(one), ...Object.keys(other)])].every((key) => {
    const x = one[key];
    const y = other[key];
    return (
      x === y ||
      (typeof x === "object" && typeof y === "object" && JSON.stringify(x) === JSON.stringify(y))
    );
  });
}
const sameEntries = (a: readonly FolderEntry[], b: readonly FolderEntry[]) =>
  a.length === b.length &&
  a.every((entry, index) => {
    const other = b[index];
    return other !== undefined && sameEntry(entry, other);
  });

/** How long a folder may take to open before the view says so, and before it
 *  says that it is taking long. */
const OPENING_MS = 1000;
const LONG_MS = 10_000;

/** What stands where a folder's files would. */
const notListed = (path: string, error: unknown): string =>
  `Can’t open “${path === "/" ? "Yore Computer" : path.slice(path.lastIndexOf("/") + 1)}”: ${failureText(error)}`;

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

/** A neighbor's volume that is not mounted: drawn dimmed, and opening it
 *  mounts it. Read from the record (`volume`, `mounted`), never from depth. */
function unmountedVolume(entry: FolderEntry): boolean {
  return entry.volume === true && entry.mounted === false;
}

/** A read-only volume wears a lock in its corner. */
function volumeGlyph(entry: FolderEntry, glyph: GlyphSpec | null): GlyphSpec | null {
  if (entry.volume !== true || entry.readOnly !== true || glyph === null) return glyph;
  return typeof glyph === "string" ? { base: glyph, overlay: "px-lock" } : glyph;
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
function tileSync(state: PathSyncState): FileTileSync {
  return state === "syncing-up" ? "up" : state === "syncing-down" ? "down" : null;
}

function isActivelySyncing(state: PathSyncState): boolean {
  return state === "syncing-up" || state === "syncing-down";
}

function syncTooltipFor(state: PathSyncState): string {
  if (state === "syncing-up") return "Uploading…";
  if (state === "syncing-down") return "Downloading…";
  if (state === "synced") return "Synced";
  return "";
}

/** Add a quiet checkmark corner overlay when a synced entry is idle and up to date. */
export function applySyncGlyph(glyph: GlyphSpec | null, state: PathSyncState): GlyphSpec | null {
  if (state !== "synced" || glyph === null) return glyph;
  if (typeof glyph === "string") return { base: glyph, overlay: "px-check" };
  if (!glyph.overlay) {
    return { ...glyph, overlay: "px-check" };
  }
  return glyph;
}

function kindLabel(entry: { type: string; target?: unknown }) {
  if (entry.type === "shortcut") return "Shortcut";
  if (isAliasEntry(entry)) return "Alias";
  if (entry.type === "folder") return "Folder";
  return entry.type || "File";
}

function formatBytes(n: number) {
  if (!n) return "0 B";
  if (n < 1024) return String(n) + " B";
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
  onOpen?: (entry: FolderEntry) => unknown;
  onSelectionChange?: (paths: Set<string>) => void;
  onListChange?: (entries: FolderEntry[]) => void;
  entries?: unknown[] | null;
  /** Focus the list view's table once it is built: the view it replaces
   *  held the keys (Filer opening a folder from the keyboard). */
  focusList?: boolean;
  /** The icon view's picture size in pixels (24 by default). Thumbnails
   *  are drawn for it. */
  iconSize?: number;
  /** The window this folder is shown in. Forwarded to the icon menu so its
   *  dialogs (delete confirm, version history) open as sheets on that window
   *  instead of desktop-wide modals. The desktop passes nothing. */
  parent?: DialogParent;
  /** The same, read when needed: the file picker's own dialog window, which
   *  exists only once the picker is open. */
  dialogParent?: () => DialogParent;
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
  let iconSize = opts.iconSize ?? DEFAULT_ICON_SIZE;
  const openEntry = opts.onOpen || (() => {});
  const sheetParent = (): DialogParent => opts.dialogParent?.() ?? opts.parent ?? null;
  // Opening a neighbor host (double-click, Enter, the menu's Open) is the
  // explicit action that connects to it; listing, column drills and
  // refreshes never do. The view re-renders when the connect settles, so the
  // "Connecting…" panel gives way to the host's folder (the picker has no
  // folder watch of its own to do it).
  const onOpen = (entry: FolderEntry): unknown => {
    const host = hostAt(entry.path);
    if (host && host.path === entry.path && host.state !== "connected") {
      if (host.state !== "connecting") connectAndRender(entry.path);
    } else if (host && entry.volume === true) {
      // Opening a volume mounts it (asking for its password if it has one),
      // then goes in. One already mounted (a program's, say) costs no
      // request, but the open adds the user's hold, so the program letting
      // go later does not unmount it under this window.
      void mountNeighborVolume(entry.path, { parent: sheetParent() }).then((result) => {
        if (destroyed) return;
        if ("ok" in result) openEntry(entry);
        else if ("error" in result) void showMountError(entry, result.error);
        else render();
      });
      return;
    }
    return openEntry(entry);
  };

  // A single click in column view drills, and drilling into a host or a
  // share is opening it (Finder connects a server the same way): connect or
  // mount, then re-list the columns once it answers.
  function openForDrill(entry: FolderEntry) {
    const host = hostAt(entry.path);
    if (!host) return;
    const opening =
      host.path === entry.path
        ? host.state !== "connected" && host.state !== "connecting"
        : entry.volume === true;
    if (!opening) return;
    const run =
      host.path === entry.path
        ? connectNeighbor(entry.path, { parent: sheetParent() })
        : mountNeighborVolume(entry.path, { parent: sheetParent() });
    dispatchFolderAction(() =>
      run.then(() => {
        if (!destroyed && showingColumns()) render();
      }),
    );
  }

  function connectAndRender(path: string) {
    dispatchFolderAction(() =>
      connectNeighbor(path, { parent: sheetParent() }).then(() => {
        if (!destroyed && (currentPath === path || isUnder(currentPath, path))) render();
      }),
    );
  }

  async function showMountError(entry: FolderEntry, error: string) {
    const { alertDialog } = await import("../../sdk/system/dialog.ts");
    await alertDialog(`“${entry.name ?? entry.path}” couldn’t be opened. ${error}`, {
      parent: sheetParent(),
    });
  }
  const onSelectionChange = opts.onSelectionChange || (() => {});
  // Called after each listing fetch+sort with the entries — lets a
  // consumer drive its own status bar without re-fetching the directory.
  const onListChange = opts.onListChange || (() => {});
  // Explicit entries override — when non-null, render these instead of
  // calling listForView(currentPath).
  const entriesOverride: FolderEntry[] | null = Array.isArray(opts.entries)
    ? (opts.entries as FolderEntry[])
    : null;

  const root = new Box().flexCol().grow().minH(0);
  function dispatchFolderAction(run: () => unknown): unknown {
    const owner = mountedEnvironmentOf(root);
    const completion = run();
    if (completion instanceof Promise) {
      const pending: Promise<unknown> = completion;
      if (owner) owner.retirement.own(pending);
      else
        void pending.then(undefined, (error: unknown) => {
          try {
            console.error("[folder-view] action failed:", error);
          } catch {
            /* diagnostic sink */
          }
        });
    }
    return completion;
  }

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
  /** The folder and mode `body` shows. */
  let bodyShows = "";
  /** Shows another listing of the same folder in the grid or table that is there,
   *  which keeps its place and what is typed or picked. */
  let update: ((entries: FolderEntry[]) => void) | null = null;
  /** `body` was built for something else than is asked for since: another size of
   *  the icons, another choice of files. */
  let isOutdated = false;
  let renderGeneration = 0;
  /** The last that was drawn anew for another folder, mode or choice, and the
   *  last that is shown. A listing that a later one overtook is still shown,
   *  or a slow folder that keeps changing never would be. */
  let fullGeneration = 0;
  let shownGeneration = 0;
  const isPassed = (generation: number): boolean =>
    destroyed || generation < fullGeneration || generation < shownGeneration;
  let endOpening = () => {};
  root.own(() => {
    endOpening();
  });
  let destroyed = false;
  // The latest current-folder listing (every mode) — getEntry()'s fallback.
  let lastEntries: FolderEntry[] = [];

  // Column mode. The strip survives refresh() so each column keeps its
  // scroll position; `columns` is the rendered stack, left to right.
  // `focus` is the last-clicked entry (it may be unselectable — a folder in
  // a file-only picker); the browser's marks follow it and the selection
  // (syncColumnMarks), so rows are highlighted without being rebuilt.
  let columnStrip: ColumnBrowser | null = null;
  let columns: FolderColumn[] = [];
  // Columns already made drop targets (the browser keeps a column's widget
  // while its folder stays in the stack).
  const dropTargets = new WeakSet<Widget>();
  let columnGeneration = 0;
  /** The last run of `syncColumns` that is shown. As with a folder's own files,
   *  one that a later run overtook is still shown. */
  let shownColumns = 0;
  /** The last run that lists every column again, while that is not shown. */
  let relisting: number | null = null;
  const focus = signal<string | null>(deepestUnder(selectionSet));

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
    relisting = null;
    columnStrip = null;
    columns = [];
  }

  /** The folders shown now, each watched while it is. */
  const watches = new Map<string, FileWatch>();
  function watchShown(path: string): void {
    if (destroyed || entriesOverride || watches.has(path)) return;
    watches.set(path, vfsWatch(path, refresh, { itemsOnly: true }));
  }
  function watchOnly(paths: readonly string[]): void {
    for (const [path, watch] of watches)
      if (!paths.includes(path)) {
        watches.delete(path);
        watch.cancel();
      }
  }

  /** What the user is doing with a file here that a new listing would take from
   *  their hands: editing its name, dragging it. */
  const holds = new Set<symbol>();
  let isBehind = false;
  function hold(): () => void {
    const held = Symbol();
    holds.add(held);
    return () => {
      if (!holds.delete(held) || holds.size || !isBehind) return;
      isBehind = false;
      refresh();
    };
  }

  /** Lists the folder again, and shows what is not as it was. */
  const refresh = inTurns(async () => {
    if (holds.size) isBehind = true;
    else await draw(true);
  });

  // Fire-and-forget — handle errors locally so callers stay sync.
  function render() {
    void draw(false);
  }

  async function draw(isAgain: boolean): Promise<void> {
    if (destroyed) return;
    const generation = ++renderGeneration;
    if (!isAgain) {
      isOutdated = true;
      fullGeneration = generation;
    }
    await doRender(generation, isAgain).catch((err: unknown) => {
      if (isPassed(generation)) return;
      console.error("[folder-view] render:", err);
      clearBody();
      body = new Text()
        .style("inline")
        .p(12)
        .foreground(dangerColor())
        .uiFont()
        .selectable()
        .text(
          "Render failed: " +
            String(
              err !== null &&
                (typeof err === "object" || typeof err === "function") &&
                "message" in err
                ? err.message || err
                : err,
            ),
        );
      root.replaceChildren([body]);
    });
  }

  // Column mode needs a real folder: a caller's own entries (entriesOverride) don't
  // share a parent, so they fall back to the list table.
  function showingColumns() {
    return mode === "columns" && !entriesOverride;
  }

  async function listFolderEntries(path: string): Promise<FolderEntry[]> {
    const entries = shownEntries((await listForView(path)) as unknown as FolderEntry[]);
    // Neighbors is a sibling of Yore Computer in the places sidebar.
    return path === "/" ? entries.filter((entry) => entry.path !== "/Neighbors") : entries;
  }

  /** Until the end it returns: says where the files would be that the folder is
   *  not listed yet, once that takes a while. */
  function sayOpening(): () => void {
    const name =
      currentPath === "/" ? "Yore Computer" : currentPath.slice(currentPath.lastIndexOf("/") + 1);
    const note = new Text().uiFont().foreground(foregroundColor(0.6)).textAlign("center").p(24);
    const opening = setTimeout(() => {
      root.replaceChildren([note.text(`Opening “${name}”…`)]);
    }, OPENING_MS);
    const silent = setTimeout(() => {
      note.text(`“${name}” is taking a long time to open.`);
    }, LONG_MS);
    return () => {
      clearTimeout(opening);
      clearTimeout(silent);
      note.dispose();
    };
  }

  function clearBody(): void {
    refocusList ||= listFocused;
    iconGrid = null;
    listGrid = null;
    update = null;
    isOutdated = false;
    resetColumns();
    holds.clear();
    isBehind = false;
    body?.dispose();
    body = null;
    root.clearChildren();
  }

  async function doRender(generation: number, isAgain: boolean) {
    // A column strip is re-listed in place only while it still shows this
    // folder. A path change rebuilds it so the previous folder's rows are
    // gone before the new listing returns.
    const keepStrip =
      showingColumns() &&
      columnStrip !== null &&
      body === columnStrip &&
      columnStripReusable(columns[0]?.path ?? null, currentPath);
    // The same folder stays as it is until it is listed anew: it does not
    // blink, and what is let go on it meanwhile has where to go.
    const shows = `${mode} ${currentPath}`;
    if (!keepStrip && (shows !== bodyShows || showingColumns())) clearBody();
    bodyShows = shows;
    let entries: FolderEntry[] = [];
    let listErr: Error | null = null;
    if (entriesOverride) {
      // Caller-supplied entries. Sort is still
      // applied so folders cluster at the top — matches the listing path.
      entries = entriesOverride;
    } else {
      endOpening();
      if (!body) endOpening = sayOpening();
      const ended = endOpening;
      watchShown(currentPath);
      try {
        entries = await listFolderEntries(currentPath);
      } catch (e) {
        listErr = e as Error;
      }
      ended();
    }
    if (isPassed(generation)) return;
    shownGeneration = generation;
    endOpening();
    if (!showingColumns()) watchOnly([currentPath]);
    entries = sortEntries(entries);
    const inPlace = isOutdated || listErr ? null : update;
    // (A neighbor's may have gone away: its folder says that, not its files.)
    if (inPlace && sameEntries(entries, lastEntries) && !hostAt(currentPath)) return;
    // (What was begun with a file while the folder was listed.)
    if (isAgain && holds.size) {
      isBehind = true;
      return;
    }
    const gone = new Set(lastEntries.map(({ path }) => path));
    for (const { path } of entries) gone.delete(path);
    lastEntries = entries;
    onListChange(entries);
    if (isPassed(generation)) return;
    // A neighbor host with nothing to list says why instead of showing an
    // empty folder: read after the listing, which is what sets an always-
    // usable host's "could not be reached".
    const panel = entriesOverride ? null : neighborPanel(entries.length === 0 && !listErr);
    if (panel) {
      clearBody();
      body = panel;
      root.replaceChildren([body]);
      return;
    }
    if (showingColumns()) {
      if (!columnStrip) {
        columnStrip = buildColumnStrip();
        body = columnStrip;
        root.replaceChildren([body]);
      }
      await syncColumns({ path: currentPath, entries, err: listErr });
      return;
    }
    if (inPlace) {
      inPlace(entries);
      const kept = [...selectionSet].filter((path) => !gone.has(path));
      if (kept.length < selectionSet.size) {
        selectionSet = new Set(kept);
        notifySelection();
      }
      return;
    }
    clearBody();
    if (listErr) {
      body = buildErrorBody(listErr);
    } else if (mode === "list" || mode === "columns") {
      body = buildListBody(entries);
    } else {
      body = buildIconBody(entries);
    }
    root.replaceChildren([body]);
    focusRebuiltList();
  }

  // The state panel for the current folder when it is a neighbor host's own
  // folder that is not connected, or connected with nothing in it; null to
  // show the listing.
  function neighborPanel(empty: boolean): Widget | null {
    const host = hostAt(currentPath);
    if (!host) return null;
    // A host that is not connected explains itself wherever you are in it
    // (a path opened from recents or a link lands here, not on an empty
    // folder); a connected one only at its own folder, when it is empty.
    if (host.path === currentPath || host.state !== "connected") {
      const spec = neighborPanelSpec(host, {
        empty: empty && host.path === currentPath,
        connect: () => {
          connectAndRender(host.path);
          // Show "Connecting…" at once, then the outcome.
          render();
        },
      });
      return spec ? neighborStatePanel(host, spec) : null;
    }
    const volume = volumeAt(currentPath);
    if (!volume || volume.mounted) return null;
    const volumePath = host.path + "/" + volume.name;
    const spec = volumePanelSpec(host, volume, {
      mount: () => {
        void mountNeighborVolume(volumePath, { parent: sheetParent() }).then(() => {
          if (!destroyed && (currentPath === volumePath || isUnder(currentPath, volumePath)))
            render();
        });
      },
    });
    return neighborStatePanel({ ...host, icon: "px-hdd" }, spec);
  }

  function focusRebuiltList() {
    if (refocusList) listGrid?.focus(true);
    refocusList = false;
  }

  /** Edits the name the current mode draws for a path. */
  let startRename: (
    path: string,
    onCommit: Parameters<EditName>[0],
    options: { readonly folder: boolean },
  ) => Promise<unknown> | undefined = () => undefined;
  const editName =
    (path: string): EditName =>
    (onCommit) => {
      const entry = getEntry(path);
      const chosen = selectionSet;
      // (One named from its menu is selected then, unless the user chose
      // another meanwhile.)
      const isAlone = entry && !chosen.has(path) && isGridEntrySelectable(entry);
      const commit = async (name: string) => {
        await onCommit(name);
        followRename(path, name, isAlone && selectionSet === chosen);
      };
      dispatchFolderAction(async () => {
        const release = hold();
        try {
          await startRename(path, commit, { folder: entry?.type === "folder" });
        } finally {
          release();
        }
      });
    };

  /** What was selected stays selected under its new name. */
  function followRename(from: string, name: string, isAlone = false): void {
    const to = joinPath(parentOf(from), name);
    const now = (path: string) =>
      path === from || isUnder(path, from) ? to + path.slice(from.length) : path;
    const focused = isAlone ? to : focus.get();
    const next = isAlone ? [to] : [...selectionSet].map(now);
    if (focused !== null) focus.set(now(focused));
    if (_anchor !== null) _anchor = now(_anchor);
    selectionSet = new Set(next);
    notifySelection();
    void syncColumns();
  }

  /** The one selected entry, when its name may be changed. */
  function renamable() {
    const [path, another] = selectionSet;
    const entry = path && !another && !readOnly ? getEntry(path) : undefined;
    const record = entry && menuEntry(entry);
    return record && mayRename(record) ? record : null;
  }
  function renameSelected() {
    const entry = renamable();
    if (entry) renameEntry(entry, editName(entry.path));
  }

  function notifySelection() {
    syncColumnMarks();
    onSelectionChange(new Set(selectionSet));
  }

  /** Why the folder's files are not shown. */
  function buildErrorBody(error: Error): Box {
    const path = currentPath;
    return new Box()
      .flexCol()
      .grow()
      .minH(0)
      .child(
        new Text(notListed(path, error))
          .p(12)
          .foreground(dangerColor())
          .uiFont()
          .selectable()
          .normalWhitespace(),
      )
      .onRightClick(({ x, y }) => {
        openFolderMenu(x, y, path, { onRefresh: refresh, parent: sheetParent() });
        return { type: "consume" };
      });
  }

  function buildIconBody(entries: FolderEntry[]) {
    const grid = new IconGrid().tileWidth(fileTileWidth(iconSize));
    iconGrid = grid;
    const tileIconSize = iconSize;

    // Drop-into-folder targets the *current* folder — for search results
    // (entriesOverride) the visible entries don't share a parent, so the
    // grid background isn't a meaningful drop target.
    const folderWritable =
      !entriesOverride && isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;
    if (folderWritable) configureFolderDropTarget(grid, currentPath);

    const tiles = new Map<string, FileTile>();
    let activeSyncListeners = 0;
    let entriesByPath = new Map<string, FolderEntry>();
    grid.onTileNeeded((id, tile) => {
      const entry = entriesByPath.get(id);
      if (entry) configureGridTile(entry, tile, grid);
    });
    interface TileItem extends IconGridFileTileOptions {
      /** The best picture there is of it so far; undefined before it was drawn. */
      glyph: GlyphSpec | null | undefined;
    }
    let items = new Map<string, TileItem>();
    const itemOf = (entry: FolderEntry): TileItem => ({
      id: entry.path,
      selected: selectionSet.has(entry.path),
      selectable: isGridEntrySelectable(entry),
      dimmed: entry.type !== "folder" && !isGridEntrySelectable(entry),
      title: (entry.label || entry.name) as string,
      isAlias: isAliasEntry(entry),
      isShared: entry.type === "folder" && isSharedPath(entry.path),
      glyph: undefined,
    });
    /** Asks for a better picture than the one of its kind. */
    const askPicture = (item: TileItem, entry: FolderEntry, signal: AbortSignal) => {
      upgradeGlyph(
        entry,
        (spec) => {
          if (items.get(item.id) !== item) return;
          item.glyph = spec;
          tiles.get(item.id)?.spec(applySyncGlyph(spec, getSyncStatus(item.id)));
        },
        { thumbnail: tileIconSize + 4, signal },
      );
    };
    const drawTile = (item: TileItem): Widget => {
      const { id } = item;
      const entry = entriesByPath.get(id);
      if (!entry) throw new Error(`Missing folder tile entry: ${id}`);
      if (item.glyph === undefined) item.glyph = volumeGlyph(entry, glyphForEntry(entry));
      const initialSync = getSyncStatus(id);
      const tile = makeFileTile(item.title, applySyncGlyph(item.glyph, initialSync), {
        ...item,
        syncing: tileSync(initialSync),
      }).iconSize(tileIconSize);
      if (initialSync === "synced") tile.tooltip("Synced");
      tiles.set(id, tile);
      tile.own(() => {
        if (tiles.get(id) === tile) tiles.delete(id);
      });
      const unsubscribe = subscribeSyncStatus((path, state) => {
        if (path !== id) return;
        tile.syncing(tileSync(state));
        tile.spec(applySyncGlyph(item.glyph ?? null, state));
        if (state === "synced") tile.tooltip("Synced");
        else if (state === "idle") tile.tooltip("");
      });
      activeSyncListeners++;
      flagLog(
        "yore.collections.itemDebug",
        "collections-items",
        "Filer sync listeners",
        activeSyncListeners,
      );
      tile.own(() => {
        unsubscribe();
        activeSyncListeners--;
        flagLog(
          "yore.collections.itemDebug",
          "collections-items",
          "Filer sync listeners",
          activeSyncListeners,
        );
      });
      // A tile scrolled away stops waiting; one that comes back asks again,
      // unless it has its picture.
      if (!item.glyph || typeof item.glyph === "string" || !item.glyph.pixels) {
        const thumbnail = new AbortController();
        tile.own(() => {
          thumbnail.abort();
        });
        askPicture(item, entry, thumbnail.signal);
      }
      return tile;
    };
    /** What a tile shows of a file but its picture. */
    const looks = (entry: FolderEntry) =>
      JSON.stringify([
        { ...itemOf(entry), selected: false },
        entry.type,
        unmountedVolume(entry),
        entry.volume === true && entry.readOnly === true,
        volumeGlyph(entry, glyphForEntry(entry)),
      ]);
    const showIcons = (next: FolderEntry[]) => {
      const was = entriesByPath;
      const had = items;
      entriesByPath = new Map(next.map((entry) => [entry.path, entry]));
      // A file that grows is the same tile, which may have another picture.
      const before = [...was.values()];
      if (
        before.length === next.length &&
        next.every((entry, index) => {
          const old = before[index];
          return old !== undefined && looks(old) === looks(entry);
        })
      ) {
        for (const entry of next) {
          const old = was.get(entry.path);
          const item = items.get(entry.path);
          if (!item || (old && sameEntry(old, entry))) continue;
          item.glyph = volumeGlyph(entry, glyphForEntry(entry));
          const tile = tiles.get(entry.path);
          if (!tile) continue;
          const asking = new AbortController();
          tile.own(() => {
            asking.abort();
          });
          askPicture(item, entry, asking.signal);
        }
        return;
      }
      items = new Map(
        next.map((entry) => {
          const item = itemOf(entry);
          const before = was.get(entry.path);
          if (before && sameEntry(before, entry)) item.glyph = had.get(entry.path)?.glyph;
          return [entry.path, item];
        }),
      );
      grid.data([...items.values()], (_id, item) => drawTile(item));
    };
    showIcons(entries);
    update = showIcons;

    startRename = (path, onCommit, options) => {
      const tile = grid.revealTile(path) ? tiles.get(path) : undefined;
      return tile && commitFileTileRename(tile, onCommit, options);
    };
    grid.onOpen((path) => {
      const entry = entriesByPath.get(path);
      if (entry)
        dispatchFolderAction(() => {
          return onOpen(entry);
        });
    });
    grid.onTileContextMenu(({ id, x, y }) => {
      const entry = entriesByPath.get(id);
      if (!entry) return;
      const menuRecord = menuEntry(entry);
      dispatchFolderAction(() => {
        return openIconMenu(x, y, menuRecord, {
          onOpen: () =>
            dispatchFolderAction(() => {
              return onOpen(menuRecord);
            }),
          onRename: editName(id),
          parent: sheetParent(),
        });
      });
    });
    grid.onSelectionChange(syncSelectionFromGrid);

    grid.onEmptyContextMenu((event) => {
      openFolderMenu(event.x, event.y, currentPath, {
        onRefresh: () => {
          refresh();
        },
        parent: sheetParent(),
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

  let fileAccept = opts.fileAccept;
  function setFileAccept(next: string | undefined): void {
    if (next === fileAccept) return;
    fileAccept = next;
    setSelection([]);
  }

  function isGridEntrySelectable(entry: FolderEntry): boolean {
    if (entry.type === "folder") return acceptFolders;
    return (
      (!selectableTypes || selectableTypes.includes(entry.type)) &&
      acceptsFile(
        fileAccept,
        entry.name || entry.path.slice(entry.path.lastIndexOf("/") + 1),
        typeof entry.mime === "string" ? entry.mime : undefined,
      )
    );
  }

  function configureGridTile(entry: FolderEntry, tile: Widget, grid: IconGrid): void {
    // Dimmed, not disabled: opening it is how it mounts.
    if (unmountedVolume(entry)) tile.opacity(0.5).tooltip("Not mounted. Double-click to mount it.");
    else if (entry.volume === true && entry.readOnly === true) tile.tooltip("Read only");
    // Real touch devices already get single-tap open via IconGrid; in mobile
    // layout mode with a mouse (?mobile=1), mirror single-tap open/drill-in so
    // phone users never have to double-click.
    if (isMobile()) {
      tile.onClick((event) => {
        if (
          event.pointerType === "touch" ||
          event.clickCount !== 1 ||
          event.modifiers.shift ||
          event.modifiers.ctrl ||
          event.modifiers.meta
        ) {
          return;
        }
        if (entry.type === "folder" || (!opts.dialogParent && isGridEntrySelectable(entry))) {
          dispatchFolderAction(() => onOpen(entry));
        }
      });
    }
    let draggingPaths: readonly string[] = [];
    let releaseHold: (() => void) | null = null;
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
          `Couldn’t drag out these files: ${error instanceof Error ? error.message : String(error)}`,
        ),
      onStart: (paths) => {
        draggingPaths = paths;
        const releaseTile = grid.holdTile(entry.path);
        const releaseList = hold();
        releaseHold = () => {
          releaseTile();
          releaseList();
        };
        for (const p of paths) {
          const widget = grid.visibleTileWidget(p);
          if (!widget) continue;
          priorOpacity.set(p, widgetKernel(widget).state.paint.opacity);
          widget.opacity(0.5);
        }
      },
      onEnd: () => {
        for (const path of draggingPaths) {
          const tile = grid.visibleTileWidget(path);
          if (tile) widgetKernel(tile).paint({ opacity: priorOpacity.get(path) });
        }
        priorOpacity.clear();
        draggingPaths = [];
        releaseHold?.();
        releaseHold = null;
      },
    });
    tile.own(() => releaseHold?.());

    const targetPath =
      entry.type === "folder" &&
      isWritablePath(entry.path) &&
      !isUserReadOnly(entry.path) &&
      !readOnly
        ? entry.path
        : null;
    if (targetPath) {
      widgetKernel(tile).fileDropTarget({
        into: targetPath,
        accepts: (paths) => paths.every((path) => path !== entry.path),
        onDrop: async (srcPaths, point) => {
          for (const sp of srcPaths) await dropOnFolder(sp, targetPath, dropKeys(point));
        },
        onExternalDropError: (error) =>
          notify(
            `Couldn’t read these files: ${error instanceof Error ? error.message : String(error)}`,
          ),
        onExternalDrop: async (files) => {
          if (files.length) await importExternalDropFilesInto(files, targetPath);
        },
      });
      return;
    }
    const openDropped = dropOpener(entry, sheetParent);
    if (openDropped) {
      // Droplet tiles (a stamped .wren script) accept file drops — each
      // dropped path dispatches to the droplet's Main.onOpen(path)
      // handler.
      widgetKernel(tile).fileDropTarget({
        into: entry.path,
        accepts: (paths) => paths.every((path) => path !== entry.path),
        onDrop: openDropped,
      });
    }
  }

  function configureFolderDropTarget(widget: Widget, targetPath: string): void {
    widgetKernel(widget).fileDropTarget({
      into: targetPath,
      onDrop: async (paths, point) => {
        for (const path of paths) await dropOnFolder(path, targetPath, dropKeys(point));
      },
      onExternalDropError: (error) =>
        notify(
          `Couldn’t read these files: ${error instanceof Error ? error.message : String(error)}`,
        ),
      onExternalDrop: async (files) => {
        if (files.length) await importExternalDropFilesInto(files, targetPath);
      },
    });
  }

  function buildListBody(entries: readonly FolderEntry[]) {
    const wrap = new Box().flexCol().grow().minH(0).relative();

    // See buildIconBody — no drop-into-folder when displaying override
    // entries (search results don't share a parent folder).
    const folderWritable =
      !entriesOverride && isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;

    // Row selection. Honors `multi` for range/Cmd; single-pick clears on
    // every plain click. Declared before the grid so its onRowClick/
    // onRowDblClick callbacks (passed at construction) can close over it.
    const byPath = new Map(entries.map((e) => [e.path, e]));
    const sel: Set<string> = new Set();
    for (const p of selectionSet) if (byPath.has(p)) sel.add(p);
    let anch: string | null = null;
    for (const p of sel) {
      anch = p;
      break;
    }
    const rowLabels = new Map<string, IconGridLabel>();
    startRename = (path, onCommit, options) => {
      const label = rowLabels.get(path);
      return label && commitIconGridLabelRename(label, onCommit, options);
    };

    // The Name cell is built once per entry and kept across selection
    // changes (the table disposes a cell widget only when its row leaves).
    const nameCells = new Map<string, Widget>();
    const grid = new DataTable();
    const buildNameCell = (r: FolderEntry): void => {
      const label = new IconGridLabel(r.label || r.name || "");
      rowLabels.set(r.path, label);
      nameCells.set(
        r.path,
        new Text()
          .style("inline")
          .inlineFlex()
          .items("center")
          .gap(6)
          .child(rowGlyph(r, grid))
          .child(label),
      );
    };
    entries.forEach(buildNameCell);
    const compactList = isMobile();
    const rowsNow = () =>
      entries.map((r) => {
        const nameCell = nameCells.get(r.path);
        if (!nameCell) throw new Error(`Missing folder name cell: ${r.path}`);
        const sizeText = r.type === "folder" ? "—" : formatBytes(r.size || 0);
        const kindText = kindLabel(r);
        return {
          id: r.path,
          cells: compactList
            ? [nameCell, kindText, sizeText]
            : [nameCell, kindText, sizeText, r.modifiedAt ? dateTimeText(r.modifiedAt) : "—"],
          sortKeys: compactList
            ? [
                (r.label || r.name || "").toLowerCase(),
                kindText,
                r.type === "folder" ? -1 : r.size || 0,
              ]
            : [
                (r.label || r.name || "").toLowerCase(),
                kindText,
                r.type === "folder" ? -1 : r.size || 0,
                r.modifiedAt || 0,
              ],
          selected: sel.has(r.path),
          muted: unmountedVolume(r) || (r.type !== "folder" && !isGridEntrySelectable(r)),
        };
      });

    function commitSelection() {
      selectionSet = new Set(sel);
      _anchor = anch;
      notifySelection();
      grid.data(rowsNow());
    }

    grid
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
              const path = orderedRows[i];
              if (path === undefined)
                throw new RangeError(`Visible row index ${String(i)} is out of range`);
              const ranged = byPath.get(path);
              if (ranged && isGridEntrySelectable(ranged)) sel.add(path);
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
        if (row) {
          dispatchFolderAction(() => {
            return onOpen(row);
          });
        }
      })
      .onRowContextMenu((event) => {
        const entry = byPath.get(event.id);
        if (!entry) return;
        const menuRecord = menuEntry(entry);
        dispatchFolderAction(() => {
          return openIconMenu(event.x, event.y, menuRecord, {
            onOpen: () =>
              dispatchFolderAction(() => {
                return onOpen(menuRecord);
              }),
            onRename: editName(entry.path),
            parent: sheetParent(),
          });
        });
      })
      .onEmptyContextMenu((event) => {
        openFolderMenu(event.x, event.y, currentPath, {
          onRefresh: () => {
            refresh();
          },
          parent: sheetParent(),
        });
      })
      .persist(compactList ? "folder-view.list.mobile" : "folder-view.list");
    grid.onRowBuilt((id) => {
      const entry = byPath.get(id);
      const row = grid.rowWidget(id);
      if (!entry || !row) return;
      row.onClick((event) => {
        if (
          event.clickCount !== 1 ||
          (event.pointerType !== "touch" && !isMobile()) ||
          event.modifiers.shift ||
          event.modifiers.ctrl ||
          event.modifiers.meta
        ) {
          return;
        }
        if (entry.type === "folder" || (!opts.dialogParent && isGridEntrySelectable(entry))) {
          dispatchFolderAction(() => onOpen(entry));
        }
      });
      wireRowTransfer(
        row.cursor("default"),
        entry,
        () => sel,
        // A long folder realizes only the rows in view: ask the grid, so a
        // selected row that scrolled out (and was disposed) is skipped.
        (path) => grid.rowWidget(path),
      );
    });
    if (multi) grid.multiSelect();
    widgetKernel(grid).onFocusEvent((event) => {
      if (event.id === grid.id) listFocused = event.focused;
    });
    listGrid = grid;
    const tableSlot = new Box().flexCol().grow().minH(0).minW(0).child(grid);

    const compactCols = (availWidth: number) => {
      const kindW = 74;
      const sizeW = 72;
      const nameW = Math.max(150, Math.floor(availWidth - kindW - sizeW - 12));
      return [
        { id: "name", header: "Name", sortable: true, width: nameW },
        { id: "type", header: "Kind", sortable: true, width: kindW },
        { id: "size", header: "Size", sortable: true, width: sizeW, align: "right" as const },
      ];
    };

    grid
      .columns(
        compactList
          ? compactCols(370)
          : [
              { id: "name", header: "Name", sortable: true, width: 280 },
              { id: "type", header: "Kind", sortable: true, width: 110 },
              { id: "size", header: "Size", sortable: true, width: 90, align: "right" },
              { id: "modified", header: "Modified", sortable: true, width: 150 },
            ],
      )
      .data(rowsNow());
    if (compactList) {
      let lastWidth = 0;
      tableSlot.onResize(({ width }) => {
        if (width > 0 && Math.abs(width - lastWidth) >= 8) {
          lastWidth = width;
          grid.columns(compactCols(width));
        }
      });
    }
    if (folderWritable) configureFolderDropTarget(grid, currentPath);

    update = (next) => {
      entries = next;
      const was = new Map(byPath);
      byPath.clear();
      for (const entry of next) {
        byPath.set(entry.path, entry);
        const before = was.get(entry.path);
        if (!before || !sameEntry(before, entry)) buildNameCell(entry);
      }
      for (const path of was.keys()) {
        if (byPath.has(path)) continue;
        nameCells.delete(path);
        rowLabels.delete(path);
      }
      sel.clear();
      for (const path of selectionSet) if (byPath.has(path)) sel.add(path);
      if (anch && !byPath.has(anch)) anch = [...sel][0] ?? null;
      grid.data(rowsNow());
    };

    return wrap.child(tableSlot);
  }

  // The 18px entry glyph list rows and column rows share (alias / shared /
  // sync badges, and the magic-detected icon upgrade). Its type and picture
  // are asked for while the row shows in `list`: a table has every row's
  // glyph from the start.
  function rowGlyph(entry: FolderEntry, list: Widget): Icon {
    const syncStatus = getSyncStatus(entry.path);
    let baseGlyph: GlyphSpec | null = glyphForEntry(entry);
    const glyph = new Icon(applySyncGlyph(baseGlyph, syncStatus), {
      box: 18,
      icon: 18,
      overlay: 10,
      overlayOffset: -2,
      inside: 18,
      badge: 9,
      isAlias: isAliasEntry(entry),
      isShared: entry.type === "folder" && isSharedPath(entry.path),
      isSyncing: isActivelySyncing(syncStatus),
    });
    const initialTip = syncTooltipFor(syncStatus);
    if (initialTip) glyph.tooltip(initialTip);
    glyph.own(
      subscribeSyncStatus((path, state) => {
        if (path !== entry.path) return;
        glyph.syncing(isActivelySyncing(state));
        glyph.spec(applySyncGlyph(baseGlyph, state));
        glyph.tooltip(syncTooltipFor(state));
      }),
    );
    let asking = new AbortController();
    glyph.own(() => {
      asking.abort();
    });
    return glyph.observeVisibility(
      list,
      0,
      () => {
        if (baseGlyph && typeof baseGlyph !== "string" && baseGlyph.pixels) return;
        asking.abort();
        asking = new AbortController();
        upgradeGlyph(
          entry,
          (spec) => {
            baseGlyph = spec;
            glyph.spec(applySyncGlyph(spec, getSyncStatus(entry.path)));
          },
          { thumbnail: 18, signal: asking.signal },
        );
      },
      () => {
        asking.abort();
      },
    );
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
    let releaseHold: (() => void) | null = null;
    const priorOpacity = new Map<string, number | undefined>();
    row.own(() => releaseHold?.());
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
          `Couldn’t drag out these files: ${error instanceof Error ? error.message : String(error)}`,
        ),
      onStart: (paths) => {
        draggingPaths = paths;
        releaseHold = hold();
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
        releaseHold?.();
        releaseHold = null;
      },
    });
    if (
      entry.type === "folder" &&
      isWritablePath(entry.path) &&
      !isUserReadOnly(entry.path) &&
      !readOnly
    ) {
      widgetKernel(row).fileDropTarget({
        into: entry.path,
        accepts: (paths) => paths.every((path) => path !== entry.path),
        onDrop: async (paths, point) => {
          for (const path of paths) await dropOnFolder(path, entry.path, dropKeys(point));
        },
        onExternalDropError: (error) =>
          notify(
            `Couldn’t read these files: ${error instanceof Error ? error.message : String(error)}`,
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

  function buildColumnStrip(): ColumnBrowser {
    startRename = (path, onCommit, options) => {
      const label = columns.find((column) => column.labels.has(path))?.labels.get(path);
      return label && commitIconGridLabelRename(label, onCommit, options);
    };
    const strip: ColumnBrowser = new ColumnBrowser()
      .columnWidth(isMobile() ? 260 : COLUMN_WIDTH)
      .onRowNeeded(({ column, item, row }) => {
        const owner = columns.find((c) => c.path === column);
        const entry = owner?.entries.find((e) => e.path === item.id);
        if (owner && entry) buildColumnRow(entry, owner, row, strip);
      })
      .onItemPress((press) => {
        const column = columns.find((c) => c.path === press.column);
        const entry = column?.entries.find((e) => e.path === press.id);
        if (!column || !entry) return;
        if (press.clickCount > 1) {
          dispatchFolderAction(() => {
            return onOpen(entry);
          });
        } else {
          clickColumnEntry(entry, column, press);
          openForDrill(entry);
          if (
            isTouch() &&
            entry.type !== "folder" &&
            !opts.dialogParent &&
            isGridEntrySelectable(entry)
          ) {
            dispatchFolderAction(() => onOpen(entry));
          }
        }
      })
      // Clicking a column's empty space backs the focus out to that column's
      // folder (Finder's behavior).
      .onColumnPress((path) => {
        focusEntry(path === currentPath ? null : path);
      })
      .onFocusRequest((path) => {
        focusEntry(path);
      })
      .onContextMenu(({ column, id, x, y }) => {
        const entry = id ? getEntry(id) : undefined;
        if (entry) {
          const menuRecord = menuEntry(entry);
          dispatchFolderAction(() => {
            return openIconMenu(x, y, menuRecord, {
              onOpen: () => {
                dispatchFolderAction(() => {
                  return onOpen(menuRecord);
                });
              },
              onRename: editName(entry.path),
              parent: sheetParent(),
            });
          });
          return;
        }
        // Right-click past the last column acts on the deepest open folder.
        openFolderMenu(x, y, column ?? browsedFolder(), {
          onRefresh: () => {
            refresh();
          },
          parent: sheetParent(),
        });
      });
    return strip;
  }

  // What the browser highlights besides the open branches: the selection,
  // and a focus this mode can't select (a folder in a file-only picker).
  function syncColumnMarks(): void {
    if (!columnStrip) return;
    const f = focus.get();
    const marks = [...selectionSet];
    const entry = f ? getEntry(f) : undefined;
    if (f && entry && !isGridEntrySelectable(entry)) marks.push(f);
    columnStrip.selectedItems(marks).focusedItem(f);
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

  const asShown = ({ path, entries, err }: FolderColumn): ColumnListing => ({
    path,
    entries,
    err,
    generation: null,
  });

  async function listColumn(
    path: string,
    index: number,
    seed: ColumnSeed | undefined,
    generation: number,
  ): Promise<ColumnListing> {
    if (seed && index === 0 && seed.path === path) return { ...seed, generation };
    const cached = itemAt(columns, index);
    if (!seed && cached?.path === path) return asShown(cached);
    watchShown(path);
    try {
      const entries = await listFolderEntries(path);
      return { path, entries: sortEntries(entries), err: null, generation };
    } catch (e) {
      return { path, entries: [], err: e as Error, generation };
    }
  }

  // Reconcile the rendered stack with `(currentPath, focus)`. With a seed
  // (a full refresh) every column re-lists; without one (a click or key)
  // unchanged columns keep their widgets, rows and scroll offsets.
  async function syncColumns(seed?: ColumnSeed): Promise<void> {
    const strip = columnStrip;
    if (!strip) return;
    const generation = ++columnGeneration;
    if (seed) relisting = generation;
    const f = focus.get();
    const chain = columnChain(f);
    const isCurrent = () =>
      !destroyed &&
      generation > shownColumns &&
      // (A later choice shows other columns.)
      f === focus.get() &&
      strip === columnStrip &&
      columnStripReusable(chain[0] ?? null, currentPath);
    const listings: ColumnListing[] = [];
    // One that takes its time does not keep the others from showing, and is
    // itself shown as it was meanwhile.
    const listNext = async (path: string) => {
      const slow = setTimeout(() => {
        if (!listings.length || !isCurrent() || (seed && holds.size)) return;
        const wanted = [...chain, f];
        const others = columns.slice(listings.length);
        const changed = others.findIndex((each, i) => each.path !== wanted[listings.length + i]);
        const kept = changed < 0 ? others : others.slice(0, changed);
        drawColumns(strip, [...listings, ...kept.map(asShown)]);
      }, OPENING_MS);
      try {
        listings.push(await listColumn(path, listings.length, seed, generation));
      } finally {
        clearTimeout(slow);
      }
    };
    for (let i = 0; i < chain.length; i++) {
      const path = chain[i];
      if (path === undefined)
        throw new RangeError(`Folder column index ${String(i)} is out of range`);
      await listNext(path);
    }
    // Drill: a lone focused folder previews its contents one column right.
    const lastListing = listings[listings.length - 1];
    const focused = f ? lastListing?.entries.find((e) => e.path === f) : null;
    if (f && focused?.type === "folder" && selectionSet.size <= 1) {
      await listNext(f);
    }
    if (!isCurrent()) return;
    const isOvertaking = !seed && relisting !== null && relisting < generation;
    if (isOvertaking || relisting === generation) relisting = null;
    if (seed && holds.size) {
      isBehind = true;
      return;
    }
    shownColumns = generation;
    drawColumns(strip, listings);
    // (A later run watches what it is listing.)
    if (generation === columnGeneration) watchOnly(listings.map(({ path }) => path));
    // A click came before what others changed was listed.
    if (isOvertaking) refresh();
  }

  function drawColumns(strip: ColumnBrowser, listings: readonly ColumnListing[]): void {
    const previous = columns;
    const next: FolderColumn[] = listings.map((listing, i) => {
      const existing = itemAt(previous, i);
      if (
        existing?.path === listing.path &&
        (listing.generation === null || listing.generation < existing.generation)
      )
        return existing;
      const kept = existing?.path === listing.path ? existing : undefined;
      const shown = new Map(
        kept?.entries.map((entry, at) => [entry.path, { entry, item: kept.items[at] }]),
      );
      const column: FolderColumn = {
        path: listing.path,
        entries: listing.entries,
        labels: kept?.labels ?? new Map<string, IconGridLabel>(),
        err: listing.err,
        generation: listing.generation ?? 0,
        items: listing.err
          ? []
          : listing.entries.map((entry) => {
              const selectable = isGridEntrySelectable(entry);
              const item = {
                id: entry.path,
                label: entry.label || entry.name || "",
                branch: entry.type === "folder",
                landable: selectable || entry.type === "folder",
                muted: unmountedVolume(entry) || (!selectable && entry.type !== "folder"),
              };
              const was = shown.get(entry.path);
              // (Another choice of files dims others: the rows say so.)
              if (
                was?.item &&
                sameEntry(was.entry, entry) &&
                JSON.stringify(was.item) === JSON.stringify(item)
              )
                return was.item;
              return item;
            }),
      };
      const isSame =
        kept?.err?.message === column.err?.message &&
        kept?.items.length === column.items.length &&
        column.items.every((item, at) => item === kept.items[at]);
      if (!kept || !isSame) return column;
      kept.generation = column.generation;
      return kept;
    });
    columns = next;
    syncColumnMarks();
    strip.columns(
      next.map((column) => ({
        id: column.path,
        label:
          column.path === "/"
            ? "Yore Computer"
            : column.path.slice(column.path.lastIndexOf("/") + 1),
        items: column.items,
        error: column.err ? notListed(column.path, column.err) : null,
      })),
    );
    for (const column of next) {
      const box = strip.columnWidget(column.path);
      if (box && !dropTargets.has(box) && isFolderWritable(column.path)) {
        dropTargets.add(box);
        configureFolderDropTarget(box, column.path);
      }
    }
  }

  function buildColumnRow(
    entry: FolderEntry,
    column: FolderColumn,
    row: ListViewRow,
    strip: ColumnBrowser,
  ): void {
    const label = new IconGridLabel(entry.label || entry.name || "")
      .grow()
      .minW(0)
      .nowrap()
      .ellipsis();
    const { labels } = column;
    labels.set(entry.path, label);
    label.own(() => {
      if (labels.get(entry.path) === label) labels.delete(entry.path);
    });
    row.leading(rowGlyph(entry, strip)).child(label);
    wireRowTransfer(
      row,
      entry,
      () => selectionSet,
      (path) => rowWidget(path),
    );
  }

  function rowWidget(path: string): Widget | undefined {
    return columnStrip?.itemWidget(path) ?? undefined;
  }

  function clickColumnEntry(
    entry: FolderEntry,
    column: FolderColumn,
    info: { readonly shift: boolean; readonly ctrl: boolean; readonly meta: boolean },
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
    // ←/→ move between columns, ↑/↓ within the focused column.
    if (showingColumns()) return columnStrip?.handleKey(e) ?? false;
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

  function setIconSize(px: number) {
    const next = Math.max(16, Math.round(px));
    if (next === iconSize) return;
    iconSize = next;
    if (mode === "icons") render();
  }

  function navigate(path: string) {
    currentPath = path;
    selectionSet = new Set();
    _anchor = null;
    focus.set(null);
    notifySelection();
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

  // Showing or hiding hidden files changes what every folder holds.
  let hiddenShown = untrack(() => hiddenFilesShown().get());
  const hiddenEffect = effect(() => {
    const now = hiddenFilesShown().get();
    if (now === hiddenShown) return;
    hiddenShown = now;
    untrack(refresh);
  });

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    hiddenEffect();
    watchOnly([]);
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
    setFileAccept,
    setIconSize,
    getSelection,
    setSelection,
    getEntry,
    upgradeGlyph(entry, size, apply, signal) {
      upgradeGlyph(entry, apply, { thumbnail: size, signal });
    },
    browsedFolder,
    handleArrowKey,
    canRename: () => renamable() !== null,
    renameSelected,
    listHasFocus: () => listFocused,
    open: (entry: FolderEntry) => {
      return onOpen(entry);
    },
    destroy,
  };
}
