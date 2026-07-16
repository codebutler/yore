// sheet-window.ts — Sheet's DOM driver. The view (view.ts) builds the format
// toolbar, formula bar, and statusbar as toolkit widgets and hands out a grid
// host + a formula-input slot via `.hostEl()`; this file owns those elements and
// everything genuinely DOM about a sheet window: the `<table>` grid, the
// absolutely-positioned floating-image overlay, cell painting, multi-cell
// selection, the fill handle, inline cell editing (a contenteditable span +
// shadow-selection Range), column/row resize, the formula-bar `<input>`, undo
// history, CSV/PDF export tables, and the collab re-render. DOM-typed driver:
// checked with the real `dom` lib by tsconfig.drivers.json (whose `files` list
// also exempts it from the no-DOM gate), zero `any` — `.hostEl()` elements are
// cast once at entry. The grid
// CONTENT styling is adopted here as a shadow micro-sheet (the page/machines
// driver-owned-styles pattern). Pure logic is in sheet-model.ts; formula.js
// stays .js. overlay.ts is a sibling DOM-typed driver, also registered in
// tsconfig.drivers.json (they read the shared `entry` + the model helpers).

import { createHistory, historyKeydown } from "../../undo-history.ts";
import { markDocumentEdited } from "../../document-window.ts";
import { readById, writeById, isWritablePath } from "../../vfs/index.js";
import { restoreRange } from "../../shadow-selection.ts";
import { notify } from "../../notify.js";
import { recalc } from "./formula.ts";
import type { SheetViewHandle } from "./view.ts";
import {
  cellRef,
  colLetter,
  formatValue,
  normalizeState,
  emptyBody,
  emptyBodyJson,
  summarize,
  usedBounds,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
  HEADER_COL_WIDTH,
  MIN_COL_WIDTH,
  MIN_ROW_HEIGHT,
  SAVE_DEBOUNCE_MS,
  UNDO_MAX,
  type SheetState,
  type SheetCell,
  type SheetImage,
} from "./sheet-model.ts";

// The cb-window handle as Sheet uses it (setTitle/_history/_revert are stamped
// by app-mount / index.ts; shared optional declarations in js/types/globals.d.ts).
export interface SheetWin extends HTMLElement {
  setTitle(label: string): void;
  // Declared explicitly (not just inherited) so the DOM-free index.ts — which
  // the no-DOM gate compiles WITHOUT the dom lib, where the HTMLElement base
  // fails to resolve — still sees the members it drives on the opaque handle.
  dataset: Record<string, string | undefined>;
  _history?: {
    canUndo: () => boolean;
    undo: () => void;
    canRedo: () => boolean;
    redo: () => void;
  };
  _revert?: {
    enabled?: () => boolean;
    flush?: () => Promise<void> | void;
    apply?: () => Promise<void> | void;
  };
}

// Structural slices of the .js seams (share.js / share-dialogs.js).
export interface SheetShareModule {
  isSharing(entry: SheetEntry): boolean;
  pushLocal(entry: SheetEntry): void;
  stopSharing(entry: SheetEntry): unknown;
}
export interface SheetShareInfo {
  open(): void;
  toggle(): void;
  update(s: unknown): void;
  close(): void;
}

export interface SheetEntry {
  win: SheetWin;
  view: SheetViewHandle;
  driver: SheetDriver | null;
  id: string | null;
  path: string | null;
  root: (Document | ShadowRoot) | null; // shadow content root (for shadow-selection)
  history: ReturnType<typeof createHistory> | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  writable: boolean;
  isPeer: boolean;
  shareMod: SheetShareModule | null;
  shareInfo: SheetShareInfo | null;
  unfollow: (() => void) | null;
  state: SheetState;
  active: { col: number; row: number };
  selection: { startCol: number; startRow: number; endCol: number; endRow: number } | null;
  // DOM the driver owns (also read by overlay.ts):
  grid: HTMLTableElement | null;
  scroller: HTMLElement | null;
  overlay: HTMLElement | null;
  formulaInput: HTMLInputElement | null;
  editingTd: HTMLTableCellElement | null;
  editingPrev: SheetCell | null;
  // overlay.ts per-window state + resize hooks:
  images?: Map<string, { record: SheetImage; el: HTMLElement }>;
  imagePopover?: { el: HTMLElement; target: HTMLElement | null } | null;
  onColResize?: (col: number) => void;
  onRowResize?: (row: number) => void;
  // Exposed to overlay.ts (it no longer imports index.js):
  scheduleSave: () => void;
  recordHistory: () => void;
  // Exposed to share.js:
  applyCollab: () => void;
}

export interface SheetDriver {
  ready: Promise<void>;
  /** A style toggle over the selection: bold/italic/alignLeft/alignCenter/alignRight. */
  applyStyle(cmd: string): void;
  /** A number-format toggle over the selection: number/currency/percent. */
  applyFmt(fmt: string): void;
  insertClipart(): void;
  insertFancyText(): void;
  flushSave(): Promise<unknown> | void;
  scheduleSave(): void;
  applyWritability(): void;
  /** Peer window connect/drop: toggle editability + banner. */
  setPeerEditable(editable: boolean): void;
  /** Document-menu "Revert to ▸": reload the record, re-render, re-baseline history. */
  revert(): Promise<void>;
  loadInto(): Promise<void>;
  focus(): void;
  syncHistory(): void;
  /** PDF exporter: a detached, self-styled `<table>` of the used range. */
  buildExportTable(): HTMLTableElement;
  applyCollab(): void;
}

// Shadow-adopted grid content sheet — the parts of the classic style.css that
// PAINTED inside the window's shadow (the driver-owned formula `<input>`, the
// scroll region, the `<table>` grid + headers/cells/selection/fill-handle/
// editing/format states, and the floating-image overlay + handles + popover).
// The chrome rules (.sheet-body/.sheet-banner/.sheet-toolbar/.sheet-cellref/
// .sheet-btn/.sheet-formula-bar/.sheet-status) are now toolkit widgets and are
// intentionally dropped.
const CONTENT_CSS = `
.sheet-formula-input {
  flex: 1 1 auto; min-width: 0; height: 22px; border: 0; padding: 0 6px;
  background: transparent; color: rgb(var(--c-fg)); font-size: 12px; outline: none;
}
.sheet-grid-scroller { width: 100%; height: 100%; overflow: auto; position: relative; }
.sheet-grid {
  border-collapse: separate; border-spacing: 0; table-layout: fixed;
  width: max-content; font-size: 12px; color: rgb(var(--c-fg)); background: var(--bg-window);
}
.sheet-grid th, .sheet-grid td {
  border-right: 1px solid rgb(var(--c-accent) / 0.15);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.15);
  padding: 0; min-width: 24px; height: 22px; box-sizing: border-box; overflow: hidden; white-space: nowrap;
}
.sheet-grid thead th {
  background: rgb(var(--c-accent) / 0.08); color: rgb(var(--c-fg));
  font-family: 'VT323', monospace; font-size: 14px; font-weight: 600; text-align: center;
  position: sticky; top: 0; z-index: 2;
  border-right: 1px solid rgb(var(--c-accent) / 0.3); border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
}
.sheet-grid tbody th {
  background: rgb(var(--c-accent) / 0.08); color: rgb(var(--c-fg));
  font-family: 'VT323', monospace; font-size: 14px; font-weight: 600; text-align: center;
  position: sticky; left: 0; z-index: 1;
  border-right: 1px solid rgb(var(--c-accent) / 0.3); width: 36px; min-width: 36px;
}
.sheet-grid thead th.sheet-corner { left: 0; z-index: 3; width: 36px; min-width: 36px; }
.sheet-grid td.sheet-cell { cursor: var(--cursor-cell); background: var(--bg-window); }
.sheet-grid td.sheet-cell .sheet-cell-text {
  display: block; padding: 2px 6px; min-height: 18px; line-height: 18px; box-sizing: border-box;
  text-overflow: ellipsis; overflow: hidden; white-space: nowrap;
}
.sheet-grid td.sheet-cell.active { outline: 2px solid rgb(var(--c-accent)); outline-offset: -2px; position: relative; z-index: 1; }
.sheet-grid td.sheet-cell.in-range { background: rgb(var(--c-accent) / 0.12); }
.sheet-grid td.sheet-cell.in-range.active { background: var(--bg-window); }
.sheet-grid td.sheet-cell.active .sheet-fill-handle {
  position: absolute; right: -4px; bottom: -4px; width: 8px; height: 8px;
  background: rgb(var(--c-accent)); border: 1px solid var(--bg-window); cursor: var(--cursor-crosshair); z-index: 2;
}
.sheet-grid td.sheet-cell.editing { outline: 2px solid rgb(var(--c-accent)); outline-offset: -2px; background: var(--bg-window); }
.sheet-grid td.sheet-cell[data-align="center"] .sheet-cell-text { text-align: center; }
.sheet-grid td.sheet-cell[data-align="right"]  .sheet-cell-text { text-align: right; }
.sheet-grid td.sheet-cell[data-bold="1"]   .sheet-cell-text { font-weight: 700; }
.sheet-grid td.sheet-cell[data-italic="1"] .sheet-cell-text { font-style: italic; }
.sheet-grid td.sheet-cell.error .sheet-cell-text { color: rgb(200, 60, 60); }
.sheet-grid thead th .sheet-resize-col { position: absolute; top: 0; right: 0; width: 4px; height: 100%; cursor: var(--cursor-col-resize); }
.sheet-grid tbody th .sheet-resize-row { position: absolute; left: 0; bottom: 0; width: 100%; height: 4px; cursor: var(--cursor-row-resize); }
.sheet-overlay { position: absolute; top: 0; left: 0; pointer-events: none; z-index: 4; }
.sheet-overlay .sheet-image { position: absolute; pointer-events: auto; cursor: var(--cursor-grab); box-sizing: border-box; }
.sheet-overlay .sheet-image.dragging { cursor: var(--cursor-grabbing); }
.sheet-overlay .sheet-image.selected { outline: 2px dashed rgb(var(--c-accent)); outline-offset: 2px; }
.sheet-overlay .sheet-image > img, .sheet-overlay .sheet-image > svg { width: 100%; height: 100%; display: block; pointer-events: none; }
.sheet-overlay .sheet-handle { position: absolute; width: 8px; height: 8px; background: var(--bg-window); border: 1px solid rgb(var(--c-accent)); pointer-events: auto; }
.sheet-overlay .sheet-handle.nw { top: -5px; left: -5px;     cursor: var(--cursor-nwse-resize); }
.sheet-overlay .sheet-handle.ne { top: -5px; right: -5px;    cursor: var(--cursor-nesw-resize); }
.sheet-overlay .sheet-handle.sw { bottom: -5px; left: -5px;  cursor: var(--cursor-nesw-resize); }
.sheet-overlay .sheet-handle.se { bottom: -5px; right: -5px; cursor: var(--cursor-nwse-resize); }
.sheet-overlay .sheet-image-popover {
  position: absolute; display: flex; gap: 2px; padding: 2px; background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.5); z-index: 5; pointer-events: auto;
}
.sheet-overlay .sheet-image-popover[hidden] { display: none; }
.sheet-overlay .sheet-image-btn {
  border: 1px solid rgb(var(--c-accent) / 0.4); background: var(--bg-button); color: rgb(var(--c-fg));
  width: 26px; height: 22px; font-size: 12px; cursor: var(--cursor-pointer);
}
.sheet-overlay .sheet-image-btn:hover { background: rgb(var(--c-accent) / 0.15); }`;

export function createSheetDriver(
  gridHost: unknown,
  formulaHost: unknown,
  entry: SheetEntry,
): SheetDriver {
  const host = gridHost as HTMLElement;
  const view = entry.view;
  entry.root = host.getRootNode() as ShadowRoot | Document;

  // Adopt the grid content sheet into this window's shadow root (once).
  const rootNode = host.getRootNode() as ShadowRoot | Document;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CONTENT_CSS);
  rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];

  // Build the grid scaffold: scroller > table(thead/tbody) + overlay.
  const scroller = document.createElement("div");
  scroller.className = "sheet-grid-scroller";
  const table = document.createElement("table");
  table.className = "sheet-grid";
  table.appendChild(document.createElement("thead"));
  table.appendChild(document.createElement("tbody"));
  const overlay = document.createElement("div");
  overlay.className = "sheet-overlay";
  scroller.appendChild(table);
  scroller.appendChild(overlay);
  host.appendChild(scroller);
  entry.grid = table;
  entry.scroller = scroller;
  entry.overlay = overlay;

  // Formula-bar input (driver-owned so it reads .value / sets .readOnly directly).
  const input = document.createElement("input");
  input.type = "text";
  input.className = "sheet-formula-input";
  (formulaHost as HTMLElement).appendChild(input);
  entry.formulaInput = input;

  // ── geometry ────────────────────────────────────────────────────────────
  function colWidth(col: number): number {
    return entry.state.cols[colLetter(col)] || DEFAULT_COL_WIDTH;
  }
  function rowHeight(row: number): number {
    return entry.state.rows[String(row)] || DEFAULT_ROW_HEIGHT;
  }
  function cellTd(col: number, row: number): HTMLTableCellElement | null {
    return table.querySelector<HTMLTableCellElement>(
      'td.sheet-cell[data-col="' + col + '"][data-row="' + row + '"]',
    );
  }

  // ── render ──────────────────────────────────────────────────────────────
  function renderGrid(): void {
    const thead = table.querySelector("thead")!;
    const tbody = table.querySelector("tbody")!;
    while (thead.firstChild) thead.removeChild(thead.firstChild);
    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

    let colgroup = table.querySelector("colgroup");
    if (!colgroup) {
      colgroup = document.createElement("colgroup");
      table.insertBefore(colgroup, thead);
    }
    while (colgroup.firstChild) colgroup.removeChild(colgroup.firstChild);
    const corner = document.createElement("col");
    corner.style.width = HEADER_COL_WIDTH + "px";
    colgroup.appendChild(corner);
    for (let c = 1; c <= DEFAULT_COLS; c++) {
      const colEl = document.createElement("col");
      colEl.style.width = colWidth(c) + "px";
      colEl.dataset.col = String(c);
      colgroup.appendChild(colEl);
    }

    const headRow = document.createElement("tr");
    const cornerTh = document.createElement("th");
    cornerTh.className = "sheet-corner";
    headRow.appendChild(cornerTh);
    for (let c = 1; c <= DEFAULT_COLS; c++) {
      const th = document.createElement("th");
      th.textContent = colLetter(c);
      th.dataset.col = String(c);
      const grip = document.createElement("span");
      grip.className = "sheet-resize-col";
      grip.dataset.col = String(c);
      th.appendChild(grip);
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);

    for (let r = 1; r <= DEFAULT_ROWS; r++) {
      const tr = document.createElement("tr");
      tr.dataset.row = String(r);
      tr.style.height = rowHeight(r) + "px";
      const rowTh = document.createElement("th");
      rowTh.textContent = String(r);
      rowTh.dataset.row = String(r);
      const grip = document.createElement("span");
      grip.className = "sheet-resize-row";
      grip.dataset.row = String(r);
      rowTh.appendChild(grip);
      tr.appendChild(rowTh);
      for (let c = 1; c <= DEFAULT_COLS; c++) {
        const td = document.createElement("td");
        td.className = "sheet-cell";
        td.dataset.col = String(c);
        td.dataset.row = String(r);
        const span = document.createElement("span");
        span.className = "sheet-cell-text";
        td.appendChild(span);
        paintCell(td, c, r);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }

  function paintCell(td: HTMLTableCellElement, col: number, row: number): void {
    const cell = entry.state.cells[cellRef(col, row)];
    const span = td.querySelector(".sheet-cell-text")!;
    if (!cell) {
      span.textContent = "";
      delete td.dataset.bold;
      delete td.dataset.italic;
      delete td.dataset.align;
      td.classList.remove("error");
      return;
    }
    span.textContent = formatValue(cell);
    td.dataset.bold = cell.bold ? "1" : "";
    td.dataset.italic = cell.italic ? "1" : "";
    if (cell.align) td.dataset.align = cell.align;
    else delete td.dataset.align;
    td.classList.toggle("error", typeof cell.v === "string" && cell.v.startsWith("#"));
  }

  function repaintAllCells(): void {
    const tbody = table.querySelector("tbody");
    if (!tbody) return;
    for (const td of tbody.querySelectorAll<HTMLTableCellElement>("td.sheet-cell")) {
      paintCell(td, +td.dataset.col!, +td.dataset.row!);
    }
  }

  function setActive(col: number, row: number): void {
    col = Math.max(1, Math.min(DEFAULT_COLS, col));
    row = Math.max(1, Math.min(DEFAULT_ROWS, row));
    const prev = entry.active;
    if (prev) {
      const prevTd = cellTd(prev.col, prev.row);
      if (prevTd) {
        prevTd.classList.remove("active");
        prevTd.querySelector(".sheet-fill-handle")?.remove();
      }
    }
    entry.active = { col, row };
    const td = cellTd(col, row);
    td?.classList.add("active");
    if (td) ensureFillHandle(td);
    view.setCellRef(cellRef(col, row));
    const cell = entry.state.cells[cellRef(col, row)];
    input.value = cell?.f != null ? cell.f : cell?.v == null ? "" : String(cell.v);
    td?.scrollIntoView({ block: "nearest", inline: "nearest" });
    refreshToolbarActiveState();
  }

  // ── multi-cell selection ──────────────────────────────────────────────
  function clearSelection(): void {
    if (!entry.selection) return;
    for (const td of table.querySelectorAll("td.sheet-cell.in-range")) {
      td.classList.remove("in-range");
    }
    entry.selection = null;
  }

  function setSelection(c0: number, r0: number, c1: number, r1: number): void {
    clearSelection();
    if (c0 === c1 && r0 === r1) return;
    entry.selection = { startCol: c0, startRow: r0, endCol: c1, endRow: r1 };
    const cc0 = Math.min(c0, c1);
    const cc1 = Math.max(c0, c1);
    const rr0 = Math.min(r0, r1);
    const rr1 = Math.max(r0, r1);
    for (let r = rr0; r <= rr1; r++) {
      for (let c = cc0; c <= cc1; c++) cellTd(c, r)?.classList.add("in-range");
    }
  }

  function selectionRange(): { c0: number; c1: number; r0: number; r1: number } | null {
    if (!entry.selection) return null;
    const { startCol, startRow, endCol, endRow } = entry.selection;
    return {
      c0: Math.min(startCol, endCol),
      c1: Math.max(startCol, endCol),
      r0: Math.min(startRow, endRow),
      r1: Math.max(startRow, endRow),
    };
  }

  function* iterSelection(): Generator<{ col: number; row: number }> {
    const r = selectionRange();
    if (!r) {
      yield { col: entry.active.col, row: entry.active.row };
      return;
    }
    for (let rr = r.r0; rr <= r.r1; rr++) {
      for (let cc = r.c0; cc <= r.c1; cc++) yield { col: cc, row: rr };
    }
  }

  // ── fill handle ───────────────────────────────────────────────────────
  function ensureFillHandle(td: HTMLTableCellElement): void {
    if (entry.writable === false) return;
    if (td.querySelector(".sheet-fill-handle")) return;
    const h = document.createElement("div");
    h.className = "sheet-fill-handle";
    td.appendChild(h);
    h.addEventListener("pointerdown", (e: PointerEvent) => startFill(td, e));
  }

  function startFill(sourceTd: HTMLTableCellElement, e: PointerEvent): void {
    e.preventDefault();
    e.stopPropagation();
    const srcCol = +sourceTd.dataset.col!;
    const srcRow = +sourceTd.dataset.row!;
    let lastCol = srcCol;
    let lastRow = srcRow;
    const move = (mv: PointerEvent) => {
      const t = document.elementFromPoint(mv.clientX, mv.clientY);
      const otd = t?.closest<HTMLTableCellElement>("td.sheet-cell");
      if (!otd) return;
      const c = +otd.dataset.col!;
      const r = +otd.dataset.row!;
      if (c === lastCol && r === lastRow) return;
      lastCol = c;
      lastRow = r;
      let endCol = srcCol;
      let endRow = srcRow;
      if (Math.abs(c - srcCol) >= Math.abs(r - srcRow)) endCol = c;
      else endRow = r;
      setSelection(srcCol, srcRow, endCol, endRow);
    };
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      commitFill(srcCol, srcRow);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  }

  function commitFill(srcCol: number, srcRow: number): void {
    const range = selectionRange();
    if (!range) return;
    const sourceCell = entry.state.cells[cellRef(srcCol, srcRow)];
    entry.history!.record();
    for (let r = range.r0; r <= range.r1; r++) {
      for (let c = range.c0; c <= range.c1; c++) {
        if (c === srcCol && r === srcRow) continue;
        const ref = cellRef(c, r);
        if (sourceCell == null) delete entry.state.cells[ref];
        else entry.state.cells[ref] = { ...sourceCell };
      }
    }
    try {
      recalc(entry.state);
    } catch {
      /* ignore */
    }
    repaintAllCells();
    scheduleSave();
    updateStatus();
  }

  function clearSelectionCells(): void {
    if (entry.writable === false) return;
    const refs: string[] = [];
    for (const { col, row } of iterSelection()) {
      const ref = cellRef(col, row);
      if (entry.state.cells[ref]) refs.push(ref);
    }
    if (!refs.length) return;
    entry.history!.record();
    for (const ref of refs) delete entry.state.cells[ref];
    try {
      recalc(entry.state);
    } catch {
      /* ignore */
    }
    repaintAllCells();
    input.value = "";
    scheduleSave();
    updateStatus();
  }

  // ── history ───────────────────────────────────────────────────────────
  function serializeBody(): string {
    return JSON.stringify(entry.state);
  }

  function restoreFromSnapshot(snapshot: string): void {
    try {
      entry.state = normalizeState(JSON.parse(snapshot));
      recalc(entry.state);
    } catch (err) {
      console.error("[sheet] restore failed:", err);
      return;
    }
    renderGrid();
    setActive(entry.active.col, entry.active.row);
    import("./overlay.ts").then((o) => o.renderAll(entry));
    scheduleSave();
    updateStatus();
  }

  // ── cell editing + keyboard nav ───────────────────────────────────────
  function wireGrid(): void {
    table.setAttribute("tabindex", "0");
    wireResize();

    table.addEventListener("pointerdown", (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (
        target.classList.contains("sheet-resize-col") ||
        target.classList.contains("sheet-resize-row")
      )
        return;
      const td = target.closest<HTMLTableCellElement>("td.sheet-cell");
      if (!td) return;
      if (entry.editingTd && entry.editingTd !== td) commitEdit(0, 0);
      const col = +td.dataset.col!;
      const row = +td.dataset.row!;
      if (e.shiftKey && entry.active) {
        setSelection(entry.active.col, entry.active.row, col, row);
        table.focus();
        return;
      }
      clearSelection();
      setActive(col, row);
      table.focus();
      const startCol = col;
      const startRow = row;
      const move = (mv: PointerEvent) => {
        const t = document.elementFromPoint(mv.clientX, mv.clientY);
        const otd = t?.closest<HTMLTableCellElement>("td.sheet-cell");
        if (!otd || (otd as Element) === table) return;
        const oc = +otd.dataset.col!;
        const or = +otd.dataset.row!;
        if (oc === startCol && or === startRow) return;
        setSelection(startCol, startRow, oc, or);
      };
      const up = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
    });

    table.addEventListener("dblclick", (e: MouseEvent) => {
      const td = (e.target as HTMLElement).closest<HTMLTableCellElement>("td.sheet-cell");
      if (!td || entry.writable === false) return;
      enterEdit(+td.dataset.col!, +td.dataset.row!);
    });

    table.addEventListener("keydown", (e: KeyboardEvent) => {
      if (historyKeydown(entry.history!, e)) return;
      handleGridKey(e);
    });
  }

  function handleGridKey(e: KeyboardEvent): void {
    if (entry.editingTd) {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelEdit();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        commitEdit(0, e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        commitEdit(e.shiftKey ? -1 : 1, 0);
        return;
      }
      return; // arrows + typing belong to the contenteditable span
    }
    const { col, row } = entry.active;
    if (e.shiftKey && e.key.startsWith("Arrow")) {
      e.preventDefault();
      const sel = entry.selection || { startCol: col, startRow: row, endCol: col, endRow: row };
      let { endCol, endRow } = sel;
      if (e.key === "ArrowLeft") endCol = Math.max(1, endCol - 1);
      if (e.key === "ArrowRight") endCol = Math.min(DEFAULT_COLS, endCol + 1);
      if (e.key === "ArrowUp") endRow = Math.max(1, endRow - 1);
      if (e.key === "ArrowDown") endRow = Math.min(DEFAULT_ROWS, endRow + 1);
      setSelection(sel.startCol || col, sel.startRow || row, endCol, endRow);
      return;
    }
    switch (e.key) {
      case "ArrowLeft":
        e.preventDefault();
        clearSelection();
        setActive(col - 1, row);
        return;
      case "ArrowRight":
        e.preventDefault();
        clearSelection();
        setActive(col + 1, row);
        return;
      case "ArrowUp":
        e.preventDefault();
        clearSelection();
        setActive(col, row - 1);
        return;
      case "ArrowDown":
        e.preventDefault();
        clearSelection();
        setActive(col, row + 1);
        return;
      case "Tab":
        e.preventDefault();
        setActive(col + (e.shiftKey ? -1 : 1), row);
        return;
      case "Home":
        e.preventDefault();
        setActive(1, row);
        return;
      case "End":
        e.preventDefault();
        setActive(DEFAULT_COLS, row);
        return;
      case "Enter":
        e.preventDefault();
        enterEdit(col, row);
        return;
      case "F2":
        e.preventDefault();
        enterEdit(col, row);
        return;
      case "Delete":
      case "Backspace":
        e.preventDefault();
        if (entry.writable === false) return;
        import("./overlay.ts").then((overlay) => {
          if (overlay.hasSelectedImage(entry)) overlay.deleteSelectedImage(entry);
          else clearSelectionCells();
        });
        return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (entry.writable === false) return;
      e.preventDefault();
      enterEdit(col, row, e.key);
    }
  }

  function enterEdit(col: number, row: number, initialText?: string): void {
    if (entry.writable === false) return;
    if (entry.editingTd) commitEdit(0, 0);
    setActive(col, row);
    const td = cellTd(col, row);
    if (!td) return;
    const span = td.querySelector<HTMLElement>(".sheet-cell-text")!;
    const ref = cellRef(col, row);
    const cur = entry.state.cells[ref];
    const text =
      initialText != null
        ? initialText
        : cur?.f != null
          ? cur.f
          : cur?.v == null
            ? ""
            : String(cur.v);
    span.textContent = text;
    span.contentEditable = "true";
    td.classList.add("editing");
    span.focus();
    const range = document.createRange();
    range.selectNodeContents(span);
    range.collapse(false);
    restoreRange(entry.root!, range);
    entry.editingTd = td;
    entry.editingPrev = cur ? { ...cur } : null;
    const onBlur = () => {
      span.removeEventListener("blur", onBlur);
      if (entry.editingTd === td) commitEdit(0, 0);
    };
    span.addEventListener("blur", onBlur);
  }

  function commitEdit(dCol: number, dRow: number): void {
    const td = entry.editingTd;
    if (!td) return;
    const span = td.querySelector<HTMLElement>(".sheet-cell-text")!;
    const text = span.textContent!;
    const col = +td.dataset.col!;
    const row = +td.dataset.row!;
    span.contentEditable = "false";
    td.classList.remove("editing");
    entry.editingTd = null;
    entry.editingPrev = null;
    setCellValue(col, row, text);
    if (dCol !== 0 || dRow !== 0) setActive(col + dCol, row + dRow);
    table.focus();
  }

  function cancelEdit(): void {
    const td = entry.editingTd;
    if (!td) return;
    const col = +td.dataset.col!;
    const row = +td.dataset.row!;
    if (entry.editingPrev) entry.state.cells[cellRef(col, row)] = entry.editingPrev;
    else delete entry.state.cells[cellRef(col, row)];
    const span = td.querySelector<HTMLElement>(".sheet-cell-text")!;
    span.contentEditable = "false";
    td.classList.remove("editing");
    paintCell(td, col, row);
    entry.editingTd = null;
    entry.editingPrev = null;
    if (entry.active.col === col && entry.active.row === row) {
      const cur = entry.state.cells[cellRef(col, row)];
      input.value = cur?.f != null ? cur.f : cur?.v == null ? "" : String(cur.v);
    }
    table.focus();
  }

  // Persist a value into a cell (empty → delete, `=…` → formula, else numeric
  // string → number). Then recalc the whole sheet + repaint.
  function setCellValue(col: number, row: number, rawText: string): void {
    const ref = cellRef(col, row);
    const text = rawText == null ? "" : String(rawText);
    const trimmed = text.trim();
    const existing = entry.state.cells[ref];
    const sameAsBefore =
      (trimmed === "" && !existing) ||
      (!!existing &&
        (existing.f === trimmed || (existing.f == null && String(existing.v ?? "") === trimmed)));
    if (!sameAsBefore) entry.history!.record();
    if (trimmed === "") {
      if (existing) delete entry.state.cells[ref];
    } else if (trimmed.startsWith("=")) {
      entry.state.cells[ref] = { ...existing, f: trimmed, v: 0 };
    } else {
      const numeric = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(trimmed);
      const v = numeric ? Number(trimmed) : trimmed;
      const next: SheetCell = { ...existing, v };
      delete next.f;
      entry.state.cells[ref] = next;
    }
    try {
      recalc(entry.state);
    } catch (err) {
      console.error("[sheet] recalc failed:", err);
    }
    repaintAllCells();
    if (entry.active.col === col && entry.active.row === row) {
      const cur = entry.state.cells[ref];
      input.value = cur?.f != null ? cur.f : cur?.v == null ? "" : String(cur.v);
    }
    scheduleSave();
    updateStatus();
  }

  // ── column/row resize ─────────────────────────────────────────────────
  function wireResize(): void {
    table.addEventListener("pointerdown", (e: PointerEvent) => {
      if (entry.writable === false) return;
      const target = e.target as HTMLElement;
      if (target.classList.contains("sheet-resize-col")) {
        e.preventDefault();
        startColResize(+target.dataset.col!, e);
      } else if (target.classList.contains("sheet-resize-row")) {
        e.preventDefault();
        startRowResize(+target.dataset.row!, e);
      }
    });
  }

  function startColResize(col: number, downEvent: PointerEvent): void {
    const letter = colLetter(col);
    const startX = downEvent.clientX;
    const startW = colWidth(col);
    const colEl = table.querySelector<HTMLElement>(`colgroup col[data-col="${col}"]`);
    if (!colEl) return;
    document.body.style.cursor = "var(--cursor-col-resize)";
    const move = (e: PointerEvent) => {
      colEl.style.width = Math.max(MIN_COL_WIDTH, startW + (e.clientX - startX)) + "px";
    };
    const up = (e: PointerEvent) => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      const finalW = Math.max(MIN_COL_WIDTH, startW + (e.clientX - startX));
      if (finalW !== startW) entry.history!.record();
      if (finalW === DEFAULT_COL_WIDTH) delete entry.state.cols[letter];
      else entry.state.cols[letter] = finalW;
      scheduleSave();
      entry.onColResize?.(col);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  }

  function startRowResize(row: number, downEvent: PointerEvent): void {
    const key = String(row);
    const startY = downEvent.clientY;
    const startH = rowHeight(row);
    const tr = table.querySelector<HTMLElement>(`tbody tr[data-row="${row}"]`);
    if (!tr) return;
    document.body.style.cursor = "var(--cursor-row-resize)";
    const move = (e: PointerEvent) => {
      tr.style.height = Math.max(MIN_ROW_HEIGHT, startH + (e.clientY - startY)) + "px";
    };
    const up = (e: PointerEvent) => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      const finalH = Math.max(MIN_ROW_HEIGHT, startH + (e.clientY - startY));
      if (finalH !== startH) entry.history!.record();
      if (finalH === DEFAULT_ROW_HEIGHT) delete entry.state.rows[key];
      else entry.state.rows[key] = finalH;
      scheduleSave();
      entry.onRowResize?.(row);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  }

  // ── overlay wiring ────────────────────────────────────────────────────
  async function wireOverlay(): Promise<void> {
    const overlayMod = await import("./overlay.ts");
    overlayMod.mountOverlay(entry);
    table.addEventListener("pointerdown", (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest(".sheet-image")) return;
      overlayMod.clearOverlaySelection(entry);
    });
  }

  // ── toolbar: styles / formats ─────────────────────────────────────────
  const STYLE_MUTATORS: Record<string, (c: SheetCell) => void> = {
    bold: (c) => {
      c.bold = !c.bold;
    },
    italic: (c) => {
      c.italic = !c.italic;
    },
    alignLeft: (c) => {
      c.align = c.align === "left" ? undefined : "left";
    },
    alignCenter: (c) => {
      c.align = c.align === "center" ? undefined : "center";
    },
    alignRight: (c) => {
      c.align = c.align === "right" ? undefined : "right";
    },
  };

  function applyCellMutation(fn: (c: SheetCell) => void): void {
    if (entry.writable === false) return;
    entry.history!.record();
    for (const { col, row } of iterSelection()) {
      const ref = cellRef(col, row);
      const cell: SheetCell = entry.state.cells[ref] || {};
      fn(cell);
      const rec = cell as Record<string, unknown>;
      for (const k of Object.keys(cell)) {
        if (rec[k] === undefined) delete rec[k];
      }
      if (Object.keys(cell).length === 0) delete entry.state.cells[ref];
      else entry.state.cells[ref] = cell;
      paintCell(cellTd(col, row)!, col, row);
    }
    refreshToolbarActiveState();
    scheduleSave();
  }

  function applyStyle(cmd: string): void {
    const fn = STYLE_MUTATORS[cmd];
    if (fn) applyCellMutation(fn);
  }

  function applyFmt(fmt: string): void {
    applyCellMutation((cell) => {
      cell.fmt = cell.fmt === fmt ? undefined : (fmt as SheetCell["fmt"]);
    });
  }

  function refreshToolbarActiveState(): void {
    const { col, row } = entry.active;
    const cell = entry.state.cells[cellRef(col, row)] || {};
    const active = new Set<string>();
    if (cell.bold) active.add("bold");
    if (cell.italic) active.add("italic");
    if (cell.align === "left") active.add("alignLeft");
    if (cell.align === "center") active.add("alignCenter");
    if (cell.align === "right") active.add("alignRight");
    if (cell.fmt) active.add("fmt:" + cell.fmt);
    view.setActiveButtons(active);
  }

  // ── formula bar ───────────────────────────────────────────────────────
  function wireFormulaBar(): void {
    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const { col, row } = entry.active;
        setCellValue(col, row, input.value);
        table.focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        const cell = entry.state.cells[cellRef(entry.active.col, entry.active.row)];
        input.value = cell?.f != null ? cell.f : cell?.v == null ? "" : String(cell.v);
        table.focus();
      }
    });
  }

  // ── writability + status ──────────────────────────────────────────────
  function applyWritability(): void {
    const writable = isWritablePath(entry.path);
    entry.writable = writable;
    view.setBanner(writable ? null : "Read only — this file lives on another machine.");
    view.setEnabled(writable);
    input.readOnly = !writable;
  }

  function setPeerEditable(editable: boolean): void {
    entry.writable = editable;
    input.readOnly = !editable;
    view.setEnabled(editable);
  }

  function updateStatus(): void {
    view.setStatus(summarize(entry.state), entry.path || "");
  }

  // ── persistence ───────────────────────────────────────────────────────
  async function loadInto(): Promise<void> {
    try {
      const rec = await readById(entry.id!);
      const raw = rec?.body || emptyBodyJson();
      entry.state = normalizeState(JSON.parse(raw));
    } catch (err) {
      console.error("[sheet] body parse failed:", err);
      entry.state = emptyBody();
    }
    try {
      recalc(entry.state);
    } catch (err) {
      console.error("[sheet] recalc on load failed:", err);
    }
  }

  function flushSave(): Promise<unknown> | void {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!entry.id || entry.writable === false) return;
    return writeById(entry.id, {
      type: "sheet",
      creator: "sheet",
      body: serializeBody(),
    }).catch((err: { code?: string } | null) => {
      console.error("[sheet] save failed:", err);
      const label = entry.path ? entry.path.slice(entry.path.lastIndexOf("/") + 1) : "Sheet";
      const msg =
        err && err.code === "EROFS"
          ? `"${label}" is read-only — changes not saved.`
          : `Could not save "${label}".`;
      notify(msg, { title: "Sheet", timeout: 5000 });
    });
  }

  function scheduleSave(): void {
    if (entry.shareMod?.isSharing(entry)) entry.shareMod.pushLocal(entry);
    if (!entry.isPeer) markDocumentEdited(entry.win);
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(), SAVE_DEBOUNCE_MS);
  }

  // ── collab re-render (was applyCollabState) ───────────────────────────
  function applyCollab(): void {
    try {
      recalc(entry.state);
    } catch (err) {
      console.error("[sheet] recalc on collab apply failed:", err);
    }
    for (const colEl of table.querySelectorAll<HTMLElement>("colgroup col[data-col]")) {
      colEl.style.width = colWidth(+colEl.dataset.col!) + "px";
    }
    for (const tr of table.querySelectorAll<HTMLElement>("tbody tr[data-row]")) {
      tr.style.height = rowHeight(+tr.dataset.row!) + "px";
    }
    const tbody = table.querySelector("tbody");
    if (tbody) {
      for (const td of tbody.querySelectorAll<HTMLTableCellElement>("td.sheet-cell")) {
        if (td === entry.editingTd) continue; // don't clobber an in-progress edit
        paintCell(td, +td.dataset.col!, +td.dataset.row!);
      }
    }
    import("./overlay.ts").then((o) => o.renderAll(entry)).catch(() => {});
    if (!entry.editingTd) setActive(entry.active.col, entry.active.row);
    updateStatus();
  }

  // ── export: PDF table (CSV comes from the pure model) ─────────────────
  function headerCell(text: string): HTMLElement {
    const th = document.createElement("th");
    th.textContent = text;
    th.style.cssText =
      "border:1px solid #999;padding:3px 8px;background:#eee;color:#111;font-weight:bold;text-align:center;";
    return th;
  }

  function buildExportTable(): HTMLTableElement {
    const { maxCol, maxRow } = usedBounds(entry.state);
    const tableEl = document.createElement("table");
    tableEl.style.cssText =
      "border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#111;background:#fff;";
    if (maxCol === 0 || maxRow === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.textContent = "(empty sheet)";
      td.style.cssText = "border:1px solid #ccc;padding:6px 10px;color:#777;";
      tr.appendChild(td);
      tableEl.appendChild(tr);
      return tableEl;
    }
    const head = document.createElement("tr");
    head.appendChild(headerCell(""));
    for (let c = 1; c <= maxCol; c++) head.appendChild(headerCell(colLetter(c)));
    tableEl.appendChild(head);
    for (let r = 1; r <= maxRow; r++) {
      const tr = document.createElement("tr");
      tr.appendChild(headerCell(String(r)));
      for (let c = 1; c <= maxCol; c++) {
        const cell = entry.state.cells[cellRef(c, r)];
        const td = document.createElement("td");
        let css = "border:1px solid #ccc;padding:3px 8px;white-space:nowrap;";
        if (cell) {
          css +=
            "text-align:" + (cell.align || (typeof cell.v === "number" ? "right" : "left")) + ";";
          if (cell.bold) css += "font-weight:bold;";
          if (cell.italic) css += "font-style:italic;";
          td.textContent = formatValue(cell);
        }
        td.style.cssText = css;
        tr.appendChild(td);
      }
      tableEl.appendChild(tr);
    }
    return tableEl;
  }

  // ── exposed hooks (overlay.ts / share.js read these off `entry`) ───────
  entry.scheduleSave = scheduleSave;
  entry.recordHistory = () => entry.history?.record();
  entry.applyCollab = applyCollab;

  entry.history = createHistory({
    snapshot: () => serializeBody(),
    restore: (snap: string) => restoreFromSnapshot(snap),
    // Disabled during a live collab session — a whole-state restore would
    // clobber peers; the Yjs binding owns undo then.
    enabled: () => !entry.shareMod?.isSharing(entry),
    max: UNDO_MAX,
  });

  const ready = (async () => {
    if (!entry.isPeer) await loadInto();
    applyWritability();
    renderGrid();
    setActive(entry.active.col, entry.active.row);
    updateStatus();
    wireGrid();
    wireFormulaBar();
    wireOverlay();
    refreshToolbarActiveState();
    if (entry.isPeer) setPeerEditable(false);
    entry.history!.sync();
  })();

  const driver: SheetDriver = {
    ready,
    applyStyle,
    applyFmt,
    insertClipart: () => void import("./overlay.ts").then((o) => o.insertClipart(entry)),
    insertFancyText: () => void import("./overlay.ts").then((o) => o.insertFancyText(entry)),
    flushSave,
    scheduleSave,
    applyWritability,
    setPeerEditable,
    revert: async () => {
      await loadInto();
      renderGrid();
      setActive(entry.active.col, entry.active.row);
      updateStatus();
      import("./overlay.ts").then((o) => o.renderAll(entry)).catch(() => {});
      entry.history!.sync();
    },
    loadInto,
    focus: () => table.focus(),
    syncHistory: () => entry.history?.sync(),
    buildExportTable,
    applyCollab,
  };
  return driver;
}

// pagehide flush residue (the one genuine `window` global), parked here.
export function bindSheetHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}
