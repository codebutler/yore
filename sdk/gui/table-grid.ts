// table-grid.ts — the extracted <yore-table> engine as a plain, DOM-owning
// factory instead of a custom element. Phase 2d of the shell-migration epic:
// un-wraps sdk/gui/toolkit.ts's `DataTable` widget off the `<yore-table>`
// custom element (retired) by lifting its @tanstack/table-core state engine
// + render loop into `createTableGrid(host, opts)`, so BOTH the toolkit
// widget AND the one remaining raw consumer (js/folder-view.js's list mode)
// share the exact same engine without a custom-element registration.
//
// `createTableGrid(host)` renders `<table class="yore-table-el">` (thead +
// tbody) INTO `host` and adds `host.yore-table-host` — the same DOM shape
// `<yore-table>` used to produce, so the yore-table rules (js/app-styles.js's
// `cbTableSheet()`, a base sheet adopted into every app root) style it with
// no per-caller plumbing. Row click/dblclick report through `opts.onRowClick`/
// `onRowDblClick` callbacks (row value + index + the real MouseEvent) —
// no CustomEvent indirection; a raw DOM consumer that wants the click
// event itself (folder-view's context-menu / drag wiring) reads it off the
// callback's `ev` argument or listens on `.host` directly like any element.
//
// Column spec fields mirror the retired element's `columns` setter:
//   id          — column id (required)
//   header      — string OR (ctx) => string|Node — header content
//   accessor    — (row) => value — used for sorting & the default cell
//   cell        — (row, ctx) => string|Node — cell renderer (defaults to
//                  the accessor value formatted with String())
//   align       — 'left' | 'right' | 'center'
//   sortable    — default true
//   resizable   — default true
//   width       — initial pixel width (default 150)
//   minWidth    — default 40
//   maxWidth    — default Infinity
//
// State that mutates while running (sort, column widths, column order) is
// held internally; the render loop replays it on every `setColumns`/
// `setData`/`refresh` call.

import {
  createTable,
  getCoreRowModel,
  getSortedRowModel,
} from "../../vendor/tanstack-table/tanstack-table.mjs";
import type {
  Cell,
  CellContext,
  ColumnDef,
  Header,
  Row,
  Table,
  TableState,
  Updater,
} from "@tanstack/table-core";

export interface TableGridColumn<T = unknown> {
  readonly id: string;
  readonly header?: string;
  readonly accessor?: (row: T) => unknown;
  /** Custom cell content — defaults to the accessor value, stringified. The
   *  `ctx` (tanstack cell context) is passed through for callers that need
   *  it; most callers only use `row`. */
  readonly cell?: (row: T, ctx: CellContext<T, unknown>) => string | Node;
  readonly align?: "left" | "right" | "center";
  readonly sortable?: boolean;
  readonly resizable?: boolean;
  readonly width?: number;
  readonly minWidth?: number;
  readonly maxWidth?: number;
}

export interface TableGridRowClickInfo {
  readonly shift: boolean;
  readonly ctrlOrMeta: boolean;
}

export interface TableGridOpts<T = unknown> {
  onRowClick?: (row: T, index: number, info: TableGridRowClickInfo) => void;
  onRowDblClick?: (row: T, index: number) => void;
}

export interface TableGridController<T = unknown> {
  /** The scroll-container host passed to `createTableGrid` — append this,
   *  not any internal element, when placing the grid in the DOM. */
  readonly host: HTMLElement;
  setColumns(cols: readonly TableGridColumn<T>[]): void;
  setData(rows: readonly T[]): void;
  setRowClass(fn: ((row: T, i: number) => string | null) | null): void;
  setOnRowEl(fn: ((tr: HTMLTableRowElement, row: T, i: number) => void) | null): void;
  setPersist(key: string | null): void;
  /** Force a DOM re-render without touching columns/data (e.g. after
   *  mutating rowClass inputs out-of-band). */
  refresh(): void;
  /** Currently-sorted row originals, in on-screen order — replaces reaching
   *  into `._table.getRowModel().rows`. */
  getVisibleRows(): T[];
  /** Removes the window-level resize-end listeners and clears the host. */
  destroy(): void;
}

// `table.getState()` returns `options.state` directly — so any state we
// hand to createTable must contain every key any active feature looks up
// (columnPinning, columnSizingInfo, rowPinning, pagination, etc.). Rather
// than hard-code that shape (and have to track it across library
// versions), build a throwaway table once at module load and snapshot the
// fully-merged default state it constructs. `freshState()` returns a deep
// clone so per-instance mutations stay isolated.
const DEFAULT_STATE_PROBE = createTable<unknown>({
  data: [],
  columns: [],
  initialState: {},
  state: {},
  onStateChange: () => {},
  getCoreRowModel: getCoreRowModel(),
  renderFallbackValue: null,
});
const DEFAULT_STATE: TableState = DEFAULT_STATE_PROBE.initialState;
function freshState(): TableState {
  return JSON.parse(JSON.stringify(DEFAULT_STATE)) as TableState;
}

// Persistence helpers — callers opt in via `setPersist(key)` (e.g.
// "internals.processes"). Only the bits a user actually customizes are
// persisted: sort, column widths, column order.
const PERSIST_PREFIX = "yore-table.";
interface PersistSnapshot {
  sorting?: TableState["sorting"];
  columnSizing?: TableState["columnSizing"];
  columnOrder?: TableState["columnOrder"];
}
function readPersist(key: string): PersistSnapshot | null {
  try {
    const raw = localStorage.getItem(PERSIST_PREFIX + key);
    return raw ? (JSON.parse(raw) as PersistSnapshot) : null;
  } catch {
    return null;
  }
}
function writePersist(key: string, snap: PersistSnapshot): void {
  try {
    localStorage.setItem(PERSIST_PREFIX + key, JSON.stringify(snap));
  } catch {
    // localStorage unavailable (private mode, quota) — persistence is
    // best-effort, never fatal.
  }
}

function specByCol<T>(specs: readonly TableGridColumn<T>[], id: string): TableGridColumn<T> | null {
  for (const s of specs) if (s.id === id) return s;
  return null;
}

function appendInto(host: HTMLElement, value: string | Node | null | undefined): void {
  if (value == null) return;
  if (value instanceof Node) {
    host.appendChild(value);
    return;
  }
  host.textContent = String(value);
}

export function createTableGrid<T = unknown>(
  host: HTMLElement,
  opts: TableGridOpts<T> = {},
): TableGridController<T> {
  host.classList.add("yore-table-host");

  const tableEl = document.createElement("table");
  tableEl.className = "yore-table-el";
  const theadEl = document.createElement("thead");
  const tbodyEl = document.createElement("tbody");
  tableEl.appendChild(theadEl);
  tableEl.appendChild(tbodyEl);
  host.appendChild(tableEl);

  let columns: readonly TableGridColumn<T>[] = [];
  let data: readonly T[] = [];
  let state: TableState = freshState();
  let table: Table<T> | null = null;
  let persistKey: string | null = null;
  let persistLoaded = false;
  let dragColId: string | null = null;
  let rowClassFn: ((row: T, i: number) => string | null) | null = null;
  let onRowElFn: ((tr: HTMLTableRowElement, row: T, i: number) => void) | null = null;
  let resizing = false;

  function loadPersist(): void {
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

  function savePersist(): void {
    if (!persistKey) return;
    writePersist(persistKey, {
      sorting: state.sorting,
      columnSizing: state.columnSizing,
      columnOrder: state.columnOrder,
    });
  }

  function clearDragClasses(th: HTMLElement): void {
    th.classList.remove("yore-table-th-drag-over-left", "yore-table-th-drag-over-right");
  }
  function onColDragStart(e: DragEvent, id: string): void {
    dragColId = id;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", id);
    }
  }
  function onColDragOver(e: DragEvent, th: HTMLElement): void {
    if (!dragColId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const rect = th.getBoundingClientRect();
    const before = e.clientX - rect.left < rect.width / 2;
    clearDragClasses(th);
    th.classList.add(before ? "yore-table-th-drag-over-left" : "yore-table-th-drag-over-right");
  }
  function onColDrop(e: DragEvent, targetId: string, th: HTMLElement): void {
    e.preventDefault();
    const dragged = dragColId;
    clearDragClasses(th);
    if (!dragged || dragged === targetId) {
      dragColId = null;
      return;
    }
    const t = table;
    if (!t) {
      dragColId = null;
      return;
    }
    const order = t.getAllLeafColumns().map((c) => c.id);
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
    t.setColumnOrder(order);
    dragColId = null;
  }
  function endColDrag(): void {
    dragColId = null;
    for (const th of theadEl.querySelectorAll("th")) clearDragClasses(th);
  }

  // The resize handler attaches its own document-level listeners, so we
  // don't get a direct notification when a resize drag ends — clear the
  // flag on any mouseup/touchend anywhere.
  const endResize = (): void => {
    resizing = false;
  };
  window.addEventListener("mouseup", endResize);
  window.addEventListener("touchend", endResize);
  window.addEventListener("touchcancel", endResize);

  function rebuild(): void {
    if (columns.length === 0) {
      while (theadEl.firstChild) theadEl.removeChild(theadEl.firstChild);
      while (tbodyEl.firstChild) tbodyEl.removeChild(tbodyEl.firstChild);
      table = null;
      return;
    }

    const specs = columns;
    const tsColumns: ColumnDef<T, unknown>[] = specs.map((c) => {
      const accessor =
        c.accessor || ((row: T): unknown => (row as Record<string, unknown>)?.[c.id]);
      return {
        id: c.id,
        accessorFn: accessor,
        header: typeof c.header === "function" ? c.header : () => c.header ?? "",
        cell: (info) => {
          if (c.cell) return c.cell(info.row.original, info);
          const v = info.getValue();
          return v == null ? "" : (v as string);
        },
        enableSorting: c.sortable !== false,
        enableResizing: c.resizable !== false,
        size: c.width || 150,
        minSize: c.minWidth || 40,
        maxSize: c.maxWidth || Number.MAX_SAFE_INTEGER,
      };
    });

    table = createTable<T>({
      data: data as T[],
      columns: tsColumns,
      state,
      onStateChange: (updater: Updater<TableState>) => {
        const next = typeof updater === "function" ? updater(state) : updater;
        state = next;
        // `table.getState()` returns `options.state` by reference, so we
        // must mirror the new state into options or the memoized row
        // models (sort, filter, etc.) still see the previous value.
        table?.setOptions((prev) => ({ ...prev, state: next }));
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

  function render(): void {
    const t = table;
    if (!t) return;

    // Head.
    while (theadEl.firstChild) theadEl.removeChild(theadEl.firstChild);
    for (const headerGroup of t.getHeaderGroups()) {
      const tr = document.createElement("tr");
      for (const header of headerGroup.headers as Header<T, unknown>[]) {
        const th = document.createElement("th");
        th.style.width = header.getSize() + "px";
        const spec = specByCol(columns, header.column.id);
        if (spec?.align) th.style.textAlign = spec.align;

        const label = document.createElement("span");
        label.className = "yore-table-th-label";
        const ctx = header.getContext();
        const headerDef = header.column.columnDef.header;
        const headerOut = typeof headerDef === "function" ? headerDef(ctx) : headerDef;
        appendInto(label, headerOut as string | Node);
        th.appendChild(label);

        if (header.column.getCanSort()) {
          th.classList.add("yore-table-th-sortable");
          const sorted = header.column.getIsSorted();
          if (sorted) {
            const ind = document.createElement("span");
            // SVG glyph from icons.css — never unicode arrows. The -2
            // variants are heavier/more solid than the default, which
            // reads better at the sort-indicator's small render size.
            ind.className =
              "yore-table-sort-ind px-icon " +
              (sorted === "asc" ? "px-chevron-up-2" : "px-chevron-down-2");
            th.appendChild(ind);
          }
          th.addEventListener("click", (e) => {
            const target = e.target as HTMLElement;
            if (target.classList.contains("yore-table-resize-handle")) return;
            header.column.toggleSorting();
          });
        }

        if (header.column.getCanResize()) {
          const handle = document.createElement("div");
          handle.className = "yore-table-resize-handle";
          // The th itself is draggable=true (for column reorder). The
          // resize handle has to opt out — otherwise HTML5 drag-and-drop
          // sees a child mousedown on a draggable ancestor and starts
          // the column-drag instead of letting the resize handler run.
          handle.setAttribute("draggable", "false");
          if (header.column.getIsResizing()) handle.classList.add("is-resizing");
          const resizeHandler = header.getResizeHandler();
          const startResize = (e: Event): void => {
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

        // Drag-to-reorder. Each header is draggable; dropping over another
        // header inserts the dragged column before/after the target
        // depending on which half of the cell the drop landed in.
        th.setAttribute("draggable", "true");
        th.dataset.colId = header.column.id;
        th.addEventListener("dragstart", (e) => {
          // If the resize handle's mousedown set the resize flag, we're
          // in a column-resize drag — cancel the reorder drag.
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
    const rows = t.getRowModel().rows as Row<T>[];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const tr = document.createElement("tr");
      if (rowClassFn) {
        const cls = rowClassFn(row.original, i);
        if (cls) for (const c of String(cls).split(/\s+/)) if (c) tr.classList.add(c);
      }
      tr.addEventListener("click", (ev) => {
        opts.onRowClick?.(row.original, i, {
          shift: ev.shiftKey,
          ctrlOrMeta: ev.ctrlKey || ev.metaKey,
        });
      });
      tr.addEventListener("dblclick", () => {
        opts.onRowDblClick?.(row.original, i);
      });
      for (const cell of row.getVisibleCells() as Cell<T, unknown>[]) {
        const td = document.createElement("td");
        td.style.width = cell.column.getSize() + "px";
        const spec = specByCol(columns, cell.column.id);
        if (spec?.align) td.style.textAlign = spec.align;
        const ctx = cell.getContext();
        const cellDef = cell.column.columnDef.cell as ((ctx: unknown) => string | Node) | undefined;
        const out = cellDef ? cellDef(ctx) : "";
        appendInto(td, out);
        tr.appendChild(td);
      }
      tbodyEl.appendChild(tr);
      if (onRowElFn) onRowElFn(tr, row.original, i);
    }
  }

  return {
    host,
    setColumns(cols) {
      columns = cols;
      rebuild();
    },
    setData(rows) {
      data = rows;
      rebuild();
    },
    setRowClass(fn) {
      rowClassFn = fn;
      if (table) render();
    },
    setOnRowEl(fn) {
      onRowElFn = fn;
      if (table) render();
    },
    setPersist(key) {
      persistKey = key;
      persistLoaded = false;
      loadPersist();
      rebuild();
    },
    refresh() {
      if (table) render();
    },
    getVisibleRows(): T[] {
      if (!table) return [];
      return table.getRowModel().rows.map((r) => r.original);
    },
    destroy() {
      window.removeEventListener("mouseup", endResize);
      window.removeEventListener("touchend", endResize);
      window.removeEventListener("touchcancel", endResize);
      while (host.firstChild) host.removeChild(host.firstChild);
      table = null;
    },
  };
}
