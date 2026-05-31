// Table — pc-ui widget that stamps a real <table> data grid backed by
// @tanstack/table-core (sort / column resize / column drag-reorder /
// sticky thead, optional `persist="<key>"` localStorage state).
// Absorbed from the former <cb-table> custom element + css/cb-table.css
// pair: the imperative TanStack engine is unchanged; the surrounding
// custom-element shell is gone and the styling is inlined via the
// per-window emotion instance (`style: {...}` with nested selectors).
//
// Public surface (declarative — what apps SHOULD use):
//
//   Table({
//     variant?: "default" | "compact",         // reserved for future use
//     density?: "default" | "comfortable" | "compact",
//     columns?: ColSpec[] | () => ColSpec[],   // reactive
//     data?: any[] | () => any[],              // reactive
//     persist?: string,                        // localStorage key
//     onRowClick?: ({row, index, originalEvent}) => void,
//     onRowDoubleClick?: ({row, index, originalEvent}) => void,
//     rowClass?: (row, index) => string | null,
//     onRowEl?: (tr, row, index) => void,
//     className?: any, hidden?: any, ref?: any,
//   })
//
// Column spec (unchanged from cb-table):
//   id          — column id (required)
//   header      — string OR (ctx) => string|Node — header content
//   accessor    — (row) => value — used for sorting/filtering & default cell
//   cell        — (row, ctx) => string|Node — cell renderer (defaults to
//                  the accessor value formatted with String())
//   align       — 'left' | 'right' | 'center'
//   sortable    — default true
//   resizable   — default true
//   width       — initial pixel width (default 150)
//   minWidth    — default 40
//   maxWidth    — default Infinity
//
// Legacy IDL surface (preserved for code that still does
// `document.createElement("cb-table")` or `el.columns = ...` via a `ref`):
// the returned host element carries IDL setters/getters for `columns`,
// `data`, `persist`, `rowClass`, `onRowEl`, and a `refresh()` method.
// `row-click` and `row-dblclick` CustomEvents still bubble from the host
// so `el.addEventListener("row-click", …)` continues to work.
//
// Density variant (per STYLE-CONVENTIONS.md):
//   default     — current cb-table padding (header 2px 10px, body 4px 10px)
//   comfortable — taller rows (header 6px 12px, body 8px 12px)
//   compact     — tighter rows (header 1px 8px, body 2px 8px)

import { createEffect } from "solid-js";
import {
  createTable,
  getCoreRowModel,
  getSortedRowModel,
} from "../../../../vendor/tanstack-table/tanstack-table.mjs";
import { h } from "../renderer.js";
import { applyIconMaskStyle } from "../../pc-ui-recipes/icon.js";

// ── Persistence helpers (verbatim from cb-table.js) ──────────────────
// Apps opt in via `persist="<key>"`. Only sort, column widths, and
// column order are persisted — the bits a user actually customizes.

const PERSIST_PREFIX = "cb-table.";
function readPersist(key) {
  try {
    const raw = localStorage.getItem(PERSIST_PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writePersist(key, snap) {
  try {
    localStorage.setItem(PERSIST_PREFIX + key, JSON.stringify(snap));
  } catch {}
}

// ── TanStack default-state probe ─────────────────────────────────────
// `table.getState()` returns `options.state` directly — so any state we
// hand to createTable must contain every key any active feature looks
// up (columnPinning, columnSizingInfo, rowPinning, pagination, etc.).
// Rather than hard-code that shape (and have to track it across library
// versions), build a throwaway table once at module load and snapshot
// the fully-merged default state. `_freshState()` returns a deep clone
// so per-instance mutations stay isolated.
const _DEFAULT_STATE_PROBE = createTable({
  data: [],
  columns: [],
  initialState: {},
  state: {},
  onStateChange: () => {},
  getCoreRowModel: getCoreRowModel(),
  renderFallbackValue: null,
});
const _DEFAULT_STATE = _DEFAULT_STATE_PROBE.initialState;
function _freshState() {
  return JSON.parse(JSON.stringify(_DEFAULT_STATE));
}

// ── Density token table ──────────────────────────────────────────────
// Maps the density variant onto the emotion-style padding for thead/tbody.
// `default` matches the legacy cb-table.css exactly.
const DENSITY = {
  default: { th: "2px 10px", td: "4px 10px" },
  comfortable: { th: "6px 12px", td: "8px 12px" },
  compact: { th: "1px 8px", td: "2px 8px" },
};

// ── Table chrome style (translated from css/cb-table.css) ────────────
// Returns the `style: {…}` bag for the host <div>. emotion handles the
// nested `& thead th { … }` selectors so all the child styling lands
// inside the same per-window stylesheet that the rest of the widget
// tree writes to (i.e. the shadow root the app body lives in).
function tableHostStyle(density) {
  const dens = DENSITY[density] || DENSITY.default;
  return {
    display: "block",
    minWidth: 0,
    minHeight: 0,
    overflow: "auto",
    position: "relative",
    // The inner <table> — bare selector since the host class scopes it.
    "& > table": {
      width: "100%",
      borderCollapse: "collapse",
      fontFamily: "'VT323', monospace",
      fontSize: "15px",
      color: "rgb(var(--c-fg) / 0.9)",
      tableLayout: "fixed",
    },
    "& thead th": {
      // sticky on its own creates a positioning context for the absolute-
      // positioned resize handle child — no separate `position: relative`
      // needed.
      position: "sticky",
      top: 0,
      zIndex: 1,
      textAlign: "left",
      fontWeight: 600,
      padding: dens.th,
      // Sticky thead sits ON TOP of scrolled body rows — background MUST be
      // opaque so the rows beneath don't show through. Solid bg-window base
      // + accent-tint overlay = tinted-but-opaque.
      backgroundColor: "var(--bg-window)",
      backgroundImage:
        "linear-gradient(rgb(var(--c-accent) / 0.12), rgb(var(--c-accent) / 0.12))",
      color: "rgb(var(--c-fg) / 0.95)",
      borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
      userSelect: "none",
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
      boxSizing: "border-box",
    },
    "& thead th.cb-table-th-sortable": {
      cursor: "var(--cursor-pointer)",
    },
    "& thead th.cb-table-th-sortable:hover": {
      backgroundImage:
        "linear-gradient(rgb(var(--c-accent) / 0.22), rgb(var(--c-accent) / 0.22))",
    },
    "& thead th.cb-table-th-drag-over-left": {
      boxShadow: "inset 2px 0 0 0 rgb(var(--c-accent))",
    },
    "& thead th.cb-table-th-drag-over-right": {
      boxShadow: "inset -2px 0 0 0 rgb(var(--c-accent))",
    },
    "& .cb-table-th-label": {
      display: "inline-block",
      verticalAlign: "middle",
    },
    // Sort indicator: a real SVG glyph from icons.css, not a unicode arrow.
    "& .cb-table-sort-ind": {
      display: "inline-block",
      marginLeft: "4px",
      width: "12px",
      height: "12px",
      verticalAlign: "middle",
      opacity: 0.85,
    },
    // Resize handle — sits on the right edge of each header cell.
    "& .cb-table-resize-handle": {
      position: "absolute",
      top: 0,
      right: 0,
      width: "6px",
      height: "100%",
      cursor: "var(--cursor-col-resize)",
      userSelect: "none",
      touchAction: "none",
      background: "transparent",
    },
    "& .cb-table-resize-handle:hover, & .cb-table-resize-handle.is-resizing": {
      background: "rgb(var(--c-accent) / 0.5)",
    },
    "& tbody tr": {
      borderBottom: "1px solid rgb(var(--c-accent) / 0.12)",
    },
    "& tbody tr:nth-child(odd)": {
      background: "rgb(var(--c-accent) / 0.04)",
    },
    "& tbody tr:hover": {
      background: "rgb(var(--c-accent) / 0.1)",
      cursor: "var(--cursor-pointer)",
    },
    "& tbody tr.is-selected": {
      background: "rgb(var(--c-accent) / 0.22)",
    },
    "& tbody td": {
      padding: dens.td,
      verticalAlign: "middle",
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
      boxSizing: "border-box",
    },
  };
}

// ── Helpers ──────────────────────────────────────────────────────────

function specByCol(specs, id) {
  for (const s of specs) if (s.id === id) return s;
  return null;
}

function appendInto(host, value) {
  if (value == null) return;
  if (value instanceof Node) {
    host.appendChild(value);
    return;
  }
  host.textContent = String(value);
}

// ── Engine attached to the host element ──────────────────────────────
// Wires up TanStack table-core, persistence, drag-reorder, resize, and
// the imperative IDL setter surface that legacy consumers
// (folder-view, internals' direct-element creation, wire's
// rootsTable/etc. ref captures) depend on. Idempotent — calling twice
// on the same host is a no-op.

function installEngine(host) {
  if (/** @type {any} */ (host)._cbTableInstalled) return;
  /** @type {any} */ (host)._cbTableInstalled = true;

  const tableEl = document.createElement("table");
  const theadEl = document.createElement("thead");
  const tbodyEl = document.createElement("tbody");
  tableEl.appendChild(theadEl);
  tableEl.appendChild(tbodyEl);
  host.appendChild(tableEl);

  /** @type {any[]} */
  let columns = [];
  /** @type {any[]} */
  let data = [];
  let state = _freshState();
  /** @type {any} */
  let table = null;
  /** @type {string|null} */
  let persistKey = null;
  let persistLoaded = false;
  /** @type {string|null} */
  let dragColId = null;
  let resizing = false;
  /** @type {((row: any, i: number) => string | null) | null} */
  let rowClass = null;
  /** @type {((tr: HTMLTableRowElement, row: any, i: number) => void) | null} */
  let onRowEl = null;

  // Clear the resize flag on any mouseup/touchend anywhere — the
  // resize handler attaches its own document-level listeners, so we
  // don't get a direct notification here. Listening at window level
  // catches the end of any resize drag.
  const endResize = () => {
    resizing = false;
  };
  window.addEventListener("mouseup", endResize);
  window.addEventListener("touchend", endResize);
  window.addEventListener("touchcancel", endResize);

  function loadPersist() {
    if (!persistKey || persistLoaded) return;
    const stored = readPersist(persistKey);
    if (stored) {
      if (Array.isArray(stored.sorting)) state.sorting = stored.sorting;
      if (stored.columnSizing && typeof stored.columnSizing === "object") {
        state.columnSizing = stored.columnSizing;
      }
      if (Array.isArray(stored.columnOrder)) state.columnOrder = stored.columnOrder;
    }
    persistLoaded = true;
  }

  function savePersist() {
    if (!persistKey) return;
    writePersist(persistKey, {
      sorting: state.sorting,
      columnSizing: state.columnSizing,
      columnOrder: state.columnOrder,
    });
  }

  function clearDragClasses(th) {
    th.classList.remove("cb-table-th-drag-over-left", "cb-table-th-drag-over-right");
  }

  function onColDragStart(e, id) {
    dragColId = id;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", id);
    }
  }
  function onColDragOver(e, th) {
    if (!dragColId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const rect = th.getBoundingClientRect();
    const before = e.clientX - rect.left < rect.width / 2;
    clearDragClasses(th);
    th.classList.add(before ? "cb-table-th-drag-over-left" : "cb-table-th-drag-over-right");
  }
  function onColDrop(e, targetId, th) {
    e.preventDefault();
    const dragged = dragColId;
    clearDragClasses(th);
    if (!dragged || dragged === targetId) {
      dragColId = null;
      return;
    }
    // Compute new visible column order, then commit through tanstack.
    if (!table) {
      dragColId = null;
      return;
    }
    const order = table.getAllLeafColumns().map((c) => c.id);
    const fromIdx = order.indexOf(dragged);
    if (fromIdx < 0) {
      dragColId = null;
      return;
    }
    order.splice(fromIdx, 1);
    let toIdx = order.indexOf(targetId);
    if (toIdx < 0) toIdx = order.length;
    const rect = th.getBoundingClientRect();
    const insertAfter = e.clientX - rect.left >= rect.width / 2;
    if (insertAfter) toIdx += 1;
    order.splice(toIdx, 0, dragged);
    table.setColumnOrder(order);
    dragColId = null;
  }
  function endColDrag() {
    dragColId = null;
    for (const th of theadEl.querySelectorAll("th")) clearDragClasses(th);
  }

  function rebuild() {
    if (columns.length === 0) {
      while (theadEl.firstChild) theadEl.removeChild(theadEl.firstChild);
      while (tbodyEl.firstChild) tbodyEl.removeChild(tbodyEl.firstChild);
      return;
    }

    const specs = columns;
    const tsColumns = specs.map((c) => {
      const accessor = c.accessor || ((row) => row?.[c.id]);
      return {
        id: c.id,
        accessorFn: accessor,
        header: typeof c.header === "function" ? c.header : () => c.header ?? "",
        cell: (info) => {
          if (c.cell) return c.cell(info.row.original, info);
          const v = info.getValue();
          return v == null ? "" : v;
        },
        enableSorting: c.sortable !== false,
        enableResizing: c.resizable !== false,
        size: c.width || 150,
        minSize: c.minWidth || 40,
        maxSize: c.maxWidth || Number.MAX_SAFE_INTEGER,
      };
    });

    table = createTable({
      data,
      columns: tsColumns,
      state,
      onStateChange: (updater) => {
        const next = typeof updater === "function" ? updater(state) : updater;
        state = next;
        // `table.getState()` returns `options.state` by reference, so we
        // must mirror the new state into options or the memoized row
        // models (sort, filter, etc.) still see the previous value.
        table.setOptions((prev) => ({ ...prev, state: next }));
        savePersist();
        render();
      },
      getCoreRowModel: getCoreRowModel(),
      getSortedRowModel: getSortedRowModel(),
      enableSorting: true,
      enableColumnResizing: true,
      columnResizeMode: "onChange",
      renderFallbackValue: null,
    });

    render();
  }

  function render() {
    if (!table) return;

    // Head.
    while (theadEl.firstChild) theadEl.removeChild(theadEl.firstChild);
    for (const headerGroup of table.getHeaderGroups()) {
      const tr = document.createElement("tr");
      for (const header of headerGroup.headers) {
        const th = document.createElement("th");
        th.style.width = header.getSize() + "px";
        const spec = specByCol(columns, header.column.id);
        if (spec?.align) th.style.textAlign = spec.align;

        const label = document.createElement("span");
        label.className = "cb-table-th-label";
        const ctx = header.getContext();
        const headerOut =
          typeof header.column.columnDef.header === "function"
            ? header.column.columnDef.header(ctx)
            : header.column.columnDef.header;
        appendInto(label, headerOut);
        th.appendChild(label);

        if (header.column.getCanSort()) {
          th.classList.add("cb-table-th-sortable");
          const sorted = header.column.getIsSorted();
          if (sorted) {
            const ind = document.createElement("span");
            ind.classList.add("cb-table-sort-ind");
            // SVG glyph painted as a mask via applyIconMaskStyle — never
            // unicode arrows. The -2 variants are heavier / more solid
            // than the default, which reads better at the sort
            // indicator's small render size.
            applyIconMaskStyle(ind, sorted === "asc" ? "chevron-up-2" : "chevron-down-2");
            th.appendChild(ind);
          }
          th.addEventListener("click", (e) => {
            const target = /** @type {HTMLElement} */ (e.target);
            if (target.classList.contains("cb-table-resize-handle")) return;
            header.column.toggleSorting();
          });
        }

        if (header.column.getCanResize()) {
          const handle = document.createElement("div");
          handle.className = "cb-table-resize-handle";
          // The th itself is draggable=true (for column reorder). The
          // resize handle has to opt out — otherwise HTML5 drag-and-drop
          // sees a child mousedown on a draggable ancestor and starts
          // the column-drag instead of letting the resize handler run.
          handle.setAttribute("draggable", "false");
          if (header.column.getIsResizing()) handle.classList.add("is-resizing");
          const resizeHandler = header.getResizeHandler();
          const startResize = (e) => {
            // Set the flag BEFORE invoking the resize handler so the
            // th's dragstart sees it on the next mousemove and bails.
            // (dragstart's `e.target` is the source th, not the
            // mousedown element, so we can't detect this from the
            // event alone.)
            resizing = true;
            e.stopPropagation();
            resizeHandler(e);
          };
          handle.addEventListener("mousedown", startResize);
          handle.addEventListener("touchstart", startResize);
          th.appendChild(handle);
        }

        // Drag-to-reorder. Each header is draggable; dropping over
        // another header inserts the dragged column before/after the
        // target depending on which half of the cell the drop landed in.
        th.setAttribute("draggable", "true");
        th.dataset.colId = header.column.id;
        th.addEventListener("dragstart", (e) => {
          // If the resize handle's mousedown set the resize flag,
          // we're in a column-resize drag — cancel the reorder drag.
          if (resizing) {
            e.preventDefault();
            return;
          }
          onColDragStart(e, header.column.id);
        });
        th.addEventListener("dragover", (e) => onColDragOver(e, th));
        th.addEventListener("dragleave", () => clearDragClasses(th));
        th.addEventListener("drop", (e) => onColDrop(e, header.column.id, th));
        th.addEventListener("dragend", () => endColDrag());

        tr.appendChild(th);
      }
      theadEl.appendChild(tr);
    }

    // Body.
    while (tbodyEl.firstChild) tbodyEl.removeChild(tbodyEl.firstChild);
    const rows = table.getRowModel().rows;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const tr = document.createElement("tr");
      if (rowClass) {
        const cls = rowClass(row.original, i);
        if (cls) for (const c of String(cls).split(/\s+/)) if (c) tr.classList.add(c);
      }
      tr.addEventListener("click", (ev) => {
        host.dispatchEvent(
          new CustomEvent("row-click", {
            detail: { row: row.original, index: i, originalEvent: ev },
            bubbles: true,
          }),
        );
      });
      tr.addEventListener("dblclick", (ev) => {
        host.dispatchEvent(
          new CustomEvent("row-dblclick", {
            detail: { row: row.original, index: i, originalEvent: ev },
            bubbles: true,
          }),
        );
      });
      for (const cell of row.getVisibleCells()) {
        const td = document.createElement("td");
        td.style.width = cell.column.getSize() + "px";
        const spec = specByCol(columns, cell.column.id);
        if (spec?.align) td.style.textAlign = spec.align;
        const ctx = cell.getContext();
        const out = cell.column.columnDef.cell(ctx);
        appendInto(td, out);
        tr.appendChild(td);
      }
      tbodyEl.appendChild(tr);
      if (onRowEl) onRowEl(tr, row.original, i);
    }
  }

  // ── IDL surface on the host (legacy compatibility) ────────────────
  // Mirrors the old <cb-table> property API so consumers that still
  // grab the element via `ref` (or via `document.createElement` in
  // folder-view / internals' direct creators) can keep using
  // `el.columns = …; el.data = …; el.persist = …;` unchanged.
  Object.defineProperty(host, "columns", {
    configurable: true,
    get: () => columns,
    set: (v) => {
      columns = Array.isArray(v) ? v : [];
      rebuild();
    },
  });
  Object.defineProperty(host, "data", {
    configurable: true,
    get: () => data,
    set: (v) => {
      data = Array.isArray(v) ? v : [];
      rebuild();
    },
  });
  Object.defineProperty(host, "persist", {
    configurable: true,
    get: () => persistKey,
    set: (v) => {
      persistKey = v == null ? null : String(v);
      persistLoaded = false;
      loadPersist();
      rebuild();
    },
  });
  Object.defineProperty(host, "rowClass", {
    configurable: true,
    get: () => rowClass,
    set: (fn) => {
      rowClass = typeof fn === "function" ? fn : null;
      render();
    },
  });
  Object.defineProperty(host, "onRowEl", {
    configurable: true,
    get: () => onRowEl,
    set: (fn) => {
      onRowEl = typeof fn === "function" ? fn : null;
      render();
    },
  });
  /** @type {any} */ (host).refresh = render;
  // Expose the live tanstack table object — folder-view reads
  // `table._table?.getRowModel?.()` for shift-range selection. Keep
  // the name from the old cb-table for compatibility.
  Object.defineProperty(host, "_table", {
    configurable: true,
    get: () => table,
  });
}

// ── Public widget ────────────────────────────────────────────────────

/**
 * @param {{
 *   variant?: "default" | "compact",
 *   density?: "default" | "comfortable" | "compact",
 *   columns?: any, data?: any, persist?: string,
 *   onRowClick?: (detail: {row: any, index: number, originalEvent?: Event}) => void,
 *   onRowDoubleClick?: (detail: {row: any, index: number, originalEvent?: Event}) => void,
 *   rowClass?: (row: any, index: number) => string | null,
 *   onRowEl?: (tr: HTMLTableRowElement, row: any, index: number) => void,
 *   className?: any, hidden?: any, ref?: any,
 * }} props
 */
export function Table(props) {
  const {
    density,
    columns,
    data,
    persist,
    onRowClick,
    onRowDoubleClick,
    rowClass,
    onRowEl,
    className,
    hidden,
    ref,
  } = props || {};
  return h("box", {
    style: tableHostStyle(density),
    class: className,
    hidden,
    ref: (el) => {
      installEngine(el);

      // Imperative seed for static-shape props (the engine's IDL
      // setters fire `rebuild`, so we can bind them in any order).
      if (persist !== undefined) /** @type {any} */ (el).persist = persist;
      if (rowClass !== undefined) /** @type {any} */ (el).rowClass = rowClass;
      if (onRowEl !== undefined) /** @type {any} */ (el).onRowEl = onRowEl;

      // Reactive setters — mirror prop changes onto the IDL surface so
      // signal-driven `columns()` / `data()` thunks re-rebuild.
      if (columns !== undefined) {
        createEffect(() => {
          /** @type {any} */ (el).columns =
            typeof columns === "function" ? columns() : columns;
        });
      }
      if (data !== undefined) {
        createEffect(() => {
          /** @type {any} */ (el).data = typeof data === "function" ? data() : data;
        });
      }

      // Callback wiring — the engine still dispatches CustomEvents, so
      // both the declarative callback AND `el.addEventListener("row-click")`
      // continue to fire.
      if (onRowClick) {
        el.addEventListener("row-click", (e) =>
          onRowClick(/** @type {any} */ (e).detail),
        );
      }
      if (onRowDoubleClick) {
        el.addEventListener("row-dblclick", (e) =>
          onRowDoubleClick(/** @type {any} */ (e).detail),
        );
      }

      if (typeof ref === "function") ref(el);
    },
  });
}

// ── Legacy imperative factory ────────────────────────────────────────
// Some pre-pc-ui callers build the table outside any render scope
// (folder-view's list mode, internals' direct-element creators). They
// previously did `document.createElement("cb-table")` and got back a
// fully-installed custom element. To keep those paths working without
// requiring a refactor of every caller, `createTableElement()` returns
// a fully-installed host <div> with the same IDL surface AND uses a
// globally-injected stylesheet (no emotion instance needed) keyed off
// a stable `.cb-table-legacy` class. The legacy sheet is also exposed
// as a constructable stylesheet so consumers can adopt it into a shadow
// root manually if needed.

let _legacyCssInstalled = false;
const LEGACY_CLASS = "cb-table-legacy";
/** @type {CSSStyleSheet | null} */
let legacySheet = null;

function legacyCssText() {
  const dens = DENSITY.default;
  return `
.${LEGACY_CLASS} {
  display: block;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  position: relative;
}
.${LEGACY_CLASS} > table {
  width: 100%;
  border-collapse: collapse;
  font-family: 'VT323', monospace;
  font-size: 15px;
  color: rgb(var(--c-fg) / 0.9);
  table-layout: fixed;
}
.${LEGACY_CLASS} thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  text-align: left;
  font-weight: 600;
  padding: ${dens.th};
  background-color: var(--bg-window);
  background-image: linear-gradient(rgb(var(--c-accent) / 0.12), rgb(var(--c-accent) / 0.12));
  color: rgb(var(--c-fg) / 0.95);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.4);
  user-select: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-sizing: border-box;
}
.${LEGACY_CLASS} thead th.cb-table-th-sortable { cursor: var(--cursor-pointer); }
.${LEGACY_CLASS} thead th.cb-table-th-sortable:hover {
  background-image: linear-gradient(rgb(var(--c-accent) / 0.22), rgb(var(--c-accent) / 0.22));
}
.${LEGACY_CLASS} thead th.cb-table-th-drag-over-left {
  box-shadow: inset 2px 0 0 0 rgb(var(--c-accent));
}
.${LEGACY_CLASS} thead th.cb-table-th-drag-over-right {
  box-shadow: inset -2px 0 0 0 rgb(var(--c-accent));
}
.${LEGACY_CLASS} .cb-table-th-label { display: inline-block; vertical-align: middle; }
.${LEGACY_CLASS} .cb-table-sort-ind {
  display: inline-block;
  margin-left: 4px;
  width: 12px;
  height: 12px;
  vertical-align: middle;
  opacity: 0.85;
}
.${LEGACY_CLASS} .cb-table-resize-handle {
  position: absolute;
  top: 0;
  right: 0;
  width: 6px;
  height: 100%;
  cursor: var(--cursor-col-resize);
  user-select: none;
  touch-action: none;
  background: transparent;
}
.${LEGACY_CLASS} .cb-table-resize-handle:hover,
.${LEGACY_CLASS} .cb-table-resize-handle.is-resizing {
  background: rgb(var(--c-accent) / 0.5);
}
.${LEGACY_CLASS} tbody tr { border-bottom: 1px solid rgb(var(--c-accent) / 0.12); }
.${LEGACY_CLASS} tbody tr:nth-child(odd) { background: rgb(var(--c-accent) / 0.04); }
.${LEGACY_CLASS} tbody tr:hover { background: rgb(var(--c-accent) / 0.1); cursor: var(--cursor-pointer); }
.${LEGACY_CLASS} tbody tr.is-selected { background: rgb(var(--c-accent) / 0.22); }
.${LEGACY_CLASS} tbody td {
  padding: ${dens.td};
  vertical-align: middle;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-sizing: border-box;
}
`;
}

function installLegacyCss() {
  if (_legacyCssInstalled) return;
  _legacyCssInstalled = true;
  if (typeof document === "undefined") return;
  const text = legacyCssText();
  const style = document.createElement("style");
  style.setAttribute("data-cb-table-legacy", "");
  style.textContent = text;
  document.head.appendChild(style);
  if (typeof CSSStyleSheet === "function") {
    try {
      legacySheet = new CSSStyleSheet();
      legacySheet.replaceSync(text);
    } catch {
      legacySheet = null;
    }
  }
}

/**
 * Returns the constructable legacy stylesheet (built lazily, shared across
 * adopters). Used by `js/app-styles.js` so the bare-class selectors
 * (`.cb-table-legacy thead th { … }`) match inside every app's shadow
 * root — required for any non-pc-ui-mounted table host (folder-view,
 * internals' direct-element creators).
 */
export function tableLegacySheet() {
  installLegacyCss();
  return legacySheet;
}

/**
 * Imperative table factory for non-pc-ui callers. Returns a fully-installed
 * host element with the same IDL surface as the old <cb-table> custom
 * element (`columns`/`data`/`persist`/`rowClass`/`onRowEl`/`refresh()`)
 * and the same CustomEvent dispatch (`row-click`/`row-dblclick`). Use
 * when you can't (or don't want to) reach for the pc-ui `Table()` widget
 * — e.g. when constructing the element outside any render scope, or
 * inside a synchronous DOM builder.
 */
export function createTableElement() {
  installLegacyCss();
  const host = document.createElement("div");
  host.classList.add(LEGACY_CLASS);
  installEngine(host);
  return /** @type {any} */ (host);
}
