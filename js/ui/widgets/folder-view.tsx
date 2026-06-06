// FolderView — directory listing, icon-grid (default) or list-table layout (spec
// §Widget catalog). INERT (no DOM, no VFS, no legacy): the directory data + the
// selection set are CONTROLLED props the host (Filer) supplies — Filer owns the
// pc-os/vfs list + live subscription + per-entry glyph resolution (pc-os/vfs
// glyphForEntry) + the selection set; this widget only renders that data and
// emits open / selection / context-menu / drop INTENTS. It returns an inert spec
// whose reactive children re-run as the `entries`/`selected` accessors change.
//
// Faithful port of v1's icon-grid body (js/folder-view.js + css/cb-folder-view.css):
// folders-first alpha sort, 80px tiles (glyph over name), accent-wash + dashed
// outline selection, shift-range + cmd/ctrl multi-select; list mode is a Table.
import { Box, Text, Image, Input } from "/js/ui/primitives.ts";
import { Icon } from "/js/ui/widgets/icon.tsx";
import { Table, type TableColumn } from "/js/ui/widgets/table.tsx";
import { formatBytes } from "/js/lib/util/format.ts";
import type { ElementSpec, StyleObject, WidgetTree, DragPayload, BoxHandle } from "/js/ui/types.ts";
import { DRAG_PATH_MIME } from "/js/ui/dnd.ts";

// A composed glyph descriptor — the shape pc-os/vfs glyphForEntry returns: a
// px-class string, a raster `{ img }` / `{ avatarImg }`, or a layered
// `{ base, overlay?, inside? }`. Resolved host-side by Filer and carried INERT on
// the entry; this widget only RENDERS it (no registry/VFS access of its own).
export interface ComposedGlyph {
  img?: string;
  avatarImg?: string;
  base?: string;
  overlay?: string;
  inside?: string;
}

export interface FolderEntry {
  path: string;
  name: string;
  label?: string;
  type: string;
  iconImg?: string;
  size?: number;
  modifiedAt?: number;
  // The glyph descriptor (string px-class | raster | composed), resolved by the
  // host via pc-os/vfs glyphForEntry and carried as DATA. Optional: a missing
  // glyph renders an empty box.
  glyph?: string | ComposedGlyph | null;
}

export interface FolderViewProps {
  // The directory contents to render. An accessor so the host drives reactive
  // navigation / live VFS updates / Find results through ONE channel — the view
  // never lists the VFS itself. Each entry carries its resolved `glyph`.
  entries: () => FolderEntry[];
  // The selected paths (CONTROLLED — the host owns the set; the view emits the
  // next set via onSelectionChange and renders whatever this accessor returns).
  selected: () => Set<string>;
  // "icons" (default) icon grid, or "list" — a Table with Name/Kind/Size/Modified.
  viewMode?: "icons" | "list" | (() => "icons" | "list");
  // true → shift-range + cmd/ctrl-toggle multi-select (v1 Filer default).
  multi?: boolean;
  // A listing-failure message (the host's vfs.list threw) — shown as a centered
  // alert placeholder instead of the empty-folder look. null/undefined = no error.
  error?: () => string | null;
  // dblclick / folder-descend. The host decides: folder → navigate, file → open.
  onOpen?: (entry: FolderEntry) => void;
  // Emits the NEXT selection set after a click (range / toggle / single computed
  // from the modifiers + current `selected()`); the host commits it.
  onSelectionChange?: (paths: Set<string>) => void;
  // Right-click. `entry === null` → empty-area (folder background) menu.
  onContextMenu?: (entry: FolderEntry | null, x: number, y: number) => void;
  // Fires when VFS paths (DRAG_PATH_MIME) are dropped onto a FOLDER tile — the
  // host moves the dropped items into `target`.
  onDropEntry?: (target: FolderEntry, paths: string[]) => void;
  // ── Inline rename (CONTROLLED, like `selected`) ──────────────────────────────
  // The path of the entry currently being renamed, or null. The grid reads this
  // (so it re-renders when a rename starts/ends) and renders an input in place of
  // that entry's name label. The host owns the trigger (F2 / context-menu Rename).
  renamingPath?: () => string | null;
  // The in-flight edit text. Read ONLY at input (re)mount — never by the grid slot
  // — so typing updates it WITHOUT re-rendering the grid, yet a repaint (e.g. a VFS
  // `subscribe` tick) re-mounts the input with the latest value preserved.
  renameValue?: () => string;
  // Each keystroke → the host updates `renameValue`.
  onRenameInput?: (value: string) => void;
  // Enter / blur → commit (the host reads `renameValue`, calls vfs rename, clears).
  onRenameCommit?: () => void;
  // Escape → cancel (the host clears `renamingPath`, no rename).
  onRenameCancel?: () => void;
  // Extra style merged onto the grid container (e.g. an explicit height).
  style?: StyleObject;
}

// Folders cluster first, then case-insensitive alpha — matches v1 sortEntries.
function sortEntries(entries: FolderEntry[]): FolderEntry[] {
  return entries.slice().sort((a, b) => {
    const af = a.type === "folder";
    const bf = b.type === "folder";
    if (af !== bf) return af ? -1 : 1;
    return (a.label || a.name).localeCompare(b.label || b.name);
  });
}

// ── Styles (faithful port of css/cb-folder-view.css, emotion-only) ───────────
const GRID_STYLE: StyleObject = {
  flex: "1 1 auto",
  minHeight: 0,
  position: "relative",
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, 80px)",
  gap: "8px",
  padding: "10px",
  alignContent: "start",
  justifyContent: "start",
  overflowY: "auto",
  backgroundImage:
    "linear-gradient(to right, rgb(var(--c-accent) / 0.02) 1px, transparent 1px), " +
    "linear-gradient(to bottom, rgb(var(--c-accent) / 0.02) 1px, transparent 1px)",
  backgroundSize: "10px 10px",
};

// The selected wash + dashed outline is ALWAYS in the tile style under the
// `&[data-selected]` branch; stamping the attr toggles it (ListTile idiom).
const TILE_STYLE: StyleObject = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: "2px",
  padding: "6px 4px",
  width: "80px",
  fontFamily: "'VT323', monospace",
  fontSize: "13px",
  color: "rgb(var(--c-fg) / 0.85)",
  cursor: "var(--cursor-default)",
  "&[data-selected]": {
    background: "rgb(var(--c-accent) / 0.18)",
    outline: "1px dashed rgb(var(--c-accent) / 0.55)",
  },
};

// 28px box / 24px glyph — matches v1's --cb-glyph-size / --cb-glyph-icon.
// v1 `.cb-glyph` renders the masked glyph (currentColor) in the theme accent at
// 0.85 — NOT the tile's foreground.
const GLYPH_BOX: StyleObject = {
  width: "28px",
  height: "28px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "rgb(var(--c-accent) / 0.85)",
};

const NAME_STYLE: StyleObject = {
  textAlign: "center",
  wordBreak: "break-word",
  maxWidth: "76px",
  lineHeight: "1.1",
};
// Inline-rename input — replaces the tile/list name label while a rename is in
// flight (v1 .cb-tile-rename). Sized to the label box so the tile doesn't reflow.
const RENAME_INPUT_STYLE: StyleObject = {
  width: "76px",
  textAlign: "center",
  font: "inherit",
  padding: "0 1px",
  border: "1px solid rgb(var(--c-accent) / 0.7)",
  background: "var(--bg-input)",
  color: "rgb(var(--c-fg))",
  borderRadius: "0",
  boxSizing: "border-box",
};
const RENAME_INPUT_LIST_STYLE: StyleObject = { ...RENAME_INPUT_STYLE, width: "180px", textAlign: "left" };

// Render a glyph descriptor (the host-resolved entry.glyph). Faithful port of
// v1's paintGlyph layering: a px-class string → Icon; a `{ img }` / `{ avatarImg }`
// → raster Image; a COMPOSED `{ base, overlay?, inside? }` → a base glyph with a
// corner badge / centered inner glyph (absolutely stacked).
function glyphChild(entry: FolderEntry, size = 24): WidgetTree {
  const g = entry.glyph ?? null;
  const px = `${size}px`;
  if (typeof g === "string") return <Icon name={g} size={size} />;
  if (g && typeof g === "object") {
    if (g.img) return <Image src={g.img} alt="" style={{ width: px, height: px }} />;
    if (g.avatarImg) {
      return <Image src={g.avatarImg} alt="" style={{ width: px, height: px, borderRadius: "2px" }} />;
    }
    if (g.base) {
      const layers: WidgetTree[] = [<Icon name={g.base} size={size} />];
      if (g.inside) {
        // v1 `.cb-glyph-inside.px-icon`: full accent color, sized via
        // --cb-glyph-inside = --cb-glyph-icon * 0.45, biased downward (top 55%)
        // so it sits in the folder body rather than over the tab.
        layers.push(
          <Icon
            name={g.inside}
            size={Math.round(size * 0.45)}
            color="rgb(var(--c-accent))"
            style={{ position: "absolute", left: "50%", top: "55%", transform: "translate(-50%, -50%)" }}
          />,
        );
      }
      if (g.overlay) {
        layers.push(
          <Icon
            name={g.overlay}
            size={Math.round(size * 0.5)}
            color="rgb(var(--c-accent))"
            style={{ position: "absolute", right: "-2px", bottom: "-2px" }}
          />,
        );
      }
      return (
        <Box
          style={{ position: "relative", width: px, height: px, display: "flex", alignItems: "center", justifyContent: "center" }}
        >
          {layers}
        </Box>
      );
    }
  }
  return <Box style={{ width: px, height: px }} />;
}

// ── List-view (Table) column helpers — faithful to v1 buildListBody ──────────
function kindLabel(entry: FolderEntry): string {
  if (entry.type === "folder") return "Folder";
  if (entry.type === "alias") return "Alias";
  if (entry.type === "shortcut") return "Shortcut";
  return entry.type ? entry.type.charAt(0).toUpperCase() + entry.type.slice(1) : "File";
}

export function FolderView(props: FolderViewProps): ElementSpec {
  const multi = !!props.multi;
  // Display list = the host's entries, folders-first sorted (pure, per render).
  const list = (): FolderEntry[] => sortEntries(props.entries());
  // Shift-range anchor — transient interaction state (last clicked), not data.
  let anchor: string | null = null;

  const mode = (): "icons" | "list" =>
    typeof props.viewMode === "function" ? props.viewMode() : (props.viewMode ?? "icons");

  // Compute the next selection from a click + the modifiers, against the CURRENT
  // controlled `selected()`; emit it (the host commits). The view holds no set.
  const onTileClick = (entry: FolderEntry, e: MouseEvent): void => {
    const rows = list();
    const cur = new Set(props.selected());
    if (multi && e.shiftKey && anchor) {
      const ai = rows.findIndex((x) => x.path === anchor);
      const bi = rows.findIndex((x) => x.path === entry.path);
      if (ai >= 0 && bi >= 0) {
        cur.clear();
        const [lo, hi] = ai < bi ? [ai, bi] : [bi, ai];
        for (let i = lo; i <= hi; i++) cur.add(rows[i].path);
      } else {
        cur.clear();
        cur.add(entry.path);
        anchor = entry.path;
      }
    } else if (multi && (e.metaKey || e.ctrlKey)) {
      if (cur.has(entry.path)) cur.delete(entry.path);
      else cur.add(entry.path);
      anchor = entry.path;
    } else {
      cur.clear();
      cur.add(entry.path);
      anchor = entry.path;
    }
    props.onSelectionChange?.(cur);
  };

  // True when THIS entry is the one being inline-renamed (controlled by the host).
  const isRenaming = (entry: FolderEntry): boolean => (props.renamingPath?.() ?? null) === entry.path;

  // Focus + select the rename input once it's CONNECTED. controllerRef fires during
  // realize() — before the reconciler inserts the element — so an immediate focus()
  // is a no-op (and dynamic `autofocus` doesn't fire in Chromium). A microtask lands
  // right after the synchronous reactive insert, when el.focus() takes effect (v1
  // used setTimeout(0); compartments have no host timers, so a resolved-promise
  // microtask is the realm-safe equivalent).
  const focusRenameInput = async (h: BoxHandle): Promise<void> => {
    await Promise.resolve();
    h.focus();
    h.select();
  };

  // The inline-rename input that replaces an entry's name label (v1 .cb-tile-rename).
  // `value` is read from the host `renameValue` at every (re)mount — so a grid
  // repaint mid-edit re-mounts the input with the typed text preserved — and the
  // controllerRef re-focuses + selects on each mount. Enter/blur commit, Escape
  // cancels (host-owned). No wrapper element: the tile's own onClick/onDoubleClick
  // are guarded on isRenaming (below), so editing the name never re-selects the
  // tile or opens the entry — and there's no stray container to orphan on swap-out.
  const renameInput = (entry: FolderEntry, listMode: boolean): ElementSpec => (
    <Input
      data-rename-input={entry.path}
      value={props.renameValue?.() ?? (entry.label || entry.name)}
      autofocus
      spellcheck="false"
      controllerRef={(h: BoxHandle) => { void focusRenameInput(h); }}
      onInput={(v: string) => props.onRenameInput?.(v)}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === "Enter") { e.preventDefault(); props.onRenameCommit?.(); }
        else if (e.key === "Escape") { e.preventDefault(); props.onRenameCancel?.(); }
      }}
      onBlur={() => props.onRenameCommit?.()}
      style={listMode ? RENAME_INPUT_LIST_STYLE : RENAME_INPUT_STYLE}
    />
  );

  function tile(entry: FolderEntry, isSel: boolean): ElementSpec {
    // A folder (or folder-aliasing) tile accepts dropped VFS paths so files can
    // be moved into it. Wired only when the host opted in (onDropEntry) and the
    // entry is a folder.
    const acceptsDrop = entry.type === "folder" && typeof props.onDropEntry === "function";
    // [data-path] / [data-type] / the [data-selected] selection hook (omitted on
    // an unselected tile) are set directly on the tile Box JSX.
    return (
      <Box
        key={entry.path}
        style={TILE_STYLE}
        data-path={entry.path}
        data-type={entry.type}
        data-selected={isSel ? "" : undefined}
        // stopPropagation so the grid's empty-area click/menu doesn't also fire.
        // While this tile is being inline-renamed, its click/dblclick are inert so
        // clicking the input to position the caret (or dblclicking to select a word)
        // doesn't re-select the tile or open the entry.
        onClick={(e: MouseEvent) => {
          e.stopPropagation();
          if (isRenaming(entry)) return;
          onTileClick(entry, e);
        }}
        onDoubleClick={(e: MouseEvent) => {
          e.stopPropagation();
          if (isRenaming(entry)) return;
          props.onOpen?.(entry);
        }}
        onContextMenu={(e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          props.onContextMenu?.(entry, e.clientX, e.clientY);
        }}
        onDragOver={acceptsDrop ? (payload: DragPayload) => { if (payload.hasType(DRAG_PATH_MIME)) payload.dropEffect = "move"; } : undefined}
        onDrop={acceptsDrop ? (payload: DragPayload) => {
          const paths = payload.getData(DRAG_PATH_MIME)?.split("\n").filter(Boolean) ?? [];
          if (paths.length) props.onDropEntry?.(entry, paths);
        } : undefined}
      >
        <Box style={GLYPH_BOX}>{glyphChild(entry)}</Box>
        {/* Reactive name slot: keyed tiles are REUSED across re-renders (their
            content isn't re-evaluated), so the label↔input swap must be its own
            accessor child that re-runs when renamingPath() flips. */}
        {() => (isRenaming(entry) ? renameInput(entry, false) : <Text style={NAME_STYLE}>{entry.label || entry.name}</Text>)}
      </Box>
    );
  }

  // ICON grid — a STABLE container Box whose tiles are a reactive keyed-array child
  // (`key={entry.path}` on each tile). Reading entries()/selected()/renamingPath()
  // INSIDE this accessor (the latter via tile → isRenaming) re-runs only the tile
  // list, and the keyed reconcile reuses/moves/removes tiles by path — so a rename
  // or selection change doesn't rebuild the whole grid (which orphaned the rename
  // input's wrapper node and split dblclicks across the rebuild).
  const iconGrid = (): ElementSpec => (
    <Box style={GRID_STYLE}>
      {() => list().map((entry) => tile(entry, props.selected().has(entry.path)))}
    </Box>
  );

  // LIST view — a Table (Name glyph+label / Kind / Size / Modified), matching
  // v1 buildListBody. Row click selects (multi via the event modifiers, same as
  // tiles), dblclick opens. Clicking a column header re-sorts (Table's own sort).
  const listColumns: TableColumn<FolderEntry>[] = [
    {
      id: "name",
      header: "Name",
      accessor: (r) => (r.label || r.name).toLowerCase(),
      width: 280,
      cell: (r) => (
        // v1 `.cb-folder-view-list-name`: inline-flex, center, 6px gap.
        <Box style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          {/* v1 `.cb-folder-view-list-glyph`: 18px box; glyph still inherits the
              shared .cb-glyph accent tint (rgb(var(--c-accent) / 0.85)). */}
          <Box
            style={{
              width: "18px",
              height: "18px",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "rgb(var(--c-accent) / 0.85)",
            }}
          >
            {glyphChild(r, 18)}
          </Box>
          {() => (isRenaming(r) ? renameInput(r, true) : <Text>{r.label || r.name}</Text>)}
        </Box>
      ),
    },
    { id: "kind", header: "Kind", accessor: (r) => kindLabel(r), width: 110 },
    {
      id: "size",
      header: "Size",
      accessor: (r) => (r.type === "folder" ? -1 : r.size || 0),
      align: "right",
      width: 90,
      cell: (r) => (r.type === "folder" ? "—" : formatBytes(r.size || 0)),
    },
    {
      id: "modified",
      header: "Modified",
      accessor: (r) => r.modifiedAt || 0,
      width: 150,
      cell: (r) => (r.modifiedAt ? new Date(r.modifiedAt).toLocaleString() : "—"),
    },
  ];

  // Listing-failure placeholder — shown when the host signals an error (its
  // vfs.list threw), distinct from an empty directory.
  const errorBody = (): ElementSpec =>
    (
      <Box
        style={{
          flex: "1 1 auto",
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "4px",
          padding: "24px",
          textAlign: "center",
          color: "rgb(var(--c-alert) / 0.9)",
        }}
      >
        <Text>Couldn’t list this folder.</Text>
        <Text style={{ color: "rgb(var(--c-fg) / 0.55)", fontSize: "0.85em" }}>
          {() => (props.error?.() ?? "")}
        </Text>
      </Box>
    );

  const listTable = (): ElementSpec =>
    (
      <Table
        columns={listColumns}
        data={() => list()}
        onRowClick={(row: FolderEntry, _i: number, e: MouseEvent) => {
          e.stopPropagation();
          onTileClick(row, e);
        }}
        onRowDblClick={(row: FolderEntry) => props.onOpen?.(row)}
        isRowSelected={(row: FolderEntry) => props.selected().has(row.path)}
        style={{ flex: "1 1 auto", minHeight: 0 }}
      />
    );

  // [data-folder-view] is set directly on the outer Box JSX.
  return (
    <Box
      data-folder-view=""
      style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0, position: "relative", ...props.style }}
      // Empty-area click clears selection (icon mode only — list rows stop their
      // own click). Empty-area right-click → folder background menu (both modes).
      onClick={() => {
        if (mode() === "icons" && props.selected().size) {
          anchor = null;
          props.onSelectionChange?.(new Set());
        }
      }}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        props.onContextMenu?.(null, e.clientX, e.clientY);
      }}
    >
      {/* Reactive child: the function survives as a function (inert jsx-runtime
          preserves function children), so the insert slot re-runs it on signal
          change. */}
      {() => ((props.error?.() ?? null) != null ? errorBody() : mode() === "list" ? listTable() : iconGrid())}
    </Box>
  );
}
