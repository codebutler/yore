// Renderer-private native Sheet surface.
//
// This is deliberately a small DOM capability, rather than a Sheet app
// driver.  The host and every node below it stay on the renderer side.  The
// only way data leaves this object is through the value-only callbacks in
// SheetSurfaceCallbacks.  In particular, this module has no formula engine,
// history, persistence, VFS, or app imports.

import type {
  SheetCell,
  SheetCellCommit,
  SheetClear,
  SheetFill,
  SheetImageAction,
  SheetHistoryAction,
  SheetPosition,
  SheetResize,
  SheetSelection,
  SheetSelectionChange,
  SheetAction,
  SheetState,
} from "./renderer/sheet-contract.ts";

/** Native event sinks are plain values; HTMLElement/Event objects never
 * cross the renderer boundary. */
export interface SheetSurfaceCallbacks {
  onSelectionChange?: (value: SheetSelectionChange) => void;
  onCellCommit?: (value: SheetCellCommit) => void;
  onClear?: (value: SheetClear) => void;
  onFill?: (value: SheetFill) => void;
  onResize?: (value: SheetResize) => void;
  onImageAction?: (value: SheetImageAction) => void;
  onHistory?: (value: SheetHistoryAction) => boolean;
}

const DEFAULT_COLS = 26;
const DEFAULT_ROWS = 100;
const DEFAULT_COL_WIDTH = 80;
const DEFAULT_ROW_HEIGHT = 22;
const HEADER_COL_WIDTH = 36;
const HEADER_ROW_HEIGHT = 22;
const MIN_COL_WIDTH = 28;
const MIN_ROW_HEIGHT = 16;

// Keep this in lockstep with the classic Sheet grid content rules.  This is
// scoped by the host so the surface works both in a document and in a shadow
// root without leaking app selectors into the renderer's global sheet.
const CONTENT_CSS = `
.sheet-grid-scroller { width: 100%; height: 100%; overflow: auto; position: relative; }
.sheet-grid { border-collapse: separate; border-spacing: 0; table-layout: fixed; width: max-content; font-size: 12px; color: rgb(var(--c-fg)); background: var(--bg-window); }
.sheet-grid th, .sheet-grid td { border-right: 1px solid rgb(var(--c-accent) / 0.15); border-bottom: 1px solid rgb(var(--c-accent) / 0.15); padding: 0; min-width: 24px; height: 22px; box-sizing: border-box; overflow: hidden; white-space: nowrap; }
.sheet-grid thead th { background: rgb(var(--c-accent) / 0.08); color: rgb(var(--c-fg)); font-family: 'VT323', monospace; font-size: 14px; font-weight: 600; text-align: center; line-height: 1; vertical-align: middle; position: sticky; top: 0; z-index: 2; border-right: 1px solid rgb(var(--c-accent) / 0.3); border-bottom: 1px solid rgb(var(--c-accent) / 0.3); }
.sheet-grid tbody th { background: rgb(var(--c-accent) / 0.08); color: rgb(var(--c-fg)); font-family: 'VT323', monospace; font-size: 14px; font-weight: 600; text-align: center; line-height: 1; vertical-align: middle; position: sticky; left: 0; z-index: 1; border-right: 1px solid rgb(var(--c-accent) / 0.3); width: 36px; min-width: 36px; }
.sheet-grid thead th.sheet-corner { left: 0; z-index: 3; width: 36px; min-width: 36px; }
.sheet-grid td.sheet-cell { cursor: var(--cursor-cell); background: var(--bg-window); }
/* 21px fills the 22px row minus its 1px bottom border, so the line box — and the glyphs in it — sit in the middle. */
.sheet-grid td.sheet-cell .sheet-cell-text { display: block; padding: 0 6px; line-height: 21px; box-sizing: border-box; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
.sheet-grid td.sheet-cell.active { outline: 2px solid rgb(var(--c-accent)); outline-offset: -2px; position: relative; z-index: 1; }
.sheet-grid td.sheet-cell.in-range { background: rgb(var(--c-accent) / 0.12); }
.sheet-grid td.sheet-cell.in-range.active { background: var(--bg-window); }
.sheet-grid td.sheet-cell.active .sheet-fill-handle { position: absolute; right: -4px; bottom: -4px; width: 8px; height: 8px; background: rgb(var(--c-accent)); border: 1px solid var(--bg-window); cursor: var(--cursor-crosshair); z-index: 2; }
.sheet-grid td.sheet-cell.editing { outline: 2px solid rgb(var(--c-accent)); outline-offset: -2px; background: var(--bg-window); }
.sheet-grid td.sheet-cell[data-align="center"] .sheet-cell-text { text-align: center; }
.sheet-grid td.sheet-cell[data-align="right"] .sheet-cell-text { text-align: right; }
.sheet-grid td.sheet-cell[data-bold="1"] .sheet-cell-text { font-weight: 700; }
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
.sheet-overlay .sheet-handle.nw { top: -5px; left: -5px; cursor: var(--cursor-nwse-resize); }
.sheet-overlay .sheet-handle.ne { top: -5px; right: -5px; cursor: var(--cursor-nesw-resize); }
.sheet-overlay .sheet-handle.sw { bottom: -5px; left: -5px; cursor: var(--cursor-nesw-resize); }
.sheet-overlay .sheet-handle.se { bottom: -5px; right: -5px; cursor: var(--cursor-nwse-resize); }
.sheet-overlay .sheet-image-popover { position: absolute; display: flex; gap: 2px; padding: 2px; background: var(--bg-window); border: 1px solid rgb(var(--c-accent) / 0.5); z-index: 5; pointer-events: auto; }
.sheet-overlay .sheet-image-popover[hidden] { display: none; }
.sheet-overlay .sheet-image-btn { border: 1px solid rgb(var(--c-accent) / 0.4); background: var(--bg-button); color: rgb(var(--c-fg)); width: 26px; height: 22px; font-size: 12px; cursor: var(--cursor-pointer); }
.sheet-overlay .sheet-image-btn:hover { background: rgb(var(--c-accent) / 0.15); }`;

function colLetter(col: number): string {
  let result = "";
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}

function ref(col: number, row: number): string {
  return colLetter(col) + row;
}

function cellText(cell: SheetCell | undefined): string {
  if (!cell) return "";
  if (cell.f != null) return cell.f;
  if (cell.v == null) return "";
  if (typeof cell.v === "boolean") return cell.v ? "TRUE" : "FALSE";
  return String(cell.v);
}

function displayText(cell: SheetCell | undefined): string {
  if (!cell || cell.v == null) return "";
  if (typeof cell.v === "boolean") return cell.v ? "TRUE" : "FALSE";
  if (typeof cell.v !== "number" || !Number.isFinite(cell.v)) return String(cell.v);
  switch (cell.fmt) {
    case "currency":
      return (
        "$" +
        cell.v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      );
    case "percent":
      return (cell.v * 100).toLocaleString(undefined, { maximumFractionDigits: 2 }) + "%";
    case "number":
      return cell.v.toLocaleString(undefined, { maximumFractionDigits: 10 });
    default:
      return String(cell.v);
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";
const SAFE_MARKUP_TAGS = new Set([
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
  "text",
  "textPath",
  "tspan",
  "defs",
  "linearGradient",
  "radialGradient",
  "stop",
]);
const SAFE_MARKUP_ATTRS = new Set([
  "id",
  "viewBox",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "d",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "points",
  "transform",
  "font-family",
  "font-size",
  "font-weight",
  "paint-order",
  "text-anchor",
  "dominant-baseline",
  "offset",
  "stop-color",
  "stop-opacity",
  "xmlns",
  "version",
  "preserveAspectRatio",
  "width",
  "height",
  "href",
  "startOffset",
  "class",
]);

function safeMarkup(container: HTMLElement, markup: string): void {
  let source: Element;
  try {
    source = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
  } catch {
    return;
  }
  if (!SAFE_MARKUP_TAGS.has(source.tagName)) return;
  const copy = (node: Element): Element | null => {
    if (!SAFE_MARKUP_TAGS.has(node.tagName)) return null;
    const result = document.createElementNS(SVG_NS, node.tagName);
    for (const attribute of node.attributes) {
      if (!SAFE_MARKUP_ATTRS.has(attribute.name)) continue;
      if (attribute.name === "href" && !/^#[A-Za-z0-9_-]+$/.test(attribute.value)) continue;
      if (/\bexpression\s*\(/i.test(attribute.value)) continue;
      if (/\burl\s*\(/i.test(attribute.value) && !/^url\(#[A-Za-z0-9_-]+\)$/.test(attribute.value))
        continue;
      if (/\bjavascript\s*:/i.test(attribute.value)) continue;
      result.setAttribute(attribute.name, attribute.value);
    }
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE)
        result.append(document.createTextNode(child.nodeValue || ""));
      else if (child.nodeType === Node.ELEMENT_NODE) {
        const childCopy = copy(child as Element);
        if (childCopy) result.append(childCopy);
      }
    }
    return result;
  };
  const result = copy(source);
  if (result) container.append(result);
}

export class DomSheetSurface {
  readonly #host: HTMLElement;
  readonly #callbacks: SheetSurfaceCallbacks;
  readonly #scroller: HTMLDivElement;
  readonly #table: HTMLTableElement;
  readonly #colgroup: HTMLTableColElement;
  readonly #thead: HTMLTableSectionElement;
  readonly #tbody: HTMLTableSectionElement;
  readonly #overlay: HTMLDivElement;
  readonly #style: HTMLStyleElement;
  #state: SheetState;
  #lastDocument: SheetState["document"] | null = null;
  #lastEditable: boolean | null = null;
  #active = { col: 1, row: 1 };
  #selection: SheetSelection | null = null;
  #editing: {
    td: HTMLTableCellElement;
    field: HTMLSpanElement;
    col: number;
    row: number;
    before: string;
    blur: () => void;
  } | null = null;
  #composition = false;
  #imageTarget: HTMLElement | null = null;
  #selectedImageId: string | null = null;
  #cellRects: Array<{
    td: HTMLTableCellElement;
    left: number;
    right: number;
    top: number;
    bottom: number;
  }> | null = null;
  #activeDragCancel: (() => void) | null = null;
  #disposed = false;
  #cleanup: Array<() => void> = [];

  constructor(host: HTMLElement, state: SheetState, callbacks: SheetSurfaceCallbacks = {}) {
    this.#host = host;
    this.#state = state;
    this.#callbacks = callbacks;
    this.#style = document.createElement("style");
    this.#style.textContent = CONTENT_CSS;
    host.append(this.#style);
    this.#scroller = document.createElement("div");
    this.#scroller.className = "sheet-grid-scroller";
    this.#table = document.createElement("table");
    this.#table.className = "sheet-grid";
    this.#table.tabIndex = 0;
    this.#colgroup = document.createElement("colgroup");
    this.#thead = document.createElement("thead");
    this.#tbody = document.createElement("tbody");
    this.#table.append(this.#colgroup, this.#thead, this.#tbody);
    this.#overlay = document.createElement("div");
    this.#overlay.className = "sheet-overlay";
    this.#scroller.append(this.#table, this.#overlay);
    host.append(this.#scroller);
    this.#wire();
    this.update(state);
  }

  update(state: SheetState): void {
    if (this.#disposed) return;
    const documentChanged = state.document !== this.#lastDocument;
    const imageSelectionChanged = state.selectedImageId !== this.#selectedImageId;
    const editableChanged = state.editable !== this.#lastEditable;
    const activeChanged =
      state.active.col !== this.#active.col || state.active.row !== this.#active.row;
    if (this.#editing && (documentChanged || !state.editable)) this.#cancelEdit();
    this.#state = state;
    this.#selection = state.selection;
    this.#selectedImageId = state.selectedImageId;
    this.#lastEditable = state.editable;
    if (documentChanged) {
      this.#renderGrid();
      this.#renderImages();
      this.#lastDocument = state.document;
    } else if (imageSelectionChanged || editableChanged) {
      this.#syncSelectedImage(false);
    }
    this.#setActive(state.active.col, state.active.row, false, activeChanged);
    this.#setSelection(this.#selection, false);
  }

  focus(): void {
    if (!this.#disposed) this.#table.focus();
  }

  command(action: SheetAction): void {
    if (action.type === "focus") this.focus();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#editing) this.#stopEditing();
    this.#activeDragCancel?.();
    this.#activeDragCancel = null;
    for (const dispose of this.#cleanup.splice(0)) dispose();
    this.#host.replaceChildren();
  }

  get active(): { readonly col: number; readonly row: number } {
    return this.#active;
  }
  get selection(): SheetSelection | null {
    return this.#selection;
  }

  #document(): SheetState["document"] {
    return this.#state.document;
  }
  #colWidth(col: number): number {
    return this.#document().cols[colLetter(col)] || DEFAULT_COL_WIDTH;
  }
  #rowHeight(row: number): number {
    return this.#document().rows[String(row)] || DEFAULT_ROW_HEIGHT;
  }
  #td(col: number, row: number): HTMLTableCellElement | null {
    return this.#table.querySelector<HTMLTableCellElement>(
      `td.sheet-cell[data-col="${col}"][data-row="${row}"]`,
    );
  }
  #editable(): boolean {
    return this.#state.editable;
  }

  #renderGrid(): void {
    this.#cellRects = null;
    if (this.#tbody.childElementCount === 0) {
      const corner = document.createElement("col");
      corner.style.width = HEADER_COL_WIDTH + "px";
      this.#colgroup.append(corner);
      for (let c = 1; c <= DEFAULT_COLS; c++) {
        const col = document.createElement("col");
        col.dataset.col = String(c);
        this.#colgroup.append(col);
      }
      const headerRow = document.createElement("tr");
      const cornerHeader = document.createElement("th");
      cornerHeader.className = "sheet-corner";
      headerRow.append(cornerHeader);
      for (let c = 1; c <= DEFAULT_COLS; c++) {
        const header = document.createElement("th");
        header.dataset.col = String(c);
        header.textContent = colLetter(c);
        const grip = document.createElement("span");
        grip.className = "sheet-resize-col";
        grip.dataset.col = String(c);
        header.append(grip);
        headerRow.append(header);
      }
      this.#thead.append(headerRow);
      for (let r = 1; r <= DEFAULT_ROWS; r++) {
        const row = document.createElement("tr");
        row.dataset.row = String(r);
        const rowHeader = document.createElement("th");
        rowHeader.dataset.row = String(r);
        rowHeader.textContent = String(r);
        const grip = document.createElement("span");
        grip.className = "sheet-resize-row";
        grip.dataset.row = String(r);
        rowHeader.append(grip);
        row.append(rowHeader);
        for (let c = 1; c <= DEFAULT_COLS; c++) {
          const cell = document.createElement("td");
          cell.className = "sheet-cell";
          cell.dataset.col = String(c);
          cell.dataset.row = String(r);
          const text = document.createElement("span");
          text.className = "sheet-cell-text";
          cell.append(text);
          row.append(cell);
        }
        this.#tbody.append(row);
      }
    }
    for (let c = 1; c <= DEFAULT_COLS; c++) {
      this.#colgroup.querySelector<HTMLElement>(`col[data-col="${c}"]`)!.style.width =
        this.#colWidth(c) + "px";
    }
    for (let r = 1; r <= DEFAULT_ROWS; r++) {
      this.#tbody.querySelector<HTMLElement>(`tr[data-row="${r}"]`)!.style.height =
        this.#rowHeight(r) + "px";
    }
    for (const cell of this.#tbody.querySelectorAll<HTMLTableCellElement>("td.sheet-cell")) {
      this.#paintCell(cell, Number(cell.dataset.col), Number(cell.dataset.row));
    }
  }

  #paintCell(td: HTMLTableCellElement, col: number, row: number): void {
    const cell = this.#document().cells[ref(col, row)];
    const span = td.querySelector<HTMLElement>(".sheet-cell-text");
    if (!span) return;
    span.textContent = displayText(cell);
    if (cell?.bold) td.dataset.bold = "1";
    else delete td.dataset.bold;
    if (cell?.italic) td.dataset.italic = "1";
    else delete td.dataset.italic;
    if (cell?.align) td.dataset.align = cell.align;
    else delete td.dataset.align;
    td.classList.toggle("error", typeof cell?.v === "string" && cell.v.startsWith("#"));
  }

  #setActive(col: number, row: number, emit = true, scroll = true): void {
    col = Math.max(1, Math.min(DEFAULT_COLS, col));
    row = Math.max(1, Math.min(DEFAULT_ROWS, row));
    this.#td(this.#active.col, this.#active.row)?.classList.remove("active");
    this.#td(this.#active.col, this.#active.row)?.querySelector(".sheet-fill-handle")?.remove();
    this.#active = { col, row };
    const td = this.#td(col, row);
    td?.classList.add("active");
    if (td && this.#editable()) {
      const handle = document.createElement("div");
      handle.className = "sheet-fill-handle";
      td.append(handle);
    }
    if (scroll) td?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (emit) this.#emitSelection();
  }

  #setSelection(selection: SheetSelection | null, emit = true): void {
    for (const td of this.#table.querySelectorAll("td.sheet-cell.in-range"))
      td.classList.remove("in-range");
    this.#selection =
      selection &&
      (selection.start.col !== selection.end.col || selection.start.row !== selection.end.row)
        ? selection
        : null;
    if (this.#selection)
      for (
        let r = Math.min(this.#selection.start.row, this.#selection.end.row);
        r <= Math.max(this.#selection.start.row, this.#selection.end.row);
        r++
      )
        for (
          let c = Math.min(this.#selection.start.col, this.#selection.end.col);
          c <= Math.max(this.#selection.start.col, this.#selection.end.col);
          c++
        )
          this.#td(c, r)?.classList.add("in-range");
    if (emit) this.#emitSelection();
  }

  #emitSelection(): void {
    this.#callbacks.onSelectionChange?.({
      active: { ...this.#active },
      selection: this.#selection
        ? { start: { ...this.#selection.start }, end: { ...this.#selection.end } }
        : null,
    });
  }

  #wire(): void {
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (event: HTMLElementEventMap[K]) => void,
    ): void => {
      this.#table.addEventListener(type, fn as EventListener);
      this.#cleanup.push(() => this.#table.removeEventListener(type, fn as EventListener));
    };
    on("pointerdown", (event) => this.#pointerDown(event as PointerEvent));
    on("dblclick", (event) => {
      const td = (event.target as Element).closest<HTMLTableCellElement>("td.sheet-cell");
      if (td && this.#editable()) this.#beginEdit(+td.dataset.col!, +td.dataset.row!);
    });
    on("keydown", (event) => this.#keyDown(event as KeyboardEvent));
    on("compositionstart", () => {
      this.#composition = true;
    });
    on("compositionend", () => {
      this.#composition = false;
    });
    const invalidateRects = (): void => {
      this.#cellRects = null;
    };
    this.#scroller.addEventListener("scroll", invalidateRects, { passive: true });
    this.#cleanup.push(() => this.#scroller.removeEventListener("scroll", invalidateRects));
  }

  #pointerDown(event: PointerEvent): void {
    const target = event.target as Element;
    if (event.button === 2) {
      this.#secondaryPress(target);
      return;
    }
    const handle = target.closest<HTMLElement>(".sheet-fill-handle");
    if (handle) {
      if (this.#editable()) {
        event.preventDefault();
        this.#dragFill(this.#active.col, this.#active.row, event);
      }
      return;
    }
    this.#clearImageSelection();
    const colGrip = target.closest<HTMLElement>(".sheet-resize-col");
    if (colGrip && this.#editable()) {
      event.preventDefault();
      this.#resize("column", +colGrip.dataset.col!, event);
      return;
    }
    const rowGrip = target.closest<HTMLElement>(".sheet-resize-row");
    if (rowGrip && this.#editable()) {
      event.preventDefault();
      this.#resize("row", +rowGrip.dataset.row!, event);
      return;
    }
    const image = target.closest<HTMLElement>(".sheet-image");
    if (image) {
      this.#selectImage(image);
      this.#dragImage(image, event);
      return;
    }
    const td = target.closest<HTMLTableCellElement>("td.sheet-cell");
    if (!td) return;
    const col = +td.dataset.col!,
      row = +td.dataset.row!;
    if (event.shiftKey) {
      this.#setSelection({ start: this.#active, end: { col, row } });
      this.focus();
      return;
    } else {
      this.#setSelection(null, false);
      this.#setActive(col, row, true);
    }
    this.focus();
    this.#dragRange(col, row, event);
  }

  // A right-press makes the pressed cell the one a context menu acts on,
  // unless it lands inside the current range, which it keeps (as spreadsheets
  // do). It never starts a drag, a resize, or an edit.
  #secondaryPress(target: Element): void {
    const td = target.closest<HTMLTableCellElement>("td.sheet-cell");
    if (!td) return;
    const col = +td.dataset.col!,
      row = +td.dataset.row!;
    const s = this.#selection;
    const inside =
      s &&
      col >= Math.min(s.start.col, s.end.col) &&
      col <= Math.max(s.start.col, s.end.col) &&
      row >= Math.min(s.start.row, s.end.row) &&
      row <= Math.max(s.start.row, s.end.row);
    if (!inside) {
      this.#clearImageSelection();
      this.#setSelection(null, false);
      this.#setActive(col, row, true);
    }
    this.focus();
  }

  #globalDrag(
    onMove: (event: PointerEvent) => void,
    onUp: (event: PointerEvent) => void,
    onCancel: () => void = () => {},
  ): void {
    this.#activeDragCancel?.();
    const move = (e: PointerEvent) => onMove(e);
    const up = (e: PointerEvent) => {
      cleanup();
      onUp(e);
    };
    const cleanup = (): void => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", cancel);
      if (this.#activeDragCancel === cancel) this.#activeDragCancel = null;
    };
    const cancel = (): void => {
      cleanup();
      onCancel();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", cancel);
    this.#activeDragCancel = cancel;
  }

  #cellAt(event: PointerEvent): HTMLTableCellElement | null {
    if (!this.#cellRects) {
      this.#cellRects = [
        ...this.#table.querySelectorAll<HTMLTableCellElement>("td.sheet-cell"),
      ].map((td) => {
        const rect = td.getBoundingClientRect();
        return { td, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      });
    }
    return (
      this.#cellRects.find(
        (rect) =>
          event.clientX >= rect.left &&
          event.clientX < rect.right &&
          event.clientY >= rect.top &&
          event.clientY < rect.bottom,
      )?.td || null
    );
  }
  #dragRange(col: number, row: number, _event: PointerEvent): void {
    this.#globalDrag(
      (move) => {
        const td = this.#cellAt(move);
        if (td)
          this.#setSelection({
            start: { col, row },
            end: { col: +td.dataset.col!, row: +td.dataset.row! },
          });
      },
      () => {},
    );
  }
  #dragFill(col: number, row: number, _event: PointerEvent): void {
    this.#globalDrag(
      (move) => {
        const td = this.#cellAt(move);
        if (td) {
          const targetCol = +td.dataset.col!;
          const targetRow = +td.dataset.row!;
          const horizontal = Math.abs(targetCol - col) >= Math.abs(targetRow - row);
          this.#setSelection({
            start: { col, row },
            end: horizontal ? { col: targetCol, row } : { col, row: targetRow },
          });
        }
      },
      () => {
        const s = this.#selection;
        if (s && (s.start.col !== s.end.col || s.start.row !== s.end.row))
          this.#callbacks.onFill?.({
            source: { col, row },
            selection: { start: { ...s.start }, end: { ...s.end } },
          });
      },
    );
  }

  #resize(axis: "column" | "row", index: number, event: PointerEvent): void {
    const start = axis === "column" ? this.#colWidth(index) : this.#rowHeight(index);
    const origin = axis === "column" ? event.clientX : event.clientY;
    const previousCursor = document.body.style.cursor;
    document.body.style.cursor =
      axis === "column" ? "var(--cursor-col-resize)" : "var(--cursor-row-resize)";
    const node =
      axis === "column"
        ? this.#colgroup.querySelector<HTMLElement>(`col[data-col="${index}"]`)
        : this.#tbody.querySelector<HTMLElement>(`tr[data-row="${index}"]`);
    const restoreCursor = (): void => {
      document.body.style.cursor = previousCursor;
    };
    this.#globalDrag(
      (move) => {
        const size = Math.max(
          axis === "column" ? MIN_COL_WIDTH : MIN_ROW_HEIGHT,
          start + (axis === "column" ? move.clientX - origin : move.clientY - origin),
        );
        if (axis === "column") node?.style.setProperty("width", size + "px");
        else node?.style.setProperty("height", size + "px");
        this.#cellRects = null;
      },
      (up) => {
        restoreCursor();
        const size = Math.max(
          axis === "column" ? MIN_COL_WIDTH : MIN_ROW_HEIGHT,
          start + (axis === "column" ? up.clientX - origin : up.clientY - origin),
        );
        if (size !== start) this.#callbacks.onResize?.({ axis, index, size });
      },
      () => {
        restoreCursor();
        if (axis === "column") node?.style.setProperty("width", start + "px");
        else node?.style.setProperty("height", start + "px");
      },
    );
  }

  #keyDown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) {
      const type =
        event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey)
          ? "redo"
          : "undo";
      if (this.#callbacks.onHistory?.({ type })) {
        event.preventDefault();
        return;
      }
    }
    if (this.#editing) {
      if (this.#composition || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        this.#cancelEdit();
      } else if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        this.#commitEdit(
          event.key === "Tab" ? (event.shiftKey ? -1 : 1) : 0,
          event.key === "Enter" ? (event.shiftKey ? -1 : 1) : 0,
        );
      }
      return;
    }
    const { col, row } = this.#active;
    let next: [number, number] | null = null;
    if (event.shiftKey && event.key.startsWith("Arrow")) {
      const s = this.#selection || { start: { col, row }, end: { col, row } };
      next = [
        event.key === "ArrowLeft"
          ? Math.max(1, s.end.col - 1)
          : event.key === "ArrowRight"
            ? Math.min(DEFAULT_COLS, s.end.col + 1)
            : s.end.col,
        event.key === "ArrowUp"
          ? Math.max(1, s.end.row - 1)
          : event.key === "ArrowDown"
            ? Math.min(DEFAULT_ROWS, s.end.row + 1)
            : s.end.row,
      ];
      event.preventDefault();
      this.#setSelection({ start: s.start, end: { col: next[0], row: next[1] } });
      return;
    }
    if (event.key === "ArrowLeft") next = [col - 1, row];
    if (event.key === "ArrowRight" || event.key === "Tab")
      next = [col + (event.shiftKey ? -1 : 1), row];
    if (event.key === "ArrowUp") next = [col, row - 1];
    if (event.key === "ArrowDown") next = [col, row + 1];
    if (event.key === "Home") next = [1, row];
    if (event.key === "End") next = [DEFAULT_COLS, row];
    if (next) {
      event.preventDefault();
      this.#setSelection(null, false);
      this.#setActive(next[0], next[1], true);
      return;
    }
    if ((event.key === "Delete" || event.key === "Backspace") && this.#editable()) {
      event.preventDefault();
      if (this.#imageTarget?.dataset.id) {
        this.#callbacks.onImageAction?.({ type: "delete", imageId: this.#imageTarget.dataset.id });
        return;
      }
      const selection = this.#selection || { start: { ...this.#active }, end: { ...this.#active } };
      this.#callbacks.onClear?.({
        selection: { start: { ...selection.start }, end: { ...selection.end } },
      });
      return;
    }
    if ((event.key === "F2" || event.key === "Enter") && this.#editable()) {
      event.preventDefault();
      this.#beginEdit(col, row);
      return;
    }
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      this.#editable()
    ) {
      event.preventDefault();
      this.#beginEdit(col, row, event.key);
    }
  }

  #beginEdit(col: number, row: number, initial?: string): void {
    if (!this.#editable()) return;
    if (this.#editing) this.#commitEdit(0, 0);
    this.#setActive(col, row);
    const td = this.#td(col, row);
    if (!td) return;
    const field = td.querySelector<HTMLSpanElement>(".sheet-cell-text");
    if (!field) return;
    const before = cellText(this.#document().cells[ref(col, row)]);
    field.contentEditable = "true";
    field.spellcheck = false;
    field.textContent = initial ?? before;
    td.classList.add("editing");
    const blur = (): void => {
      if (this.#editing?.field === field && !this.#composition) this.#commitEdit(0, 0);
    };
    this.#editing = { td, field, col, row, before, blur };
    field.addEventListener("blur", blur);
    field.focus();
    const range = document.createRange();
    range.selectNodeContents(field);
    range.collapse(false);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  #stopEditing(): void {
    if (!this.#editing) return;
    const editing = this.#editing;
    this.#editing = null;
    editing.field.removeEventListener("blur", editing.blur);
    editing.field.contentEditable = "false";
    editing.td.classList.remove("editing");
  }
  #commitEdit(dCol: number, dRow: number): void {
    const edit = this.#editing;
    if (!edit) return;
    const text = edit.field.textContent || "";
    this.#stopEditing();
    this.#callbacks.onCellCommit?.({ position: { col: edit.col, row: edit.row }, text });
    if (dCol || dRow) this.#setActive(edit.col + dCol, edit.row + dRow);
    this.focus();
  }
  #cancelEdit(): void {
    const edit = this.#editing;
    if (!edit) return;
    edit.field.textContent = edit.before;
    this.#stopEditing();
    this.#paintCell(edit.td, edit.col, edit.row);
    this.focus();
  }

  #anchorPixels(anchor: SheetPosition): { x: number; y: number } {
    let x = HEADER_COL_WIDTH;
    for (let c = 1; c < anchor.col; c++) x += this.#colWidth(c);
    let y = HEADER_ROW_HEIGHT;
    for (let r = 1; r < anchor.row; r++) y += this.#rowHeight(r);
    return { x: x + (anchor.dx || 0), y: y + (anchor.dy || 0) };
  }
  #pixelsAnchor(x: number, y: number): SheetPosition {
    let col = 1,
      left = HEADER_COL_WIDTH;
    for (; col < DEFAULT_COLS && left + this.#colWidth(col) <= x; col++)
      left += this.#colWidth(col);
    let row = 1,
      top = HEADER_ROW_HEIGHT;
    for (; row < DEFAULT_ROWS && top + this.#rowHeight(row) <= y; row++)
      top += this.#rowHeight(row);
    return { col, row, dx: Math.max(0, x - left), dy: Math.max(0, y - top) };
  }
  #renderImages(): void {
    this.#overlay.replaceChildren();
    this.#imageTarget = null;
    for (const record of this.#document().images) {
      const el = document.createElement("div");
      el.className = "sheet-image";
      el.dataset.id = record.id;
      el.dataset.kind = record.kind;
      const p = this.#anchorPixels(record.anchor);
      el.style.left = p.x + "px";
      el.style.top = p.y + "px";
      el.style.width = record.w + "px";
      el.style.height = record.h + "px";
      if (record.kind === "image") {
        const image = document.createElement("img");
        image.src = record.src;
        image.alt = record.alt;
        image.draggable = false;
        el.append(image);
      } else safeMarkup(el, record.markup);
      this.#overlay.append(el);
      el.addEventListener("pointerdown", (e) => {
        if (!(e.target as Element).closest(".sheet-handle")) {
          if (this.#editable()) this.#dragImage(el, e);
          else this.#selectImage(el);
        }
      });
      el.addEventListener("dblclick", (e) => {
        e.preventDefault();
        if (this.#editable())
          this.#callbacks.onImageAction?.({ type: "edit-request", imageId: record.id });
      });
    }
    this.#syncSelectedImage(false);
  }
  #syncSelectedImage(emit: boolean): void {
    for (const image of this.#overlay.querySelectorAll<HTMLElement>(".sheet-image.selected")) {
      if (image.dataset.id !== this.#selectedImageId) {
        image.classList.remove("selected");
        image.querySelectorAll(".sheet-handle").forEach((handle) => handle.remove());
      }
    }
    this.#overlay.querySelector(".sheet-image-popover")?.remove();
    if (!this.#selectedImageId) {
      this.#imageTarget = null;
      return;
    }
    const selected = [...this.#overlay.querySelectorAll<HTMLElement>(".sheet-image")].find(
      (image) => image.dataset.id === this.#selectedImageId,
    );
    if (selected) this.#selectImage(selected, emit);
    else {
      this.#selectedImageId = null;
      this.#imageTarget = null;
      this.#callbacks.onImageAction?.({ type: "select", imageId: null });
    }
  }
  #clearImageSelection(emit = true): void {
    if (!this.#imageTarget && !this.#selectedImageId) return;
    this.#imageTarget?.classList.remove("selected");
    this.#imageTarget?.querySelectorAll(".sheet-handle").forEach((handle) => handle.remove());
    this.#overlay.querySelector(".sheet-image-popover")?.remove();
    this.#imageTarget = null;
    this.#selectedImageId = null;
    if (emit) this.#callbacks.onImageAction?.({ type: "select", imageId: null });
  }
  #selectImage(el: HTMLElement, emit = true): void {
    for (const image of this.#overlay.querySelectorAll(".sheet-image.selected"))
      image.classList.remove("selected");
    this.#overlay.querySelector(".sheet-image-popover")?.remove();
    this.#imageTarget = el;
    this.#selectedImageId = el.dataset.id || null;
    el.classList.add("selected");
    if (!this.#editable()) {
      if (emit) this.#callbacks.onImageAction?.({ type: "select", imageId: el.dataset.id || "" });
      return;
    }
    this.#addImageControls(el);
    const popover = document.createElement("div");
    popover.className = "sheet-image-popover";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "sheet-image-btn";
    const editIcon = document.createElement("span");
    editIcon.className = "px-icon px-pencil";
    edit.append(editIcon);
    edit.title = "Edit";
    edit.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const imageId = el.dataset.id;
      if (imageId) this.#callbacks.onImageAction?.({ type: "edit-request", imageId });
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "sheet-image-btn";
    const removeIcon = document.createElement("span");
    removeIcon.className = "px-icon px-trash";
    remove.append(removeIcon);
    remove.title = "Delete";
    remove.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const imageId = el.dataset.id;
      if (imageId) this.#callbacks.onImageAction?.({ type: "delete", imageId });
    });
    if (el.dataset.kind === "image") edit.style.display = "none";
    popover.append(edit, remove);
    this.#overlay.append(popover);
    const popoverWidth = popover.offsetWidth || 56;
    const popoverHeight = popover.offsetHeight || 26;
    const left = el.offsetLeft + el.offsetWidth / 2 - popoverWidth / 2;
    const above = el.offsetTop - popoverHeight - 4;
    const top = above < 0 ? el.offsetTop + el.offsetHeight + 4 : above;
    popover.style.left = Math.max(0, left) + "px";
    popover.style.top = Math.max(0, top) + "px";
    if (emit) this.#callbacks.onImageAction?.({ type: "select", imageId: el.dataset.id || "" });
    this.focus();
  }
  #addImageControls(el: HTMLElement): void {
    for (const h of el.querySelectorAll(".sheet-handle")) h.remove();
    for (const corner of ["nw", "ne", "sw", "se"]) {
      const h = document.createElement("div");
      h.className = "sheet-handle " + corner;
      h.dataset.corner = corner;
      h.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.#resizeImage(el, corner, e);
      });
      el.append(h);
    }
  }
  #dragImage(el: HTMLElement, event: PointerEvent): void {
    if (!this.#editable()) return;
    event.preventDefault();
    this.#selectImage(el);
    const x = event.clientX,
      y = event.clientY,
      left = el.offsetLeft,
      top = el.offsetTop;
    let moved = false;
    el.classList.add("dragging");
    this.#globalDrag(
      (move) => {
        const dx = move.clientX - x;
        const dy = move.clientY - y;
        if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
        el.style.left = left + dx + "px";
        el.style.top = top + dy + "px";
      },
      () => {
        el.classList.remove("dragging");
        const imageId = el.dataset.id;
        if (imageId && moved)
          this.#callbacks.onImageAction?.({
            type: "move",
            imageId,
            anchor: this.#pixelsAnchor(el.offsetLeft, el.offsetTop),
          });
      },
      () => {
        el.classList.remove("dragging");
        el.style.left = left + "px";
        el.style.top = top + "px";
      },
    );
  }
  #resizeImage(el: HTMLElement, corner: string, event: PointerEvent): void {
    if (!this.#editable()) return;
    const x = event.clientX,
      y = event.clientY,
      left = el.offsetLeft,
      top = el.offsetTop,
      width = el.offsetWidth,
      height = el.offsetHeight;
    this.#globalDrag(
      (move) => {
        const dx = move.clientX - x,
          dy = move.clientY - y;
        let w = width,
          h = height,
          l = left,
          t = top;
        if (corner.includes("e")) w = Math.max(20, width + dx);
        if (corner.includes("s")) h = Math.max(20, height + dy);
        if (corner.includes("w")) {
          w = Math.max(20, width - dx);
          l = left + width - w;
        }
        if (corner.includes("n")) {
          h = Math.max(20, height - dy);
          t = top + height - h;
        }
        if (move.shiftKey) {
          const ratio = width / height;
          if (w / h > ratio) w = h * ratio;
          else h = w / ratio;
        }
        el.style.left = l + "px";
        el.style.top = t + "px";
        el.style.width = w + "px";
        el.style.height = h + "px";
      },
      () => {
        const imageId = el.dataset.id;
        if (
          imageId &&
          (el.offsetLeft !== left ||
            el.offsetTop !== top ||
            el.offsetWidth !== width ||
            el.offsetHeight !== height)
        )
          this.#callbacks.onImageAction?.({
            type: "resize",
            imageId,
            anchor: this.#pixelsAnchor(el.offsetLeft, el.offsetTop),
            w: el.offsetWidth,
            h: el.offsetHeight,
          });
      },
      () => {
        el.style.left = left + "px";
        el.style.top = top + "px";
        el.style.width = width + "px";
        el.style.height = height + "px";
      },
    );
  }
}
