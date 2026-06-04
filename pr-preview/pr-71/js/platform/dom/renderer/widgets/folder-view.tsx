// FolderView — reactive directory listing, icon-grid layout (spec §Widget
// catalog; Phase-2 plan). HOST REALM (pc-ui-dom): it reads the VFS (vfs.list) +
// subscribes to live changes (vfs.subscribe), owns selection state, and emits
// open / selection / context-menu intents — so it needs the host modules and a
// reactive owner. It still returns an INERT spec (a scrolling grid Box whose
// children are a signal-driven accessor), so an app compartment that imports it
// gets a pure data builder, never a DOM node.
//
// Faithful port of v1's icon-grid body (js/folder-view.js + css/cb-folder-view.css):
// folders-first alpha sort, 80px tiles (glyph over name), accent-wash + dashed
// outline on selection, the 10px graph-paper grid background. Selection honors
// `multi` (shift = range, cmd/ctrl = toggle), matching v1.
//
// `path` may be a string OR an accessor `() => string` — the accessor lets the
// host (Filer) drive navigation reactively: a path change re-lists + re-subscribes
// (createEffect, owned by the app's render root — mountWidget builds the tree
// inside r.render). The selected look keys off a stamped `data-selected` attr +
// an always-present `&[data-selected]` emotion branch (the ListTile idiom: v2
// uses data-attr selector hooks, never the v1 `.is-selected` class).
//
// Two view modes (the `viewMode` prop): "icons" (the grid above) and "list" (a
// Table — Name glyph+label / Kind / Size / Modified, matching v1 buildListBody).
//
// DEFERRED (noted, follow-up units): drag/drop + external file import, marquee
// rubber-band select, inline rename, alias/shared corner-mark overlays,
// arrow-key tile navigation, and the list view's own per-row context menu (a
// right-click in list mode currently routes to the folder-background menu).
import { createSignal as _createSignal, createEffect, onCleanup } from "solid";
import { Box, Text, Image } from "/js/ui/primitives.ts";
import { Icon } from "/js/ui/widgets/icon.tsx";
import { Table, type TableColumn } from "/js/platform/dom/renderer/widgets/table.tsx";
import { list as vfsList, subscribe as vfsSubscribe } from "/legacy/vfs/index.js";
import { glyphForEntry } from "/legacy/icon-glyph.js";
import { formatBytes } from "/js/lib/util/format.ts";
import type { ElementSpec, StyleObject, WidgetTree, DragPayload } from "/js/ui/types.ts";
import { DRAG_PATH_MIME } from "/js/ui/dnd.ts";

// solid.mjs is bundled with @ts-nocheck so createSignal is typed any[]. This
// wrapper captures the Solid signal-pair shape once at the host boundary so all
// call sites get a fully typed [getter, setter] without any downstream casts.
function createSignal<T>(init: T): [get: () => T, set: (v: T) => void] {
  // _createSignal returns any[] from the untyped mjs — cast to the correct shape.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return _createSignal(init) as [() => T, (v: T) => void];
}

export interface FolderEntry {
  path: string;
  name: string;
  label?: string;
  type: string;
  iconImg?: string;
  size?: number;
  modifiedAt?: number;
}

export interface FolderViewProps {
  // Folder to list. An accessor `() => string` drives reactive navigation.
  path: string | (() => string);
  // "icons" (default) icon grid, or "list" — a Table with Name/Kind/Size/
  // Modified columns. An accessor lets the host toggle it reactively.
  viewMode?: "icons" | "list" | (() => "icons" | "list");
  // Entries OVERRIDE — when this accessor returns a non-null array, the view
  // renders those entries instead of listing `path` (Filer's Find pipes its
  // recursive results here so selection / open / styling all apply unchanged).
  // Returns null ⇒ normal path listing. Reactive: toggling it re-renders.
  entries?: () => FolderEntry[] | null;
  // true → shift-range + cmd/ctrl-toggle multi-select (v1 Filer default).
  multi?: boolean;
  // dblclick / folder-descend. The host decides: folder → navigate, file → open.
  onOpen?: (entry: FolderEntry) => void;
  onSelectionChange?: (paths: Set<string>) => void;
  // Fires after each listing fetch+sort with the (sorted) entries — lets the
  // host drive its own status bar / unique-name logic without re-fetching the
  // directory (mirrors v1 createFolderView's onListChange).
  onList?: (entries: FolderEntry[]) => void;
  // Right-click. `entry === null` → empty-area (folder background) menu.
  onContextMenu?: (entry: FolderEntry | null, x: number, y: number) => void;
  // Fires when VFS paths (DRAG_PATH_MIME) are dropped onto a FOLDER tile — the
  // host moves the dropped items into `target`. Only folder/alias tiles accept
  // drops; the widget stays generic (no VFS move logic of its own).
  onDropEntry?: (target: FolderEntry, paths: string[]) => void;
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
// v1 `.cb-glyph` sets color: rgb(var(--c-accent) / var(--cb-glyph-accent)),
// with --cb-glyph-accent: 0.85, so the masked glyph (currentColor) renders in
// the theme accent at 0.85 — NOT the tile's foreground. Set it here so v2's
// accent-tinted Filer glyphs match v1 rather than rendering in fg text color.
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

// VFS entry → its glyph child. Faithful port of v1's paintGlyph (js/icon-glyph.js):
// glyphForEntry returns a px-class string (type icon), a raster `{ img }` /
// `{ avatarImg }`, or a COMPOSED `{ base, overlay? , inside? }` spec (a base
// glyph with a corner badge or a centered inner glyph). v1 stacks the composed
// layers; v2 does the same with absolutely-positioned mask Icons.
interface ComposedGlyph {
  img?: string;
  avatarImg?: string;
  base?: string;
  overlay?: string;
  inside?: string;
}
function glyphChild(entry: FolderEntry, size = 24): WidgetTree {
  // glyphForEntry is a JS module (checkJs:false) — its parameter is inferred any,
  // so FolderEntry passes cleanly; return is any → narrow to the documented shape.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const g = glyphForEntry(entry) as string | ComposedGlyph | null;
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
  const getPath = (): string =>
    typeof props.path === "function" ? props.path() : props.path;
  const multi = !!props.multi;

  const [entries, setEntries] = createSignal<FolderEntry[]>([]);
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  // Listing-failure flag: vfs.list returns [] for an empty-but-existing dir and
  // only THROWS on a real backend failure, so an empty list and a failed list
  // are DISTINCT states. When set, the body shows an error placeholder instead
  // of collapsing to the "empty folder" look (which would mask the failure).
  const [listError, setListError] = createSignal<string | null>(null);
  let anchor: string | null = null;

  // Stale-response guard: a slow vfs.list for a previous path must not clobber a
  // newer one. Each fetch tags itself; only the latest commits.
  let reqId = 0;
  const refetch = async (p: string): Promise<void> => {
    const my = ++reqId;
    let next: FolderEntry[];
    try {
      // vfsList is a JS module (checkJs:false) — return is any; cast to the
      // documented FolderEntry shape that the VFS contract guarantees.
      // oxlint-disable-next-line typescript/consistent-type-assertions
      next = (await vfsList(p)) as FolderEntry[];
    } catch (err) {
      if (my !== reqId) return;
      // A genuine listing failure — surface it (log + error state), never
      // silently empty (that masks the failure as an empty folder upstream).
      console.error(`FolderView: vfs.list failed for ${p}`, err);
      setListError(err instanceof Error ? err.message : String(err));
      setEntries([]);
      props.onList?.([]);
      return;
    }
    if (my !== reqId) return;
    setListError(null);
    const sorted = sortEntries(next);
    setEntries(sorted);
    props.onList?.(sorted);
  };

  // Re-list + re-subscribe on every path change; clear selection (v1 navigate).
  // When an entries-override is active (Find results), render those instead —
  // no path listing, no vfs subscription.
  createEffect(() => {
    const override = typeof props.entries === "function" ? props.entries() : null;
    anchor = null;
    setSelected(new Set());
    if (override != null) {
      // Invalidate any in-flight refetch (from a prior path): bump reqId so a
      // late vfs.list resolution can't clobber these Find results (my !== reqId).
      ++reqId;
      setListError(null);
      const sorted = sortEntries(override);
      setEntries(sorted);
      props.onList?.(sorted);
      return;
    }
    const p = getPath();
    void refetch(p);
    const unsub = vfsSubscribe(p, () => void refetch(p));
    onCleanup(() => unsub());
  });

  const commit = (next: Set<string>): void => {
    setSelected(next);
    props.onSelectionChange?.(new Set(next));
  };

  const onTileClick = (entry: FolderEntry, e: MouseEvent): void => {
    const list = entries();
    const cur = new Set(selected());
    if (multi && e.shiftKey && anchor) {
      const ai = list.findIndex((x) => x.path === anchor);
      const bi = list.findIndex((x) => x.path === entry.path);
      if (ai >= 0 && bi >= 0) {
        cur.clear();
        const [lo, hi] = ai < bi ? [ai, bi] : [bi, ai];
        for (let i = lo; i <= hi; i++) cur.add(list[i].path);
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
    commit(cur);
  };

  function tile(entry: FolderEntry, isSel: boolean): ElementSpec {
    // A folder (or folder-aliasing) tile accepts dropped VFS paths so files can
    // be moved into it (e.g. a desktop icon dragged onto a Filer folder). Wired
    // only when the host opted in (onDropEntry) and the entry is a folder.
    const acceptsDrop = entry.type === "folder" && typeof props.onDropEntry === "function";
    // [data-path] / [data-type] / the [data-selected] selection hook (omitted on
    // an unselected tile) are set directly on the tile Box JSX.
    return (
      <Box
        style={TILE_STYLE}
        data-path={entry.path}
        data-type={entry.type}
        data-selected={isSel ? "" : undefined}
        // stopPropagation so the grid's empty-area click/menu doesn't also fire.
        onClick={(e: MouseEvent) => {
          e.stopPropagation();
          onTileClick(entry, e);
        }}
        onDoubleClick={(e: MouseEvent) => {
          e.stopPropagation();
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
        <Text style={NAME_STYLE}>{entry.label || entry.name}</Text>
      </Box>
    );
  }

  const mode = (): "icons" | "list" =>
    typeof props.viewMode === "function" ? props.viewMode() : (props.viewMode ?? "icons");

  // ICON grid — re-renders when entries() or selected() change (the insert slot
  // re-runs this). Full rebuild matches v1's refresh repaint; per-tile diffing is
  // a perf follow-up. The outer container owns the empty-area handlers.
  const iconGrid = (): ElementSpec => {
    const list = entries();
    const sel = selected();
    return (
      <Box style={GRID_STYLE}>{list.map((entry) => tile(entry, sel.has(entry.path)))}</Box>
    );
  };

  // LIST view — a Table (Name glyph+label / Kind / Size / Modified), matching
  // v1 buildListBody. Row click selects (multi via the event modifiers, same as
  // tiles), dblclick opens. Entries arrive folders-first (sortEntries); clicking
  // a column header re-sorts (Table's own 3-state sort), as in v1.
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
          <Text>{r.label || r.name}</Text>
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
  // Listing-failure placeholder — shown when vfs.list THREW (distinct from an
  // empty directory, which renders the normal empty grid/table). Centered, dim
  // alert-tinted copy, matching the token palette (--c-alert / --c-fg).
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
          {() => listError() ?? ""}
        </Text>
      </Box>
    );

  const listTable = (): ElementSpec =>
    (
      <Table
        columns={listColumns}
        data={() => entries()}
        onRowClick={(row: FolderEntry, _i: number, e: MouseEvent) => {
          e.stopPropagation();
          onTileClick(row, e);
        }}
        onRowDblClick={(row: FolderEntry) => props.onOpen?.(row)}
        isRowSelected={(row: FolderEntry) => selected().has(row.path)}
        style={{ flex: "1 1 auto", minHeight: 0 }}
      />
    );

  // [data-folder-view] is set directly on the outer Box JSX.
  return (
    <Box
      data-folder-view=""
      style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0, position: "relative", ...props.style }}
      // Empty-area click clears selection (icon mode only — list rows stop their
      // own click). Empty-area right-click → folder background menu (both modes;
      // tiles/rows that want their own menu stopPropagation it first).
      onClick={() => {
        if (mode() === "icons" && selected().size) {
          anchor = null;
          commit(new Set());
        }
      }}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        props.onContextMenu?.(null, e.clientX, e.clientY);
      }}
    >
      {/* Reactive child: the function survives as a function (inert jsx-runtime
          preserves function children), so the insert slot re-runs it on signal
          change — IDENTICAL to passing `children: () => …` to Box directly. */}
      {() => (listError() != null ? errorBody() : mode() === "list" ? listTable() : iconGrid())}
    </Box>
  );
}
