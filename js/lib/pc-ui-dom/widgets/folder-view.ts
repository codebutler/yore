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
// DEFERRED (noted, follow-up units): list/table view (needs a cb-table port),
// drag/drop + external file import, marquee rubber-band select, inline rename,
// alias/shared corner-mark overlays, arrow-key tile navigation.
import { createSignal, createEffect, onCleanup } from "/vendor/solid/solid.mjs";
import { Box, Text, Image } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.ts";
import { list as vfsList, subscribe as vfsSubscribe } from "/js/vfs/index.js";
import { glyphForEntry } from "/js/icon-glyph.js";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/lib/pc-ui/types.ts";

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
const GLYPH_BOX: StyleObject = {
  width: "28px",
  height: "28px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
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
function glyphChild(entry: FolderEntry): WidgetTree {
  const g = glyphForEntry(entry as never) as string | ComposedGlyph | null;
  if (typeof g === "string") return Icon({ name: g, size: 24 });
  if (g && typeof g === "object") {
    if (g.img) return Image({ src: g.img, alt: "", style: { width: "24px", height: "24px" } });
    if (g.avatarImg) {
      return Image({ src: g.avatarImg, alt: "", style: { width: "24px", height: "24px", borderRadius: "2px" } });
    }
    if (g.base) {
      const layers: WidgetTree[] = [Icon({ name: g.base, size: 24 })];
      if (g.inside) {
        layers.push(
          Icon({
            name: g.inside,
            size: 11,
            style: { position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)" },
          }),
        );
      }
      if (g.overlay) {
        layers.push(
          Icon({
            name: g.overlay,
            size: 12,
            color: "rgb(var(--c-accent))",
            style: { position: "absolute", right: "-2px", bottom: "-2px" },
          }),
        );
      }
      return Box({
        style: {
          position: "relative",
          width: "24px",
          height: "24px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        },
        children: layers,
      });
    }
  }
  return Box({ style: { width: "24px", height: "24px" } });
}

export function FolderView(props: FolderViewProps): ElementSpec {
  const getPath = (): string =>
    typeof props.path === "function" ? (props.path as () => string)() : props.path;
  const multi = !!props.multi;

  const [entries, setEntries] = createSignal([]);
  const [selected, setSelected] = createSignal(new Set());
  let anchor: string | null = null;

  // Stale-response guard: a slow vfs.list for a previous path must not clobber a
  // newer one. Each fetch tags itself; only the latest commits.
  let reqId = 0;
  const refetch = async (p: string): Promise<void> => {
    const my = ++reqId;
    let next: FolderEntry[] = [];
    try {
      next = (await vfsList(p)) as FolderEntry[];
    } catch {
      next = [];
    }
    if (my !== reqId) return;
    const sorted = sortEntries(next);
    setEntries(sorted);
    props.onList?.(sorted);
  };

  // Re-list + re-subscribe on every path change; clear selection (v1 navigate).
  createEffect(() => {
    const p = getPath();
    anchor = null;
    setSelected(new Set());
    void refetch(p);
    const unsub = vfsSubscribe(p, () => void refetch(p));
    onCleanup(() => unsub());
  });

  const commit = (next: Set<string>): void => {
    setSelected(next);
    props.onSelectionChange?.(new Set(next));
  };

  const onTileClick = (entry: FolderEntry, e: MouseEvent): void => {
    const list = entries() as FolderEntry[];
    const cur = new Set(selected() as Set<string>);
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
    const spec = Box({
      style: TILE_STYLE,
      // stopPropagation so the grid's empty-area click/menu doesn't also fire.
      onClick: (e: MouseEvent) => {
        e.stopPropagation();
        onTileClick(entry, e);
      },
      onDoubleClick: (e: MouseEvent) => {
        e.stopPropagation();
        props.onOpen?.(entry);
      },
      onContextMenu: (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        props.onContextMenu?.(entry, e.clientX, e.clientY);
      },
      children: [
        Box({ style: GLYPH_BOX, children: glyphChild(entry) }),
        Text({ style: NAME_STYLE, children: entry.label || entry.name }),
      ],
    });
    spec.attrs = {
      ...(spec.attrs ?? {}),
      "data-path": entry.path,
      "data-type": entry.type,
      ...(isSel ? { "data-selected": "" } : {}),
    };
    return spec;
  }

  // Reactive child: re-windows the whole grid when entries() or selected()
  // changes (the renderer's insert slot re-runs this). Full rebuild matches v1's
  // refresh-based repaint; targeted per-tile updates are a perf follow-up.
  const content = (): WidgetTree => {
    const list = entries() as FolderEntry[];
    const sel = selected() as Set<string>;
    return list.map((entry) => tile(entry, sel.has(entry.path)));
  };

  const grid = Box({
    style: { ...GRID_STYLE, ...(props.style ?? {}) },
    // Empty-area click clears selection; empty-area right-click → folder menu.
    // Tile handlers stopPropagation, so these only see clicks on the background.
    onClick: () => {
      if ((selected() as Set<string>).size) {
        anchor = null;
        commit(new Set());
      }
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      props.onContextMenu?.(null, e.clientX, e.clientY);
    },
    children: content,
  });
  grid.attrs = { ...(grid.attrs ?? {}), "data-folder-view": "" };
  return grid;
}
