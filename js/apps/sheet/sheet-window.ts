// sheet-window.ts — Sheet's grid driver, DOM-FREE (#627 Phase 5 stage 4).
// The view (view.ts) builds the format toolbar, formula bar, and statusbar as
// toolkit widgets and hands out a grid host + a formula-input slot via
// `.hostEl()`; this file owns those regions through platform seams only: the
// `<table>` grid and the floating-image overlay are `HTMLElement` nodes
// (`sdk/platform/dom.ts`), pointer gestures ride `onElementDelegated` +
// `onGlobalPointerStream`/`PointerSample`, keys arrive as `KeySample`s via
// `onElementKeys`, and BOTH text controls are `TextField`s
// (`sdk/platform/text-input.ts`) — the formula bar's native `<input>` through
// `attachTextField`, the in-cell editor's contenteditable span through
// `attachEditableText`, the flavor that landed with this stage. No DOM type is
// named anywhere (checked by the no-DOM gate via tsconfig.nodom.json), and
// `js/shadow-selection.ts` is no longer imported: the cell caret is integer
// offsets into the field's own text space (design Decision 2).
//
// The grid CONTENT styling is adopted here as a shadow micro-sheet (the
// paint/machines driver-owned-styles pattern). Pure logic is in
// sheet-model.ts; formula.ts computes. overlay.ts is a sibling DOM-free module
// (they read the shared `entry` + the model helpers).
//
// Two behavior changes ride this port, both deliberate and both measured
// against the pre-port rev:
//   1. **#880** — the cell editor gained an IME guard. The classic
//      `handleGridKey` committed on Enter with no `isComposing` check, so
//      confirming an IME candidate ended the edit and landed half-composed
//      text. `KeySample.composing` (stage 1) plus the field's own tracked
//      composition state now gate the whole editing branch.
//   2. **Range-drag / fill-drag hit-testing now works inside the shadow
//      root.** The classic driver resolved the cell under the pointer with
//      `document.elementFromPoint(...)`, which returns the app's shadow HOST
//      (measured: `YORE-BODY.yore-window-body`), never a `<td>` — so
//      drag-to-select-a-range and the fill handle were silently dead in an
//      isolated window. `descendantUnderPoint` resolves against the
//      element's OWN root, so both gestures work.

import {
  onGlobalPointerStream,
  setBodyCursor,
  type Dispose,
  type KeySample,
  type PointerSample,
  adoptMicroSheet,
  descendantUnderPoint,
  onElementDelegated,
  onElementKeys,
} from "../../../sdk/platform/dom.ts";
import type { Box } from "../../../sdk/gui/toolkit.ts";
import {
  attachEditableText,
  attachTextField,
  type TextField,
} from "../../../sdk/platform/text-input.ts";
import { createHistory, historyKeydown } from "../../undo-history.ts";
import { markDocumentEdited, type DocWin } from "../../document-window.ts";
import { readById, writeById, isWritablePath } from "../../vfs/index.ts";
import { notify } from "../../notify.ts";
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

// Flush pending debounced saves when the page unloads (reload/tab close) — the
// platform's pagehide seam re-exported under Sheet's historical name (same
// shape as text-window.ts / paint-window.ts).
export { onPageHide as bindSheetHide } from "../../../sdk/platform/dom.ts";

// The yore-window handle as Sheet uses it — the shared document-window shape
// (js/document-window.ts's DocWin carries dataset/_history/_revert; NO local
// redeclaration of those two, which is the epic's silent-failure trap) plus
// the members Sheet drives that DocWin leaves optional or doesn't model
// (`_instance` has no shared home yet — it moves onto #874 W6's window-state
// accessors when those land).
export interface SheetWin extends DocWin {
  setTitle(label: string): void;
  getAttribute(name: string): string | null;
  classList: { contains(name: string): boolean };
  _instance?: SheetEntry;
}

// Structural slices of the collab seams (share.ts / share-dialogs.ts).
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

/** The cell currently open for editing: its `<td>` node, its address, and the
 *  `TextField` bound to the cell's text span for the duration of the edit. */
export interface SheetEditing {
  td: HTMLElement;
  col: number;
  row: number;
  field: TextField;
  detach: Dispose;
}

export interface SheetEntry {
  win: SheetWin;
  view: SheetViewHandle;
  driver: SheetDriver | null;
  id: string | null;
  path: string | null;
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
  // Nodes the driver owns (also read by overlay.ts):
  grid: HTMLElement | null;
  scroller: HTMLElement | null;
  overlay: HTMLElement | null;
  formula: TextField | null;
  editing: SheetEditing | null;
  editingPrev: SheetCell | null;
  // overlay.ts per-window state + resize hooks:
  images?: Map<string, { record: SheetImage; el: HTMLElement }>;
  imagePopover?: { el: HTMLElement; target: HTMLElement | null } | null;
  onColResize?: (col: number) => void;
  onRowResize?: (row: number) => void;
  // Exposed to overlay.ts (it no longer imports index.ts):
  scheduleSave: () => void;
  recordHistory: () => void;
  // Exposed to share.ts:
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
  buildExportTable(): HTMLElement;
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

/** Apply a group of inline style properties (the DOM-free stand-in for the
 *  classic `style.cssText = "…"` one-liners in the PDF export table). */
function styleAll(el: HTMLElement, props: Record<string, string>): void {
  for (const [prop, value] of Object.entries(props)) el.style.setProperty(prop, value);
}

export function createSheetDriver(gridHost: Box, formulaHost: Box, entry: SheetEntry): SheetDriver {
  const host = gridHost.__deprecated_el;
  const view = entry.view;

  // Adopt the grid content sheet into this window's shadow root (once).
  adoptMicroSheet(host, CONTENT_CSS);

  // Build the grid scaffold: scroller > table(colgroup/thead/tbody) + overlay.
  const scroller = document.createElement("div");
  scroller.classList.add("sheet-grid-scroller");
  const table = document.createElement("table");
  table.classList.add("sheet-grid");
  const colgroup = document.createElement("colgroup");
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  table.append(colgroup);
  table.append(thead);
  table.append(tbody);
  const overlay = document.createElement("div");
  overlay.classList.add("sheet-overlay");
  scroller.append(table);
  scroller.append(overlay);
  host.append(scroller);
  entry.grid = table;
  entry.scroller = scroller;
  entry.overlay = overlay;

  // Formula-bar input — a native control behind a `TextField` (the driver
  // reads its value / toggles read-only through that seam, never the element).
  const inputEl = document.createElement("input");
  inputEl.setAttribute("type", "text");
  inputEl.classList.add("sheet-formula-input");
  formulaHost.__deprecated_el.append(inputEl);
  const formula = attachTextField(inputEl);
  entry.formula = formula;

  // ── geometry ────────────────────────────────────────────────────────────
  function colWidth(col: number): number {
    return entry.state.cols[colLetter(col)] || DEFAULT_COL_WIDTH;
  }
  function rowHeight(row: number): number {
    return entry.state.rows[String(row)] || DEFAULT_ROW_HEIGHT;
  }
  function cellTd(col: number, row: number): HTMLElement | null {
    return table.querySelector<HTMLElement>(
      'td.sheet-cell[data-col="' + col + '"][data-row="' + row + '"]',
    );
  }
  function cellAddress(td: HTMLElement): { col: number; row: number } {
    return { col: +(td.dataset["col"] ?? "0"), row: +(td.dataset["row"] ?? "0") };
  }

  // ── render ──────────────────────────────────────────────────────────────
  function renderGrid(): void {
    thead.replaceChildren();
    tbody.replaceChildren();
    colgroup.replaceChildren();

    const corner = document.createElement("col");
    corner.style.setProperty("width", HEADER_COL_WIDTH + "px");
    colgroup.append(corner);
    for (let c = 1; c <= DEFAULT_COLS; c++) {
      const colEl = document.createElement("col");
      colEl.style.setProperty("width", colWidth(c) + "px");
      colEl.dataset["col"] = String(c);
      colgroup.append(colEl);
    }

    const headRow = document.createElement("tr");
    const cornerTh = document.createElement("th");
    cornerTh.classList.add("sheet-corner");
    headRow.append(cornerTh);
    for (let c = 1; c <= DEFAULT_COLS; c++) {
      const th = document.createElement("th");
      th.textContent = colLetter(c);
      th.dataset["col"] = String(c);
      const grip = document.createElement("span");
      grip.classList.add("sheet-resize-col");
      grip.dataset["col"] = String(c);
      th.append(grip);
      headRow.append(th);
    }
    thead.append(headRow);

    for (let r = 1; r <= DEFAULT_ROWS; r++) {
      const tr = document.createElement("tr");
      tr.dataset["row"] = String(r);
      tr.style.setProperty("height", rowHeight(r) + "px");
      const rowTh = document.createElement("th");
      rowTh.textContent = String(r);
      rowTh.dataset["row"] = String(r);
      const grip = document.createElement("span");
      grip.classList.add("sheet-resize-row");
      grip.dataset["row"] = String(r);
      rowTh.append(grip);
      tr.append(rowTh);
      for (let c = 1; c <= DEFAULT_COLS; c++) {
        const td = document.createElement("td");
        td.classList.add("sheet-cell");
        td.dataset["col"] = String(c);
        td.dataset["row"] = String(r);
        const span = document.createElement("span");
        span.classList.add("sheet-cell-text");
        td.append(span);
        paintCell(td, c, r);
        tr.append(td);
      }
      tbody.append(tr);
    }
  }

  function paintCell(td: HTMLElement, col: number, row: number): void {
    const cell = entry.state.cells[cellRef(col, row)];
    const span = td.querySelector<HTMLElement>(".sheet-cell-text");
    if (!span) return;
    if (!cell) {
      span.textContent = "";
      delete td.dataset["bold"];
      delete td.dataset["italic"];
      delete td.dataset["align"];
      td.classList.remove("error");
      return;
    }
    span.textContent = formatValue(cell);
    td.dataset["bold"] = cell.bold ? "1" : "";
    td.dataset["italic"] = cell.italic ? "1" : "";
    if (cell.align) td.dataset["align"] = cell.align;
    else delete td.dataset["align"];
    td.classList.toggle("error", typeof cell.v === "string" && cell.v.startsWith("#"));
  }

  function repaintAllCells(): void {
    for (const td of tbody.querySelectorAll<HTMLElement>("td.sheet-cell")) {
      const { col, row } = cellAddress(td);
      paintCell(td, col, row);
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
    formula.setValue(cell?.f != null ? cell.f : cell?.v == null ? "" : String(cell.v));
    td?.scrollIntoView({ block: "nearest", inline: "nearest" });
    refreshToolbarActiveState();
  }

  // ── multi-cell selection ──────────────────────────────────────────────
  function clearSelection(): void {
    if (!entry.selection) return;
    for (const td of table.querySelectorAll("td.sheet-cell.in-range"))
      td.classList.remove("in-range");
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
  function ensureFillHandle(td: HTMLElement): void {
    if (entry.writable === false) return;
    if (td.querySelector(".sheet-fill-handle")) return;
    const h = document.createElement("div");
    h.classList.add("sheet-fill-handle");
    td.append(h);
  }

  function startFill(srcCol: number, srcRow: number): void {
    let lastCol = srcCol;
    let lastRow = srcRow;
    let stop: Dispose = () => {};
    stop = onGlobalPointerStream({
      onMove: (mv: PointerSample) => {
        const otd = descendantUnderPoint(table, mv.clientX, mv.clientY, "td.sheet-cell");
        if (!otd) return;
        const { col: c, row: r } = cellAddress(otd);
        if (c === lastCol && r === lastRow) return;
        lastCol = c;
        lastRow = r;
        let endCol = srcCol;
        let endRow = srcRow;
        if (Math.abs(c - srcCol) >= Math.abs(r - srcRow)) endCol = c;
        else endRow = r;
        setSelection(srcCol, srcRow, endCol, endRow);
      },
      onUp: () => {
        stop();
        commitFill(srcCol, srcRow);
      },
    });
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
    formula.setValue("");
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

  // ── pointer wiring: resize grips, fill handle, cell select ────────────
  // One delegated pointerdown on the table replaces the classic file's three
  // separate listeners (fill-handle-own + resize + cell-select) plus the
  // overlay's clear-selection listener; the branch ORDER below reproduces
  // their old ordering exactly — the fill handle's own listener used to
  // stopPropagation, so a fill drag never cleared the image selection, and
  // every other pointerdown on the grid did.
  function wireGrid(): void {
    table.setAttribute("tabindex", "0");

    onElementDelegated(table, "pointerdown", (target, e) => {
      if (target.closest(".sheet-fill-handle")) {
        e.preventDefault();
        e.stopPropagation();
        const col = +(target.dataOf("td.sheet-cell", "col") ?? "0");
        const row = +(target.dataOf("td.sheet-cell", "row") ?? "0");
        startFill(col, row);
        return;
      }
      void import("./overlay.ts").then((o) => o.clearOverlaySelection(entry));
      if (target.closest(".sheet-resize-col")) {
        if (entry.writable === false) return;
        e.preventDefault();
        startColResize(+(target.dataOf(".sheet-resize-col", "col") ?? "0"), e.x);
        return;
      }
      if (target.closest(".sheet-resize-row")) {
        if (entry.writable === false) return;
        e.preventDefault();
        startRowResize(+(target.dataOf(".sheet-resize-row", "row") ?? "0"), e.y);
        return;
      }
      if (!target.closest("td.sheet-cell")) return;
      const col = +(target.dataOf("td.sheet-cell", "col") ?? "0");
      const row = +(target.dataOf("td.sheet-cell", "row") ?? "0");
      if (entry.editing && (entry.editing.col !== col || entry.editing.row !== row)) {
        commitEdit(0, 0);
      }
      if (e.shift && entry.active) {
        setSelection(entry.active.col, entry.active.row, col, row);
        table.focus();
        return;
      }
      clearSelection();
      setActive(col, row);
      table.focus();
      startRangeDrag(col, row);
    });

    onElementDelegated(table, "dblclick", (target) => {
      if (!target.closest("td.sheet-cell")) return;
      if (entry.writable === false) return;
      enterEdit(
        +(target.dataOf("td.sheet-cell", "col") ?? "0"),
        +(target.dataOf("td.sheet-cell", "row") ?? "0"),
      );
    });

    onElementKeys(table, (k) => {
      if (k.kind !== "down") return;
      if (historyKeydown(entry.history!, k)) return;
      handleGridKey(k);
    });
  }

  function startRangeDrag(startCol: number, startRow: number): void {
    let stop: Dispose = () => {};
    stop = onGlobalPointerStream({
      onMove: (mv: PointerSample) => {
        const otd = descendantUnderPoint(table, mv.clientX, mv.clientY, "td.sheet-cell");
        if (!otd) return;
        const { col: oc, row: or } = cellAddress(otd);
        if (oc === startCol && or === startRow) return;
        setSelection(startCol, startRow, oc, or);
      },
      onUp: () => stop(),
    });
  }

  function handleGridKey(k: KeySample): void {
    if (entry.editing) {
      // An IME composition owns Enter/Escape/Tab while it is in flight —
      // committing the cell there would eat the candidate confirmation and
      // land the half-composed text (#880). Both sources are consulted: the
      // key's own `composing` flag (the browser's `isComposing`) and the
      // field's tracked composition state, so a browser that clears
      // `isComposing` on the confirming keydown still doesn't commit.
      if (k.composing || entry.editing.field.isComposing()) return;
      if (k.key === "Escape") {
        k.preventDefault();
        cancelEdit();
        return;
      }
      if (k.key === "Enter") {
        k.preventDefault();
        commitEdit(0, k.shift ? -1 : 1);
        return;
      }
      if (k.key === "Tab") {
        k.preventDefault();
        commitEdit(k.shift ? -1 : 1, 0);
        return;
      }
      return; // arrows + typing belong to the cell editor
    }
    const { col, row } = entry.active;
    if (k.shift && k.key.startsWith("Arrow")) {
      k.preventDefault();
      const sel = entry.selection || { startCol: col, startRow: row, endCol: col, endRow: row };
      let { endCol, endRow } = sel;
      if (k.key === "ArrowLeft") endCol = Math.max(1, endCol - 1);
      if (k.key === "ArrowRight") endCol = Math.min(DEFAULT_COLS, endCol + 1);
      if (k.key === "ArrowUp") endRow = Math.max(1, endRow - 1);
      if (k.key === "ArrowDown") endRow = Math.min(DEFAULT_ROWS, endRow + 1);
      setSelection(sel.startCol || col, sel.startRow || row, endCol, endRow);
      return;
    }
    switch (k.key) {
      case "ArrowLeft":
        k.preventDefault();
        clearSelection();
        setActive(col - 1, row);
        return;
      case "ArrowRight":
        k.preventDefault();
        clearSelection();
        setActive(col + 1, row);
        return;
      case "ArrowUp":
        k.preventDefault();
        clearSelection();
        setActive(col, row - 1);
        return;
      case "ArrowDown":
        k.preventDefault();
        clearSelection();
        setActive(col, row + 1);
        return;
      case "Tab":
        k.preventDefault();
        setActive(col + (k.shift ? -1 : 1), row);
        return;
      case "Home":
        k.preventDefault();
        setActive(1, row);
        return;
      case "End":
        k.preventDefault();
        setActive(DEFAULT_COLS, row);
        return;
      case "Enter":
        k.preventDefault();
        enterEdit(col, row);
        return;
      case "F2":
        k.preventDefault();
        enterEdit(col, row);
        return;
      case "Delete":
      case "Backspace":
        k.preventDefault();
        if (entry.writable === false) return;
        import("./overlay.ts").then((overlay) => {
          if (overlay.hasSelectedImage(entry)) overlay.deleteSelectedImage(entry);
          else clearSelectionCells();
        });
        return;
    }
    if (k.key.length === 1 && !k.ctrl && !k.meta && !k.alt) {
      if (entry.writable === false) return;
      k.preventDefault();
      enterEdit(col, row, k.key);
    }
  }

  // ── cell editing ──────────────────────────────────────────────────────
  function enterEdit(col: number, row: number, initialText?: string): void {
    if (entry.writable === false) return;
    if (entry.editing) commitEdit(0, 0);
    setActive(col, row);
    const td = cellTd(col, row);
    if (!td) return;
    const span = td.querySelector<HTMLElement>(".sheet-cell-text");
    if (!span) return;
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
    const field = attachEditableText(span);
    field.setValue(text);
    field.setReadOnly(false);
    td.classList.add("editing");
    field.focus();
    // Caret to the end — the offset form of the classic
    // `selectNodeContents` + `collapse(false)` range.
    field.select({ from: text.length, to: text.length });
    const offBlur = field.onBlur(() => {
      if (entry.editing?.td === td) commitEdit(0, 0);
    });
    entry.editing = {
      td,
      col,
      row,
      field,
      detach: () => {
        offBlur();
        field.dispose();
      },
    };
    entry.editingPrev = cur ? { ...cur } : null;
  }

  function commitEdit(dCol: number, dRow: number): void {
    const editing = entry.editing;
    if (!editing) return;
    const { td, col, row, field } = editing;
    const text = field.value();
    field.setReadOnly(true);
    editing.detach();
    td.classList.remove("editing");
    entry.editing = null;
    entry.editingPrev = null;
    setCellValue(col, row, text);
    if (dCol !== 0 || dRow !== 0) setActive(col + dCol, row + dRow);
    table.focus();
  }

  function cancelEdit(): void {
    const editing = entry.editing;
    if (!editing) return;
    const { td, col, row, field } = editing;
    if (entry.editingPrev) entry.state.cells[cellRef(col, row)] = entry.editingPrev;
    else delete entry.state.cells[cellRef(col, row)];
    field.setReadOnly(true);
    editing.detach();
    td.classList.remove("editing");
    paintCell(td, col, row);
    entry.editing = null;
    entry.editingPrev = null;
    if (entry.active.col === col && entry.active.row === row) {
      const cur = entry.state.cells[cellRef(col, row)];
      formula.setValue(cur?.f != null ? cur.f : cur?.v == null ? "" : String(cur.v));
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
      formula.setValue(cur?.f != null ? cur.f : cur?.v == null ? "" : String(cur.v));
    }
    scheduleSave();
    updateStatus();
  }

  // ── column/row resize ─────────────────────────────────────────────────
  function startColResize(col: number, startX: number): void {
    const letter = colLetter(col);
    const startW = colWidth(col);
    const colEl = colgroup.querySelector<HTMLElement>(`col[data-col="${col}"]`);
    if (!colEl) return;
    setBodyCursor("var(--cursor-col-resize)");
    let stop: Dispose = () => {};
    stop = onGlobalPointerStream({
      onMove: (e: PointerSample) => {
        colEl.style.setProperty(
          "width",
          Math.max(MIN_COL_WIDTH, startW + (e.clientX - startX)) + "px",
        );
      },
      onUp: (e: PointerSample) => {
        stop();
        setBodyCursor("");
        const finalW = Math.max(MIN_COL_WIDTH, startW + (e.clientX - startX));
        if (finalW !== startW) entry.history!.record();
        if (finalW === DEFAULT_COL_WIDTH) delete entry.state.cols[letter];
        else entry.state.cols[letter] = finalW;
        scheduleSave();
        entry.onColResize?.(col);
      },
    });
  }

  function startRowResize(row: number, startY: number): void {
    const key = String(row);
    const startH = rowHeight(row);
    const tr = tbody.querySelector<HTMLElement>(`tr[data-row="${row}"]`);
    if (!tr) return;
    setBodyCursor("var(--cursor-row-resize)");
    let stop: Dispose = () => {};
    stop = onGlobalPointerStream({
      onMove: (e: PointerSample) => {
        tr.style.setProperty(
          "height",
          Math.max(MIN_ROW_HEIGHT, startH + (e.clientY - startY)) + "px",
        );
      },
      onUp: (e: PointerSample) => {
        stop();
        setBodyCursor("");
        const finalH = Math.max(MIN_ROW_HEIGHT, startH + (e.clientY - startY));
        if (finalH !== startH) entry.history!.record();
        if (finalH === DEFAULT_ROW_HEIGHT) delete entry.state.rows[key];
        else entry.state.rows[key] = finalH;
        scheduleSave();
        entry.onRowResize?.(row);
      },
    });
  }

  // ── overlay wiring ────────────────────────────────────────────────────
  async function wireOverlay(): Promise<void> {
    const overlayMod = await import("./overlay.ts");
    overlayMod.mountOverlay(entry);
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
    formula.onKeys((k) => {
      if (k.kind !== "down") return;
      if (k.key === "Enter") {
        k.preventDefault();
        const { col, row } = entry.active;
        setCellValue(col, row, formula.value());
        table.focus();
      } else if (k.key === "Escape") {
        k.preventDefault();
        const cell = entry.state.cells[cellRef(entry.active.col, entry.active.row)];
        formula.setValue(cell?.f != null ? cell.f : cell?.v == null ? "" : String(cell.v));
        table.focus();
      }
    });
  }

  // ── writability + status ──────────────────────────────────────────────
  function applyWritability(): void {
    const writable = isWritablePath(entry.path!);
    entry.writable = writable;
    view.setBanner(writable ? null : "Read only — this file lives on another machine.");
    view.setEnabled(writable);
    formula.setReadOnly(!writable);
  }

  function setPeerEditable(editable: boolean): void {
    entry.writable = editable;
    formula.setReadOnly(!editable);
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
    for (const colEl of colgroup.querySelectorAll<HTMLElement>("col[data-col]")) {
      colEl.style.setProperty("width", colWidth(+(colEl.dataset["col"] ?? "0")) + "px");
    }
    for (const tr of tbody.querySelectorAll<HTMLElement>("tr[data-row]")) {
      tr.style.setProperty("height", rowHeight(+(tr.dataset["row"] ?? "0")) + "px");
    }
    for (const td of tbody.querySelectorAll<HTMLElement>("td.sheet-cell")) {
      if (entry.editing?.td === td) continue; // don't clobber an in-progress edit
      const { col, row } = cellAddress(td);
      paintCell(td, col, row);
    }
    import("./overlay.ts").then((o) => o.renderAll(entry)).catch(() => {});
    if (!entry.editing) setActive(entry.active.col, entry.active.row);
    updateStatus();
  }

  // ── export: PDF table (CSV comes from the pure model) ─────────────────
  function headerCell(text: string): HTMLElement {
    const th = document.createElement("th");
    th.textContent = text;
    styleAll(th, {
      border: "1px solid #999",
      padding: "3px 8px",
      background: "#eee",
      color: "#111",
      "font-weight": "bold",
      "text-align": "center",
    });
    return th;
  }

  function buildExportTable(): HTMLElement {
    const { maxCol, maxRow } = usedBounds(entry.state);
    const tableEl = document.createElement("table");
    styleAll(tableEl, {
      "border-collapse": "collapse",
      "font-family": "Arial,Helvetica,sans-serif",
      "font-size": "12px",
      color: "#111",
      background: "#fff",
    });
    if (maxCol === 0 || maxRow === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.textContent = "(empty sheet)";
      styleAll(td, { border: "1px solid #ccc", padding: "6px 10px", color: "#777" });
      tr.append(td);
      tableEl.append(tr);
      return tableEl;
    }
    const head = document.createElement("tr");
    head.append(headerCell(""));
    for (let c = 1; c <= maxCol; c++) head.append(headerCell(colLetter(c)));
    tableEl.append(head);
    for (let r = 1; r <= maxRow; r++) {
      const tr = document.createElement("tr");
      tr.append(headerCell(String(r)));
      for (let c = 1; c <= maxCol; c++) {
        const cell = entry.state.cells[cellRef(c, r)];
        const td = document.createElement("td");
        const css: Record<string, string> = {
          border: "1px solid #ccc",
          padding: "3px 8px",
          "white-space": "nowrap",
        };
        if (cell) {
          css["text-align"] = cell.align || (typeof cell.v === "number" ? "right" : "left");
          if (cell.bold) css["font-weight"] = "bold";
          if (cell.italic) css["font-style"] = "italic";
          td.textContent = formatValue(cell);
        }
        styleAll(td, css);
        tr.append(td);
      }
      tableEl.append(tr);
    }
    return tableEl;
  }

  // ── exposed hooks (overlay.ts / share.ts read these off `entry`) ───────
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
