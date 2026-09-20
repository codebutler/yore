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
//   view.mountInto(container);
//
// Handle: { mountInto, refresh, navigate, setViewMode, getSelection,
//           setSelection, destroy }. The entire view is a semantic widget
// tree; native drag/drop and painting stay behind the renderer contract.

import { list as vfsList, isWritablePath, isSharedPath, isUserReadOnly } from "./vfs/index.ts";
import { glyphForEntry, upgradeGlyphSpecWhenDetected } from "./icon-glyph.ts";
// IconGrid owns tile selection, marquee, context projection, and spatial
// keyboard navigation. Folder View routes finite key values into the current
// grid and receives selected path ids back.
import { getSyncStatus, subscribeSyncStatus } from "./folder-sync/status.ts";
import { dropOnFolder } from "./drop-action.ts";
import { importExternalDropFilesInto } from "./external-drop.ts";
import { prepareFileDragExport } from "./file-transfer.ts";
import { openIconMenu, openFolderMenu } from "./icon-menu.ts";
import type { DialogParent } from "./dialog.ts";
import { isDropletEntry } from "./scripting/droplet-manifest.ts";
import {
  Box,
  DataTable,
  Glyph,
  IconGrid,
  IconGridLabel,
  Span,
  dangerColor,
  foregroundColor,
  type IconGridLabel as IconGridLabelWidget,
  type IconGridKeyInput,
  type Widget,
} from "../sdk/gui/toolkit.ts";

interface FolderViewHost {
  child: (widget: Widget) => unknown;
}

export interface FolderViewHandle {
  mountInto: (host: FolderViewHost) => void;
  refresh: () => void;
  navigate: (path: string) => void;
  setViewMode: (mode: string) => void;
  getSelection: () => Set<string>;
  setSelection: (paths: Set<string> | Iterable<string>) => void;
  setEntries: (entries: unknown[] | null) => void;
  handleArrowKey: (e: IconGridKeyInput) => boolean;
  destroy: () => void;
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
  /** The window this folder is shown in. Forwarded to the icon menu so its
   *  dialogs (delete confirm, version history) open as sheets on that window
   *  instead of desktop-wide modals. The desktop passes nothing. */
  parent?: DialogParent;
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

  const root = new Box().flexCol().growAuto().minH(0);

  // Icon mode's toolkit IconGrid instance — each render builds a fresh one
  // (mirrors the pre-widget "fresh grid div every render" shape); we hold
  // the latest so doRender (next render) and destroy() can dispose it
  // (unwires its marquee and interaction state).
  // null in list mode / before the first icon-mode render.
  /** @type {{ dispose: () => void } | null} */
  let iconGrid: IconGrid | null = null;
  let body: Widget | null = null;
  let renderGeneration = 0;
  let destroyed = false;

  // Fire-and-forget — handle errors locally so callers stay sync.
  function render() {
    if (destroyed) return;
    const generation = ++renderGeneration;
    doRender(generation).catch((err) => {
      if (destroyed || generation !== renderGeneration) return;
      console.error("[folder-view] render:", err);
      iconGrid = null;
      body?.dispose();
      body = new Span()
        .p(12)
        .color(dangerColor())
        .mono()
        .selectable()
        .text("Render failed: " + (err?.message || err));
      root.replaceChildren([body]);
    });
  }

  async function doRender(generation: number) {
    iconGrid = null;
    body?.dispose();
    body = null;
    root.clearChildren();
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
    if (destroyed || generation !== renderGeneration) return;
    entries = sortEntries(entries);
    onListChange(entries);
    if (destroyed || generation !== renderGeneration) return;
    if (mode === "list") {
      body = buildListBody(entries, listErr);
    } else {
      body = buildIconBody(entries, listErr);
    }
    root.replaceChildren([body]);
  }

  function notifySelection() {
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

      const label = new IconGridLabel((entry.label || entry.name) as string)
        .maxW(76)
        .lineHeight(1.1)
        .textAlign("center")
        .wordBreak("break-word");
      const content = new Span()
        .flexCol()
        .items("center")
        .gap(2)
        .mono()
        .size(13)
        .color(foregroundColor(0.85))
        .child(glyph)
        .child(label);
      grid.tile(content, {
        id: entry.path,
        selected: selectionSet.has(entry.path),
        selectable: isGridEntrySelectable(entry),
        dimmed: entry.type !== "folder" && !isGridEntrySelectable(entry),
        configure: (tile) => configureGridTile(entry, tile, grid),
        onOpen: () => onOpen(entry),
        onContext: ({ x, y }) =>
          openIconMenu(
            x,
            y,
            { ...entry, id: entry.path, type: entry.type || "file" },
            {
              onOpen: (en) => onOpen(en as FolderEntry),
              onRename: (onCommit) => label.beginRename({ onCommit }),
              parent: opts.parent ?? null,
            },
          ),
      });
    }

    grid.onSelectionChange(syncSelectionFromGrid);

    grid.onEmptyContextMenu((event) => {
      openFolderMenu(event.x, event.y, currentPath, {
        onRefresh: () => refresh(),
      });
    });

    return new Box().flexCol().grow().minH(0).child(grid);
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

  function configureGridTile(entry: FolderEntry, tile: Widget, grid: IconGrid): void {
    let draggingPaths: readonly string[] = [];
    const priorOpacity = new Map<string, number | undefined>();
    tile.w(80).fileDragSource({
      paths: () => {
        if (!grid.selectedIds().has(entry.path)) return [entry.path];
        const paths = [...grid.selectedIds()];
        return paths.length > 1 ? paths : [entry.path];
      },
      prepareExport: () => prepareFileDragExport(entry.path),
      onStart: (paths) => {
        draggingPaths = paths;
        for (const p of paths) {
          const widget = grid.tileWidget(p);
          if (!widget) continue;
          priorOpacity.set(p, widget.state.paint.opacity);
          widget.opacity(0.5);
        }
      },
      onEnd: () => {
        for (const path of draggingPaths) {
          grid.tileWidget(path)?.paint({ opacity: priorOpacity.get(path) });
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
      tile.fileDropTarget({
        accepts: (paths) => paths.every((path) => path !== entry.path),
        onDrop: async (srcPaths) => {
          for (const sp of srcPaths) await dropOnFolder(sp, targetPath);
        },
        onExternalDrop: async (files) => {
          if (files.length) await importExternalDropFilesInto(files, targetPath);
        },
      });
    } else if (isDropletEntry(entry)) {
      // Droplet tiles (a stamped .wren script) accept file drops — each
      // dropped path dispatches to the droplet's Main.onOpen(path)
      // handler.
      tile.fileDropTarget({
        accepts: (paths) => paths.every((path) => path !== entry.path),
        onDrop: async (srcPaths) => {
          const { openPathsWithDroplet } = await import("./scripting/droplets.ts");
          await openPathsWithDroplet(entry, [...srcPaths]);
        },
      });
    }
  }

  function configureFolderDropTarget(widget: Widget, targetPath: string): void {
    widget.fileDropTarget({
      onDrop: async (paths) => {
        for (const path of paths) await dropOnFolder(path, targetPath);
      },
      onExternalDrop: async (files) => {
        if (files.length) await importExternalDropFilesInto(files, targetPath);
      },
    });
  }

  function buildListBody(entries: readonly FolderEntry[], listErr: Error | null) {
    const wrap = new Box().flexCol().growAuto().minH(0).relative();

    // See buildIconBody — no drop-into-folder when displaying override
    // entries (search results don't share a parent folder).
    const folderWritable =
      !entriesOverride && isWritablePath(currentPath) && !isUserReadOnly(currentPath) && !readOnly;

    if (listErr) {
      return wrap.child(
        new Span()
          .p(12)
          .color(dangerColor())
          .mono()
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
    const rowLabels = new Map<string, IconGridLabelWidget>();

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
      .configureRow((entry, _index, row) => {
        rowWidgets.set(entry.path, row);
        let draggingPaths: readonly string[] = [];
        const priorOpacity = new Map<string, number | undefined>();
        row.cursor("default").fileDragSource({
          paths: () => {
            if (!sel.has(entry.path)) return [entry.path];
            const paths = [...sel];
            return paths.length > 1 ? paths : [entry.path];
          },
          prepareExport: () => prepareFileDragExport(entry.path),
          onStart: (paths) => {
            draggingPaths = paths;
            for (const path of paths) {
              const widget = rowWidgets.get(path);
              if (!widget) continue;
              priorOpacity.set(path, widget.state.paint.opacity);
              widget.opacity(0.5);
            }
          },
          onEnd: () => {
            for (const path of draggingPaths) {
              rowWidgets.get(path)?.paint({ opacity: priorOpacity.get(path) });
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
          row.fileDropTarget({
            accepts: (paths) => paths.every((path) => path !== entry.path),
            onDrop: async (paths) => {
              for (const path of paths) await dropOnFolder(path, entry.path);
            },
            onExternalDrop: async (files) => {
              if (files.length) await importExternalDropFilesInto(files, entry.path);
            },
          });
        }
      })
      .onRowContextMenu((entry, _index, event) => {
        openIconMenu(
          event.x,
          event.y,
          { ...entry, id: entry.path, type: entry.type || "file" },
          {
            onOpen: (value) => onOpen(value as FolderEntry),
            onRename: (onCommit) => rowLabels.get(entry.path)?.beginRename({ onCommit }),
            parent: opts.parent ?? null,
          },
        );
      })
      .onEmptyContextMenu((event) => {
        openFolderMenu(event.x, event.y, currentPath, {
          onRefresh: () => refresh(),
        });
      })
      .persist("folder-view.list")
      .rowClass((row) => (sel.has(row.path) ? "is-selected" : null));
    const tableSlot = new Box().flexCol().grow().minH(0).child(grid);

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
              overlay: 18,
              overlayOffset: -2,
              inside: 18,
              badge: 9,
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
            const label = new IconGridLabel(r.label || r.name || "");
            rowLabels.set(r.path, label);
            return new Span().inlineFlex().items("center").gap(6).child(glyph).child(label);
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
    if (folderWritable) configureFolderDropTarget(grid, currentPath);

    return wrap.child(tableSlot);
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
    if (destroyed) return;
    destroyed = true;
    renderGeneration += 1;
    iconGrid = null;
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
    navigate,
    setViewMode,
    getSelection,
    setSelection,
    setEntries,
    handleArrowKey,
    destroy,
  };
}
