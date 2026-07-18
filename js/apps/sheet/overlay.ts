// Sheet image overlay — clipart + FancyText shapes that float above
// the cell grid. Each image is anchored to a (col, row) cell with a
// pixel offset (dx, dy), so resizing a column shifts every image to
// the right of it. Width/height are stored in pixels.
//
// Per-window state lives on the Sheet's `entry` object as
//   entry.overlay  — the .sheet-overlay container
//   entry.images   — Map<imageId, { record, el, handles? }>
//   entry.imagePopover — { el, target }
//
// One popover per Sheet window, lazy-created on first selection.
//
// DOM-typed driver (`.hostEl()` companion module of sheet-window.ts):
// checked with the real `dom` lib by tsconfig.drivers.json (whose `files`
// list also exempts it from the no-DOM gate), zero `any`.

import {
  colLetter,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
  type SheetAnchor,
  type SheetImage,
  type SheetState,
} from "./sheet-model.ts";
import type { SheetEntry } from "./sheet-window.ts";
import { tooltip } from "../../tooltip.ts";

// scheduleSave / recordHistory are exposed on the Sheet `entry` by the
// sheet-window.ts driver (this module no longer imports index.js).
const scheduleSave = (entry: SheetEntry) => entry.scheduleSave();
const recordHistory = (entry: SheetEntry) => entry.recordHistory();

const HEADER_COL_WIDTH = 36;
const HEADER_ROW_HEIGHT = 22; // matches DEFAULT_ROW_HEIGHT for the header
const DEFAULT_IMAGE_W = 120;
const DEFAULT_IMAGE_H = 90;

let nextId = Math.floor(Math.random() * 1e6);

// ── Geometry ──────────────────────────────────────────────────────────

function colX(state: SheetState, col: number): number {
  // x of the left edge of `col` (1-based) relative to the table's
  // content origin. Includes the row-header column on the left.
  let x = HEADER_COL_WIDTH;
  for (let c = 1; c < col; c++) {
    const letter = colLetter(c);
    x += state.cols[letter] || DEFAULT_COL_WIDTH;
  }
  return x;
}

function rowY(state: SheetState, row: number): number {
  let y = HEADER_ROW_HEIGHT;
  for (let r = 1; r < row; r++) {
    y += state.rows[String(r)] || DEFAULT_ROW_HEIGHT;
  }
  return y;
}

function anchorToPixels(state: SheetState, anchor: SheetAnchor): { x: number; y: number } {
  return {
    x: colX(state, anchor.col) + (anchor.dx || 0),
    y: rowY(state, anchor.row) + (anchor.dy || 0),
  };
}

// Find the cell whose top-left is at-or-before (x, y), and the
// pixel offset within that cell. Used when an image is dropped/resized
// so the anchor stays tied to a sensible cell.
function pixelsToAnchor(state: SheetState, x: number, y: number): SheetAnchor {
  let cx = HEADER_COL_WIDTH,
    col = 1;
  for (let c = 1; c <= DEFAULT_COLS; c++) {
    const w = state.cols[colLetter(c)] || DEFAULT_COL_WIDTH;
    if (cx + w > x) {
      col = c;
      break;
    }
    cx += w;
    col = c + 1;
  }
  col = Math.min(DEFAULT_COLS, col);
  let cy = HEADER_ROW_HEIGHT,
    row = 1;
  for (let r = 1; r <= DEFAULT_ROWS; r++) {
    const h = state.rows[String(r)] || DEFAULT_ROW_HEIGHT;
    if (cy + h > y) {
      row = r;
      break;
    }
    cy += h;
    row = r + 1;
  }
  row = Math.min(DEFAULT_ROWS, row);
  return {
    col,
    row,
    dx: Math.max(0, x - colX(state, col)),
    dy: Math.max(0, y - rowY(state, row)),
  };
}

// ── Render ────────────────────────────────────────────────────────────

export async function mountOverlay(entry: SheetEntry): Promise<void> {
  if (entry.images) return;
  entry.images = new Map();
  // If the sheet already has FancyText records, pre-load the renderer
  // so the first paint has visible content instead of a placeholder.
  if (entry.state.images.some((im) => im.kind === "fancytext")) {
    await ensureFancyTextRenderer();
  }
  renderAll(entry);

  // Re-anchor / reposition every image after a column or row resize.
  entry.onColResize = () => repositionAll(entry);
  entry.onRowResize = () => repositionAll(entry);
}

export function renderAll(entry: SheetEntry): void {
  // Wipe and rebuild — cheap for handfuls of images.
  const overlay = entry.overlay as HTMLElement;
  while (overlay.firstChild) overlay.removeChild(overlay.firstChild);
  entry.images = new Map();
  for (const rec of entry.state.images) mountImage(entry, rec);
}

function repositionAll(entry: SheetEntry): void {
  for (const { record, el } of (entry.images as NonNullable<SheetEntry["images"]>).values()) {
    const { x, y } = anchorToPixels(entry.state, record.anchor);
    el.style.left = x + "px";
    el.style.top = y + "px";
  }
}

function mountImage(entry: SheetEntry, record: SheetImage): HTMLElement {
  const overlay = entry.overlay as HTMLElement;
  const el = document.createElement("div");
  el.className = "sheet-image";
  el.dataset.id = record.id;
  const { x, y } = anchorToPixels(entry.state, record.anchor);
  el.style.left = x + "px";
  el.style.top = y + "px";
  el.style.width = record.w + "px";
  el.style.height = record.h + "px";
  el.appendChild(renderInner(record));
  el.addEventListener("pointerdown", (e) => onImagePointerDown(entry, record, el, e));
  el.addEventListener("dblclick", (e) => {
    if (record.kind !== "fancytext") return;
    e.preventDefault();
    void editImage(entry, el);
  });
  overlay.appendChild(el);
  (entry.images as NonNullable<SheetEntry["images"]>).set(record.id, { record, el });
  return el;
}

function renderInner(record: SheetImage): Element {
  if (record.kind === "clipart") {
    const img = document.createElement("img");
    img.src = record.src as string;
    img.alt = (record.title as string) || "Clipart";
    img.draggable = false;
    return img;
  }
  // FancyText branch is wired in task #6; renderInner is called again
  // via remountImage when the user edits the text/style.
  if (record.kind === "fancytext") return renderFancyTextNode(record);
  const fallback = document.createElement("span");
  fallback.textContent = "[?]";
  return fallback;
}

// fancytext.js's exported picker/renderer shape, typed by hand: its own
// JS-inferred signature over-narrows `initialStyle`/`styleId` to the
// literal `null` default (no JSDoc to widen it), which rejects the
// `unknown` values SheetImage.styleId actually carries. A small structural
// interface at the import site — per the driver rule for untyped .js
// seams — is more accurate than trusting that inference.
interface FancyTextPickerResult {
  text: string;
  styleId: number;
}
interface FancyTextModule {
  renderFancyText(text: string, styleId: unknown): SVGElement | null;
  openFancyTextPicker(opts?: {
    initialText?: string;
    initialStyle?: unknown;
  }): Promise<FancyTextPickerResult | null>;
}

async function importFancyText(): Promise<FancyTextModule> {
  return (await import("../../fancytext.ts")) as unknown as FancyTextModule;
}

// Lazy-loaded FancyText renderer — kept as a module-level cache so we
// only import the Write module once. Callers that need it before a
// render (insertFancyText, mountOverlay with existing fancytext)
// await ensureFancyTextRenderer.
let fancyTextMod: FancyTextModule | null = null;
let fancyTextLoading: Promise<FancyTextModule> | null = null;

async function ensureFancyTextRenderer(): Promise<FancyTextModule> {
  if (fancyTextMod) return fancyTextMod;
  fancyTextLoading ??= importFancyText().then((m) => {
    fancyTextMod = m;
    return m;
  });
  return fancyTextLoading;
}

function renderFancyTextNode(record: SheetImage): Element {
  if (fancyTextMod) {
    const real = fancyTextMod.renderFancyText((record.text as string) || "", record.styleId);
    if (real) return real;
  }
  // Placeholder used only when the renderer hasn't loaded yet — every
  // sync path that touches FancyText (insert, edit) awaits the renderer
  // before mounting, so this is rarely seen in practice.
  const ph = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  ph.setAttribute("viewBox", "0 0 100 30");
  return ph;
}

function remountImage(entry: SheetEntry, record: SheetImage): void {
  const images = entry.images as NonNullable<SheetEntry["images"]>;
  const old = images.get(record.id);
  if (!old) {
    mountImage(entry, record);
    return;
  }
  while (old.el.firstChild) old.el.removeChild(old.el.firstChild);
  old.el.appendChild(renderInner(record));
  const { x, y } = anchorToPixels(entry.state, record.anchor);
  old.el.style.left = x + "px";
  old.el.style.top = y + "px";
  old.el.style.width = record.w + "px";
  old.el.style.height = record.h + "px";
  if (entry.imagePopover && entry.imagePopover.target === old.el) addHandles(entry, old.el);
}

// ── Inserts ───────────────────────────────────────────────────────────

export async function insertClipart(entry: SheetEntry): Promise<void> {
  const { openClipartPicker } = await import("../../clipart.ts");
  const result = await openClipartPicker();
  if (!result) return;
  recordHistory(entry);
  const anchor: SheetAnchor = { col: entry.active.col, row: entry.active.row, dx: 4, dy: 4 };
  const record: SheetImage = {
    id: "img_" + (++nextId).toString(36),
    kind: "clipart",
    anchor,
    w: DEFAULT_IMAGE_W,
    h: DEFAULT_IMAGE_H,
    src: result.dataUrl,
    title: result.title,
    clipartId: result.id,
  };
  entry.state.images.push(record);
  const el = mountImage(entry, record);
  selectImage(entry, el);
  scheduleSave(entry);
}

export async function insertFancyText(entry: SheetEntry): Promise<void> {
  const mod = await ensureFancyTextRenderer();
  const result = await mod.openFancyTextPicker({ initialText: "", initialStyle: null });
  if (!result) return;
  recordHistory(entry);
  const anchor: SheetAnchor = { col: entry.active.col, row: entry.active.row, dx: 4, dy: 4 };
  const record: SheetImage = {
    id: "img_" + (++nextId).toString(36),
    kind: "fancytext",
    anchor,
    w: 240,
    h: 70,
    text: result.text,
    styleId: result.styleId,
  };
  entry.state.images.push(record);
  const el = mountImage(entry, record);
  selectImage(entry, el);
  scheduleSave(entry);
}

// ── Drag / resize / select ────────────────────────────────────────────

function onImagePointerDown(
  entry: SheetEntry,
  record: SheetImage,
  el: HTMLElement,
  e: PointerEvent,
): void {
  // Resize handle's own pointerdown beats us via stopPropagation; we
  // only handle body drag here. Click → select; drag → move.
  const target = e.target as HTMLElement | null;
  if (target?.classList.contains("sheet-handle")) return;
  e.preventDefault();
  selectImage(entry, el);
  const startX = e.clientX,
    startY = e.clientY;
  const startLeft = el.offsetLeft,
    startTop = el.offsetTop;
  let moved = false;
  let recorded = false;
  el.classList.add("dragging");

  const move = (mv: PointerEvent) => {
    const dx = mv.clientX - startX;
    const dy = mv.clientY - startY;
    if (!moved && Math.abs(dx) + Math.abs(dy) > 2) {
      moved = true;
      if (!recorded) {
        recordHistory(entry);
        recorded = true;
      }
    }
    el.style.left = startLeft + dx + "px";
    el.style.top = startTop + dy + "px";
    positionPopover(entry, el);
  };
  const up = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    el.classList.remove("dragging");
    if (!moved) return;
    record.anchor = pixelsToAnchor(entry.state, el.offsetLeft, el.offsetTop);
    // Snap visual position to the new anchor (rounding so the on-
    // screen left/top match the saved offsets exactly).
    const snapped = anchorToPixels(entry.state, record.anchor);
    el.style.left = snapped.x + "px";
    el.style.top = snapped.y + "px";
    positionPopover(entry, el);
    scheduleSave(entry);
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
}

function selectImage(entry: SheetEntry, el: HTMLElement): void {
  clearSelectedImage(entry);
  el.classList.add("selected");
  addHandles(entry, el);
  ensurePopover(entry, el);
  positionPopover(entry, el);
}

function clearSelectedImage(entry: SheetEntry): void {
  const overlay = entry.overlay as HTMLElement;
  for (const img of overlay.querySelectorAll(".sheet-image.selected")) {
    img.classList.remove("selected");
    for (const h of img.querySelectorAll(".sheet-handle")) h.remove();
  }
  if (entry.imagePopover) {
    entry.imagePopover.el.hidden = true;
    entry.imagePopover.target = null;
  }
}

function addHandles(entry: SheetEntry, el: HTMLElement): void {
  for (const h of el.querySelectorAll(".sheet-handle")) h.remove();
  for (const corner of ["nw", "ne", "sw", "se"]) {
    const h = document.createElement("div");
    h.className = "sheet-handle " + corner;
    h.dataset.corner = corner;
    h.addEventListener("pointerdown", (e) => onResizeHandlePointerDown(entry, el, corner, e));
    el.appendChild(h);
  }
}

function onResizeHandlePointerDown(
  entry: SheetEntry,
  el: HTMLElement,
  corner: string,
  e: PointerEvent,
): void {
  e.preventDefault();
  e.stopPropagation();
  const id = el.dataset.id;
  const record = entry.state.images.find((im) => im.id === id);
  if (!record) return;
  const startX = e.clientX,
    startY = e.clientY;
  const startW = el.offsetWidth,
    startH = el.offsetHeight;
  const startLeft = el.offsetLeft,
    startTop = el.offsetTop;
  const minW = 20,
    minH = 20;
  let recorded = false;

  const move = (mv: PointerEvent) => {
    if (!recorded) {
      recordHistory(entry);
      recorded = true;
    }
    const dx = mv.clientX - startX;
    const dy = mv.clientY - startY;
    let left = startLeft,
      top = startTop,
      w = startW,
      h = startH;
    if (corner.includes("e")) w = Math.max(minW, startW + dx);
    if (corner.includes("s")) h = Math.max(minH, startH + dy);
    if (corner.includes("w")) {
      const newW = Math.max(minW, startW - dx);
      left = startLeft + (startW - newW);
      w = newW;
    }
    if (corner.includes("n")) {
      const newH = Math.max(minH, startH - dy);
      top = startTop + (startH - newH);
      h = newH;
    }
    if (mv.shiftKey) {
      // Aspect-ratio lock keyed off the longer-edge change.
      const ratio = startW / startH;
      if (w / h > ratio) w = h * ratio;
      else h = w / ratio;
    }
    el.style.left = left + "px";
    el.style.top = top + "px";
    el.style.width = w + "px";
    el.style.height = h + "px";
    positionPopover(entry, el);
  };
  const up = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    record.w = el.offsetWidth;
    record.h = el.offsetHeight;
    record.anchor = pixelsToAnchor(entry.state, el.offsetLeft, el.offsetTop);
    const snapped = anchorToPixels(entry.state, record.anchor);
    el.style.left = snapped.x + "px";
    el.style.top = snapped.y + "px";
    positionPopover(entry, el);
    scheduleSave(entry);
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
}

// ── Popover ────────────────────────────────────────────────────────────

function ensurePopover(entry: SheetEntry, el: HTMLElement): void {
  const overlay = entry.overlay as HTMLElement;
  if (!entry.imagePopover) {
    const pop = document.createElement("div");
    pop.className = "sheet-image-popover";
    pop.hidden = true;
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "sheet-image-btn";
    editBtn.dataset.action = "edit";
    const editIcon = document.createElement("span");
    editIcon.className = "px-icon px-pencil";
    editBtn.appendChild(editIcon);
    tooltip(editBtn, "Edit FancyText");
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "sheet-image-btn";
    delBtn.dataset.action = "delete";
    const delIcon = document.createElement("span");
    delIcon.className = "px-icon px-trash";
    delBtn.appendChild(delIcon);
    tooltip(delBtn, "Delete (Backspace)");
    pop.append(editBtn, delBtn);
    overlay.appendChild(pop);
    entry.imagePopover = { el: pop, target: null };

    pop.addEventListener("pointerdown", (e) => {
      const evtTarget = e.target as HTMLElement;
      const btn = evtTarget.closest("button[data-action]") as HTMLElement | null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const action = btn.dataset.action;
      const popoverTarget = entry.imagePopover?.target;
      if (!popoverTarget) return;
      if (action === "delete") {
        deleteImage(entry, popoverTarget);
      } else if (action === "edit") {
        void editImage(entry, popoverTarget);
      }
    });
  }
  entry.imagePopover.el.hidden = false;
  entry.imagePopover.target = el;
  const rec = recordFor(entry, el);
  // Edit button only meaningful for FancyText for now.
  const editBtn = entry.imagePopover.el.querySelector('[data-action="edit"]') as HTMLElement | null;
  if (editBtn) editBtn.style.display = rec?.kind === "fancytext" ? "" : "none";
}

function positionPopover(entry: SheetEntry, el: HTMLElement): void {
  const pop = entry.imagePopover;
  if (!pop || pop.el.hidden) return;
  // Anchor above the image, falling below if there's no room.
  const w = pop.el.offsetWidth || 56;
  const h = pop.el.offsetHeight || 26;
  const left = el.offsetLeft + el.offsetWidth / 2 - w / 2;
  let top = el.offsetTop - h - 4;
  if (top < 0) top = el.offsetTop + el.offsetHeight + 4;
  pop.el.style.left = Math.max(0, left) + "px";
  pop.el.style.top = Math.max(0, top) + "px";
}

function recordFor(entry: SheetEntry, el: HTMLElement): SheetImage | undefined {
  return entry.state.images.find((im) => im.id === el.dataset.id);
}

// ── Edit / delete ─────────────────────────────────────────────────────

async function editImage(entry: SheetEntry, el: HTMLElement): Promise<void> {
  const rec = recordFor(entry, el);
  if (!rec || rec.kind !== "fancytext") return;
  const mod = await importFancyText();
  const result = await mod.openFancyTextPicker({
    initialText: (rec.text as string) || "",
    initialStyle: rec.styleId ?? null,
  });
  if (!result) return;
  recordHistory(entry);
  rec.text = result.text;
  rec.styleId = result.styleId;
  remountImage(entry, rec);
  scheduleSave(entry);
}

export function deleteImage(entry: SheetEntry, el: HTMLElement): void {
  recordHistory(entry);
  const id = el.dataset.id;
  entry.state.images = entry.state.images.filter((im) => im.id !== id);
  (entry.images as NonNullable<SheetEntry["images"]>).delete(id as string);
  el.remove();
  if (entry.imagePopover) {
    entry.imagePopover.el.hidden = true;
    entry.imagePopover.target = null;
  }
  scheduleSave(entry);
}

// Public hook: called by the grid keydown handler when Backspace fires
// and an image is selected.
export function deleteSelectedImage(entry: SheetEntry): void {
  const overlay = entry.overlay as HTMLElement;
  const sel = overlay.querySelector(".sheet-image.selected") as HTMLElement | null;
  if (sel) deleteImage(entry, sel);
}

export function hasSelectedImage(entry: SheetEntry): boolean {
  const overlay = entry.overlay as HTMLElement;
  return !!overlay.querySelector(".sheet-image.selected");
}

// Public hook: clears selection when user clicks outside the overlay.
export function clearOverlaySelection(entry: SheetEntry): void {
  clearSelectedImage(entry);
}
