// Table — declarative data grid (spec §Widget catalog; the v2 port of v1's
// <cb-table>). Inert builder (no DOM): it owns an internal sort-state signal and
// returns an ElementSpec (a scrolling container Box whose single accessor child
// rebuilds the <table>/<thead>/<tbody> spec on sort / data change); the renderer
// realizes it. Lives in js/ui so apps + chrome import it without reaching into
// the DOM backend.
//
//   Table({
//     columns: [
//       { id: "name", header: "Name", accessor: r => r.name, width: 220 },
//       { id: "size", header: "Size", accessor: r => r.size, align: "right",
//         cell: r => formatBytes(r.size) },
//     ],
//     data: rows,                       // T[] | () => T[] (accessor → live data)
//     onRowClick: (row, i, e) => …,
//     isRowSelected: (row, i) => sel.has(row.id),   // → [data-selected] hook
//   })
//
// Click a sortable header to cycle asc → desc → unsorted (tanstack's 3-state
// default); the active column shows a chevron. Faithful port of css/cb-table.css
// (sticky tinted-opaque thead, odd-row stripe, hover, [data-selected] = v1's
// .is-selected). The <table>/<tr>/<td> tags are Box specs with `.tag` overridden
// host-side (same seam Window uses for its `cb-window` frame) — the inert-spec
// primitives are div/span only.
//
// DEFERRED (noted): column resize-drag, column reorder-drag, localStorage
// `persist`, and the tanstack-table engine (sort here is a plain accessor
// compare — enough for the folder list + most grids; tanstack returns when a
// consumer needs its column model). row-dblclick / contextmenu can be added by
// passing onRowClick siblings later.
import { createSignal as _createSignal } from "solid";
import { Box, Text } from "/js/ui/primitives.ts";
import { Icon } from "/js/ui/widgets/icon.tsx";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/ui/types.ts";

// Typed wrapper: the vendored solid.mjs has no accompanying .d.ts, so
// _createSignal resolves as any.  This wrapper restores the expected Signal<T>
// shape so callers never touch `any` and every subsequent `sort()` / `setSort`
// call is fully typed without casts.
function createSignal<T>(init: T): [get: () => T, set: (v: T) => void] {
  // _createSignal returns any[] from the untyped vendor mjs — narrowest correct cast.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return _createSignal(init) as [() => T, (v: T) => void];
}

// The narrowest type that the `<` / `>` comparison operators accept without
// error under strict.  An accessor returning a non-primitive (e.g. an object)
// would produce "[object Object]" comparisons — callers are expected to return
// a primitive per the interface doc.  We cast only at the comparison boundary,
// converting null/undefined to the empty string so the sort is stable and the
// `<` / `>` operators remain well-typed (they reject null/undefined under
// strictNullChecks).
type SortableValue = string | number | boolean;

export type TableAlign = "left" | "right" | "center";

export interface TableColumn<T> {
  id: string;
  header: string;
  // Sort value + default cell text. Omit for a non-sortable display-only column.
  accessor?: (row: T) => unknown;
  // Custom cell renderer; defaults to String(accessor(row)).
  cell?: (row: T) => WidgetTree;
  // Default true (false → header not clickable, no sort).
  sortable?: boolean;
  width?: number;
  align?: TableAlign;
}

export interface TableSort {
  columnId: string;
  dir: "asc" | "desc";
}

export interface TableProps<T> {
  columns: TableColumn<T>[];
  data: T[] | (() => T[]);
  // Global sort toggle (default true); a column's own `sortable` still wins.
  sortable?: boolean;
  initialSort?: TableSort;
  onRowClick?: (row: T, index: number, e: MouseEvent) => void;
  onRowDblClick?: (row: T, index: number, e: MouseEvent) => void;
  // true → the row carries [data-selected] (the v2 hook for v1's .is-selected).
  isRowSelected?: (row: T, index: number) => boolean;
  style?: StyleObject;
}

// ── Styles (faithful emotion port of css/cb-table.css) ───────────────────────
const SCROLL_STYLE: StyleObject = {
  display: "block",
  minWidth: 0,
  minHeight: 0,
  overflow: "auto",
  position: "relative",
};
const TABLE_STYLE: StyleObject = {
  width: "100%",
  borderCollapse: "collapse",
  fontFamily: "'VT323', monospace",
  fontSize: "15px",
  color: "rgb(var(--c-fg) / 0.9)",
  tableLayout: "fixed",
};
const TH_STYLE: StyleObject = {
  position: "sticky",
  top: 0,
  zIndex: 1,
  textAlign: "left",
  fontWeight: 600,
  padding: "2px 10px",
  // Opaque (bg-window) + accent tint so scrolled rows don't show through.
  backgroundColor: "var(--bg-window)",
  backgroundImage: "linear-gradient(rgb(var(--c-accent) / 0.12), rgb(var(--c-accent) / 0.12))",
  color: "rgb(var(--c-fg) / 0.95)",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
  userSelect: "none",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  boxSizing: "border-box",
};
const TH_SORTABLE: StyleObject = {
  cursor: "var(--cursor-pointer)",
  "&:hover": { backgroundImage: "linear-gradient(rgb(var(--c-accent) / 0.22), rgb(var(--c-accent) / 0.22))" },
};
const TR_STYLE: StyleObject = {
  borderBottom: "1px solid rgb(var(--c-accent) / 0.12)",
  // Order matters: selected > hover > odd-stripe (later same-specificity wins).
  "&:nth-child(odd)": { background: "rgb(var(--c-accent) / 0.04)" },
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)", cursor: "var(--cursor-pointer)" },
  "&[data-selected]": { background: "rgb(var(--c-accent) / 0.22)" },
};
const TD_STYLE: StyleObject = {
  padding: "4px 10px",
  verticalAlign: "middle",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  boxSizing: "border-box",
};
// v1 .cb-table-th-label — inline-block + middle so the label baseline aligns
// with the middle-aligned sort chevron beside it.
const TH_LABEL_STYLE: StyleObject = { display: "inline-block", verticalAlign: "middle" };
const SORT_IND_STYLE: StyleObject = { marginLeft: "4px", verticalAlign: "middle", opacity: 0.85 };

// A Box spec with its tag overridden to a table element. The inert-spec
// primitives are div/span only; Window uses the same `.tag =` seam for its
// `cb-window` frame. Box's style/attrs/on are tag-agnostic, so this is sound.
function tableTag(
  kind: "table" | "thead" | "tbody" | "tr" | "th" | "td",
  props: {
    style?: StyleObject;
    children?: WidgetTree;
    onClick?: (e: MouseEvent) => void;
    onDoubleClick?: (e: MouseEvent) => void;
    // Selection hook for a row — passed straight onto the JSX so Box forwards it
    // into the element's attrs (the documented data-* path), rather than the
    // caller mutating `spec.attrs` after build. `undefined` omits the attr.
    selected?: boolean;
  },
): ElementSpec {
  // Author the Box via JSX (same buildSpec path as a direct Box({...}) call), then
  // override its kind host-side — identical seam to Window's `frame.kind = "cb-window"`.
  const spec = (
    <Box
      style={props.style}
      onClick={props.onClick}
      onDoubleClick={props.onDoubleClick}
      data-selected={props.selected ? "" : undefined}
    >
      {props.children}
    </Box>
  );
  spec.kind = kind;
  return spec;
}

export function Table<T>(props: TableProps<T>): ElementSpec {
  const [sort, setSort] = createSignal<TableSort | null>(props.initialSort ?? null);
  const getData = (): T[] => (typeof props.data === "function" ? props.data() : props.data);

  const toggleSort = (colId: string): void => {
    const s = sort();
    if (!s || s.columnId !== colId) setSort({ columnId: colId, dir: "asc" });
    else if (s.dir === "asc") setSort({ columnId: colId, dir: "desc" });
    else setSort(null); // 3rd click clears (tanstack default)
  };

  const sortedRows = (): T[] => {
    const rows = getData().slice();
    const s = sort();
    if (!s) return rows;
    const col = props.columns.find((c) => c.id === s.columnId);
    if (!col?.accessor) return rows;
    const acc = col.accessor;
    // acc returns `unknown`; we need a comparable primitive for `<`/`>`.
    // Null / undefined values sort as empty string (stable, no operator error).
    const toSortable = (v: unknown): SortableValue =>
      // oxlint-disable-next-line typescript/consistent-type-assertions
      v == null ? "" : (v as SortableValue);
    rows.sort((a, b) => {
      const av = toSortable(acc(a));
      const bv = toSortable(acc(b));
      if (av < bv) return -1;
      if (av > bv) return 1;
      return 0;
    });
    if (s.dir === "desc") rows.reverse();
    return rows;
  };

  const headerCells = (): WidgetTree => {
    const s = sort();
    return props.columns.map((col) => {
      const sortable = col.sortable !== false && props.sortable !== false && !!col.accessor;
      const active = s !== null && s.columnId === col.id;
      const kids: WidgetTree[] = [<Text style={TH_LABEL_STYLE}>{col.header}</Text>];
      if (active) {
        // v1 uses the heavier `-2` chevron variants for the sort indicator
        // (css/cb-table.css: px-chevron-up-2 / px-chevron-down-2) — they read
        // more solid at the 12px sort-indicator size than the default glyphs.
        // `active` is only true when `s !== null`, so s.dir is safe here.
        kids.push(<Icon name={s.dir === "asc" ? "chevron-up-2" : "chevron-down-2"} size={12} style={SORT_IND_STYLE} />);
      }
      return tableTag("th", {
        style: {
          ...TH_STYLE,
          textAlign: col.align ?? "left",
          ...(col.width ? { width: `${col.width}px` } : {}),
          ...(sortable ? TH_SORTABLE : {}),
        },
        onClick: sortable ? () => toggleSort(col.id) : undefined,
        children: kids,
      });
    });
  };

  const bodyRows = (): WidgetTree => {
    const rows = sortedRows();
    return rows.map((row, i) => {
      const cells = props.columns.map((col) => {
        const content: WidgetTree = col.cell
          ? col.cell(row)
          : String(col.accessor ? (col.accessor(row) ?? "") : "");
        return tableTag("td", { style: { ...TD_STYLE, textAlign: col.align ?? "left" }, children: content });
      });
      const { onRowClick, onRowDblClick } = props;
      return tableTag("tr", {
        style: TR_STYLE,
        onClick: onRowClick ? (e: MouseEvent) => onRowClick(row, i, e) : undefined,
        onDoubleClick: onRowDblClick ? (e: MouseEvent) => onRowDblClick(row, i, e) : undefined,
        // [data-selected] is the v2 hook for v1's `tr.is-selected` (0.22 accent fill).
        selected: props.isRowSelected?.(row, i) ?? false,
        children: cells,
      });
    });
  };

  // The WHOLE table is the reactive child of the scroll container (a div, so the
  // insert marker is a valid text node — a stray text node inside <table>/<tr>
  // would be hoisted out by the parser). Rebuilds on sort OR data change.
  const table = (): ElementSpec =>
    tableTag("table", { style: TABLE_STYLE, children: [tableTag("thead", { children: tableTag("tr", { children: headerCells() }) }), tableTag("tbody", { children: bodyRows() })] });

  // The reactive `table` accessor is passed as a function child: the inert
  // jsx-runtime preserves function children, so the renderer's insert slot re-runs
  // it on sort/data change — IDENTICAL to passing `children: table` to Box directly.
  return (
    <Box scrollbar="default" style={{ ...SCROLL_STYLE, ...props.style }}>
      {table}
    </Box>
  );
}
