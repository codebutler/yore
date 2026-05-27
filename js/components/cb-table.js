// <cb-table> — shared data-grid primitive, backed by @tanstack/table-core.
//
// One component replaces the bespoke `<table class="x-table">` blocks
// scattered across Internals, Wire, Mail, Filer, etc. The state engine
// (sort / column-sizing / column-order / row-selection) lives in
// tanstack-table-core; we render <table>/<thead>/<tbody>/<th>/<td>
// ourselves so existing CSS scroll patterns + sticky headers still
// apply.
//
// API (light-DOM custom element):
//
//   const t = document.createElement('cb-table');
//   t.columns = [
//     { id: 'name',    header: 'App',      accessor: r => r.label,
//       sortable: true, width: 220, minWidth: 80 },
//     { id: 'count',   header: 'Windows',  accessor: r => r.windowCount,
//       align: 'right', sortable: true, width: 80 },
//     { id: 'actions', header: '',         cell: r => makeActions(r),
//       sortable: false, resizable: false, width: 140 },
//   ];
//   t.data = listRunningProcesses();
//   t.addEventListener('row-click', (e) => focus(e.detail.row));
//
// Column spec fields:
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
// State that mutates while running (sort, column widths, column order)
// is held internally; the render loop replays it on the next pass.
// Setting `.columns` or `.data` triggers a re-render.
//
// Events:
//   row-click    — detail: { row, index, originalEvent } — fires on tbody
//                  row click. `originalEvent` lets consumers check modifier
//                  keys (Shift/Meta/Ctrl) for range / toggle selection.
//   row-dblclick — detail: { row, index, originalEvent } — fires on tbody
//                  row double-click

import {
  createTable,
  getCoreRowModel,
  getSortedRowModel,
} from "../../vendor/tanstack-table/tanstack-table.mjs";

// `table.getState()` returns `options.state` directly — so any state we
// hand to createTable must contain every key any active feature looks
// up (columnPinning, columnSizingInfo, rowPinning, pagination, etc.).
// Rather than hard-code that shape (and have to track it across library
// versions), build a throwaway table once at module load and snapshot
// the fully-merged default state it constructs. `_freshState()` returns
// a deep clone so per-instance mutations stay isolated.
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

// Persistence helpers — apps opt in via the `persist` attribute (e.g.
// `persist="internals.processes"`). We only persist the bits a user
// actually customizes: sort, column widths, column order.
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

class CbTable extends HTMLElement {
  constructor() {
    super();
    /** @type {Array<any>} */ this._columns = [];
    /** @type {Array<any>} */ this._data = [];
    this._state = _freshState();
    /** @type {any} */ this._table = null;
    this._tableEl = null;
    this._theadEl = null;
    this._tbodyEl = null;
    this._persistLoaded = false;
    this._dragColId = null;
    /** @type {((row: any, i: number) => string | null) | null} */ this._rowClass = null;
    /** @type {((tr: HTMLTableRowElement, row: any, i: number) => void) | null} */ this._onRowEl =
      null;
    this._resizing = false;
  }

  connectedCallback() {
    if (this._init) return;
    this._init = true;
    this._renderStructure();
    this._loadPersist();
    this._rebuild();
    // Clear the resize flag on any mouseup/touchend anywhere — the
    // resize handler attaches its own document-level listeners, so we
    // don't get a direct notification here. Listening at window level
    // catches the end of any resize drag.
    const endResize = () => {
      this._resizing = false;
    };
    window.addEventListener("mouseup", endResize);
    window.addEventListener("touchend", endResize);
    window.addEventListener("touchcancel", endResize);
  }

  set columns(cols) {
    this._columns = Array.isArray(cols) ? cols : [];
    this._rebuild();
  }
  get columns() {
    return this._columns;
  }
  set data(rows) {
    this._data = Array.isArray(rows) ? rows : [];
    this._rebuild();
  }
  get data() {
    return this._data;
  }

  /**
   * Function `(rowOriginal, index) => string | null` used to add per-row
   * classes (e.g. `is-selected`, `is-unread`). Setting triggers a re-
   * render so consumers can use it to flip selection visuals without
   * rebuilding `data`.
   */
  set rowClass(fn) {
    this._rowClass = typeof fn === "function" ? fn : null;
    if (this._init) this._render();
  }
  get rowClass() {
    return this._rowClass;
  }

  /**
   * Per-row hook `(trEl, rowOriginal, index) => void` called once for
   * every freshly-built tbody row. Use to attach behaviors that need a
   * direct element reference (drag sources, drop targets, etc.). Fires
   * on every re-render — wired listeners reset along with the row.
   */
  set onRowEl(fn) {
    this._onRowEl = typeof fn === "function" ? fn : null;
    if (this._init) this._render();
  }
  get onRowEl() {
    return this._onRowEl;
  }

  /** Force a DOM re-render without touching columns/data. */
  refresh() {
    if (this._init) this._render();
  }

  static get observedAttributes() {
    return ["persist"];
  }
  attributeChangedCallback(name) {
    if (name === "persist" && this._init) {
      this._persistLoaded = false;
      this._loadPersist();
      this._rebuild();
    }
  }

  _persistKey() {
    return this.getAttribute("persist");
  }

  _loadPersist() {
    const key = this._persistKey();
    if (!key || this._persistLoaded) return;
    const stored = readPersist(key);
    if (stored) {
      if (Array.isArray(stored.sorting)) this._state.sorting = stored.sorting;
      if (stored.columnSizing && typeof stored.columnSizing === "object") {
        this._state.columnSizing = stored.columnSizing;
      }
      if (Array.isArray(stored.columnOrder)) this._state.columnOrder = stored.columnOrder;
    }
    this._persistLoaded = true;
  }

  _savePersist() {
    const key = this._persistKey();
    if (!key) return;
    writePersist(key, {
      sorting: this._state.sorting,
      columnSizing: this._state.columnSizing,
      columnOrder: this._state.columnOrder,
    });
  }

  _onColDragStart(e, id) {
    this._dragColId = id;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", id);
    }
  }
  _onColDragOver(e, th) {
    if (!this._dragColId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const rect = th.getBoundingClientRect();
    const before = e.clientX - rect.left < rect.width / 2;
    this._clearDragClasses(th);
    th.classList.add(before ? "cb-table-th-drag-over-left" : "cb-table-th-drag-over-right");
  }
  _clearDragClasses(th) {
    th.classList.remove("cb-table-th-drag-over-left", "cb-table-th-drag-over-right");
  }
  _onColDrop(e, targetId, th) {
    e.preventDefault();
    const dragged = this._dragColId;
    this._clearDragClasses(th);
    if (!dragged || dragged === targetId) {
      this._dragColId = null;
      return;
    }
    // Compute new visible column order, then commit through tanstack.
    const t = this._table;
    if (!t) {
      this._dragColId = null;
      return;
    }
    const order = t.getAllLeafColumns().map((c) => c.id);
    const fromIdx = order.indexOf(dragged);
    if (fromIdx < 0) {
      this._dragColId = null;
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
    this._dragColId = null;
  }
  _endColDrag() {
    this._dragColId = null;
    if (!this._theadEl) return;
    for (const th of this._theadEl.querySelectorAll("th")) this._clearDragClasses(th);
  }

  _renderStructure() {
    this._tableEl = document.createElement("table");
    this._tableEl.className = "cb-table-el";
    this._theadEl = document.createElement("thead");
    this._tbodyEl = document.createElement("tbody");
    this._tableEl.appendChild(this._theadEl);
    this._tableEl.appendChild(this._tbodyEl);
    this.appendChild(this._tableEl);
  }

  _rebuild() {
    if (!this._init) return;
    if (this._columns.length === 0) {
      if (this._theadEl)
        while (this._theadEl.firstChild) this._theadEl.removeChild(this._theadEl.firstChild);
      if (this._tbodyEl)
        while (this._tbodyEl.firstChild) this._tbodyEl.removeChild(this._tbodyEl.firstChild);
      return;
    }

    const specs = this._columns;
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

    this._table = createTable({
      data: this._data,
      columns: tsColumns,
      state: this._state,
      onStateChange: (updater) => {
        const next = typeof updater === "function" ? updater(this._state) : updater;
        this._state = next;
        // `table.getState()` returns `options.state` by reference, so we
        // must mirror the new state into options or the memoized row
        // models (sort, filter, etc.) still see the previous value.
        this._table.setOptions((prev) => ({ ...prev, state: next }));
        this._savePersist();
        this._render();
      },
      getCoreRowModel: getCoreRowModel(),
      getSortedRowModel: getSortedRowModel(),
      enableSorting: true,
      enableColumnResizing: true,
      columnResizeMode: "onChange",
      renderFallbackValue: null,
    });

    this._render();
  }

  _render() {
    const t = this._table;
    if (!t || !this._theadEl || !this._tbodyEl) return;

    // Head.
    while (this._theadEl.firstChild) this._theadEl.removeChild(this._theadEl.firstChild);
    for (const headerGroup of t.getHeaderGroups()) {
      const tr = document.createElement("tr");
      for (const header of headerGroup.headers) {
        const th = document.createElement("th");
        th.style.width = header.getSize() + "px";
        const spec = specByCol(this._columns, header.column.id);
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
            // SVG glyph from icons.css — never unicode arrows. The -2
            // variants are heavier/more solid than the default, which
            // reads better at the sort-indicator's small render size.
            ind.className =
              "cb-table-sort-ind px-icon " +
              (sorted === "asc" ? "px-chevron-up-2" : "px-chevron-down-2");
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
            this._resizing = true;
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
          if (this._resizing) {
            e.preventDefault();
            return;
          }
          this._onColDragStart(e, header.column.id);
        });
        th.addEventListener("dragover", (e) => this._onColDragOver(e, th));
        th.addEventListener("dragleave", () => this._clearDragClasses(th));
        th.addEventListener("drop", (e) => this._onColDrop(e, header.column.id, th));
        th.addEventListener("dragend", () => this._endColDrag());

        tr.appendChild(th);
      }
      this._theadEl.appendChild(tr);
    }

    // Body.
    while (this._tbodyEl.firstChild) this._tbodyEl.removeChild(this._tbodyEl.firstChild);
    const rows = t.getRowModel().rows;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const tr = document.createElement("tr");
      if (this._rowClass) {
        const cls = this._rowClass(row.original, i);
        if (cls) for (const c of String(cls).split(/\s+/)) if (c) tr.classList.add(c);
      }
      tr.addEventListener("click", (ev) => {
        this.dispatchEvent(
          new CustomEvent("row-click", {
            detail: { row: row.original, index: i, originalEvent: ev },
            bubbles: true,
          }),
        );
      });
      tr.addEventListener("dblclick", (ev) => {
        this.dispatchEvent(
          new CustomEvent("row-dblclick", {
            detail: { row: row.original, index: i, originalEvent: ev },
            bubbles: true,
          }),
        );
      });
      for (const cell of row.getVisibleCells()) {
        const td = document.createElement("td");
        td.style.width = cell.column.getSize() + "px";
        const spec = specByCol(this._columns, cell.column.id);
        if (spec?.align) td.style.textAlign = spec.align;
        const ctx = cell.getContext();
        const out = cell.column.columnDef.cell(ctx);
        appendInto(td, out);
        tr.appendChild(td);
      }
      this._tbodyEl.appendChild(tr);
      if (this._onRowEl) this._onRowEl(tr, row.original, i);
    }
  }
}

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

customElements.define("cb-table", CbTable);
