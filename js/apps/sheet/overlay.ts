// Sheet image overlay — clipart + FancyText shapes that float above
// the cell grid. Each image is anchored to a (col, row) cell with a
// pixel offset (dx, dy), so resizing a column shifts every image to
// the right of it. Width/height are stored in pixels.
//
// Per-window state lives on the Sheet's `entry` object as
//   entry.overlay  — the .sheet-overlay container (a platform `HTMLElement`)
//   entry.images   — Map<imageId, { record, el }>
//   entry.imagePopover — { el, target }
//
// One popover per Sheet window, lazy-created on first selection.
//
// DOM-FREE (#627 Phase 5 stage 4): every node is a platform `HTMLElement`, every
// gesture a `PointerSample` (`onElementPointerStream` for the press,
// `onGlobalPointerStream` for the drag), and FancyText crosses as MARKUP
// (`renderFancyTextMarkup`, the narrow door on js/fancytext.ts) rather than
// as a live `SVGElement` — the design doc's "embeds cross as markup, not
// nodes" rule, which is also what keeps this file off the drivers unit.

import {
  onGlobalPointerStream,
  type Dispose,
  type PointerSample,
  onElementPointerStream,
  onElementDelegated,
} from "../../../sdk/platform/dom.ts";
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
// sheet-window.ts driver (this module no longer imports index.ts).
const scheduleSave = (entry: SheetEntry) => entry.scheduleSave();
const recordHistory = (entry: SheetEntry) => entry.recordHistory();

const HEADER_COL_WIDTH = 36;
const HEADER_ROW_HEIGHT = 22; // matches DEFAULT_ROW_HEIGHT for the header
const DEFAULT_IMAGE_W = 120;
const DEFAULT_IMAGE_H = 90;

let nextId = Math.floor(Math.random() * 1e6);

type ImageMap = NonNullable<SheetEntry["images"]>;

function overlayEl(entry: SheetEntry): HTMLElement {
  return entry.overlay as HTMLElement;
}
function imageMap(entry: SheetEntry): ImageMap {
  return entry.images as ImageMap;
}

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
  overlayEl(entry).replaceChildren();
  entry.images = new Map();
  for (const rec of entry.state.images) mountImage(entry, rec);
}

function repositionAll(entry: SheetEntry): void {
  for (const { record, el } of imageMap(entry).values()) {
    const { x, y } = anchorToPixels(entry.state, record.anchor);
    el.style.setProperty("left", x + "px");
    el.style.setProperty("top", y + "px");
  }
}

function mountImage(entry: SheetEntry, record: SheetImage): HTMLElement {
  const el = document.createElement("div");
  el.classList.add("sheet-image");
  el.dataset["id"] = record.id;
  const { x, y } = anchorToPixels(entry.state, record.anchor);
  el.style.setProperty("left", x + "px");
  el.style.setProperty("top", y + "px");
  el.style.setProperty("width", record.w + "px");
  el.style.setProperty("height", record.h + "px");
  fillInner(el, record);
  onElementPointerStream(el, {
    onDown: (p) => onImagePointerDown(entry, record, el, p),
  });
  onElementDelegated(el, "dblclick", (_target, e) => {
    if (record.kind !== "fancytext") return;
    e.preventDefault();
    void editImage(entry, el);
  });
  overlayEl(entry).append(el);
  imageMap(entry).set(record.id, { record, el });
  return el;
}

// Fill an image container with its content, replacing whatever was there.
function fillInner(container: HTMLElement, record: SheetImage): void {
  container.replaceChildren();
  if (record.kind === "clipart") {
    const img = document.createElement("img");
    img.setAttribute("src", record.src as string);
    img.setAttribute("alt", (record.title as string) || "Clipart");
    img.setAttribute("draggable", "false");
    container.append(img);
    return;
  }
  if (record.kind === "fancytext") {
    fillFancyText(container, record);
    return;
  }
  const fallback = document.createElement("span");
  fallback.textContent = "[?]";
  container.append(fallback);
}

// fancytext.ts's exported picker/markup shape, typed by hand: its own
// JS-inferred signature over-narrows `initialStyle`/`styleId` to the
// literal `null` default (no JSDoc to widen it), which rejects the
// `unknown` values SheetImage.styleId actually carries. A small structural
// interface at the import site — per the untyped-seam rule — is more
// accurate than trusting that inference. `renderFancyTextMarkup` (not the
// live-node `renderFancyText`) is the door a DOM-free caller uses.
interface FancyTextPickerResult {
  text: string;
  styleId: number;
}
interface FancyTextModule {
  renderFancyTextMarkup(text: string, styleId: unknown): string | null;
  openFancyTextPicker(opts?: {
    initialText?: string;
    initialStyle?: unknown;
  }): Promise<FancyTextPickerResult | null>;
}

async function importFancyText(): Promise<FancyTextModule> {
  return (await import("../../fancytext.ts")) as unknown as FancyTextModule;
}

// Lazy-loaded FancyText renderer — kept as a module-level cache so we
// only import the module once. Callers that need it before a render
// (insertFancyText, mountOverlay with existing fancytext) await
// ensureFancyTextRenderer.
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

function fillFancyText(container: HTMLElement, record: SheetImage): void {
  if (fancyTextMod) {
    const markup = fancyTextMod.renderFancyTextMarkup(
      (record.text as string) || "",
      record.styleId,
    );
    if (markup) {
      container.innerHTML = markup;
      return;
    }
  }
  // Placeholder used only when the renderer hasn't loaded yet — every
  // sync path that touches FancyText (insert, edit) awaits the renderer
  // before mounting, so this is rarely seen in practice.
  container.innerHTML = '<svg viewBox="0 0 100 30"></svg>';
}

function remountImage(entry: SheetEntry, record: SheetImage): void {
  const images = imageMap(entry);
  const old = images.get(record.id);
  if (!old) {
    mountImage(entry, record);
    return;
  }
  fillInner(old.el, record);
  const { x, y } = anchorToPixels(entry.state, record.anchor);
  old.el.style.setProperty("left", x + "px");
  old.el.style.setProperty("top", y + "px");
  old.el.style.setProperty("width", record.w + "px");
  old.el.style.setProperty("height", record.h + "px");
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
  e: PointerSample,
): void {
  // Resize handle's own stream consumes its pointerdown before us; we
  // only handle body drag here. Click → select; drag → move.
  if (e.hits(".sheet-handle")) return;
  e.preventDefault();
  selectImage(entry, el);
  const startX = e.clientX,
    startY = e.clientY;
  const startLeft = el.offsetLeft,
    startTop = el.offsetTop;
  let moved = false;
  let recorded = false;
  el.classList.add("dragging");

  let stop: Dispose = () => {};
  stop = onGlobalPointerStream({
    onMove: (mv: PointerSample) => {
      const dx = mv.clientX - startX;
      const dy = mv.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 2) {
        moved = true;
        if (!recorded) {
          recordHistory(entry);
          recorded = true;
        }
      }
      el.style.setProperty("left", startLeft + dx + "px");
      el.style.setProperty("top", startTop + dy + "px");
      positionPopover(entry, el);
    },
    onUp: () => {
      stop();
      el.classList.remove("dragging");
      if (!moved) return;
      record.anchor = pixelsToAnchor(entry.state, el.offsetLeft, el.offsetTop);
      // Snap visual position to the new anchor (rounding so the on-
      // screen left/top match the saved offsets exactly).
      const snapped = anchorToPixels(entry.state, record.anchor);
      el.style.setProperty("left", snapped.x + "px");
      el.style.setProperty("top", snapped.y + "px");
      positionPopover(entry, el);
      scheduleSave(entry);
    },
  });
}

function selectImage(entry: SheetEntry, el: HTMLElement): void {
  clearSelectedImage(entry);
  el.classList.add("selected");
  addHandles(entry, el);
  ensurePopover(entry, el);
  positionPopover(entry, el);
}

function clearSelectedImage(entry: SheetEntry): void {
  for (const img of overlayEl(entry).querySelectorAll(".sheet-image.selected")) {
    img.classList.remove("selected");
    for (const h of Array.from(img.querySelectorAll(".sheet-handle"))) h.remove();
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
    h.classList.add("sheet-handle");
    h.classList.add(corner);
    h.dataset["corner"] = corner;
    onElementPointerStream(h, {
      onDown: (e) => onResizeHandlePointerDown(entry, el, corner, e),
    });
    el.append(h);
  }
}

function onResizeHandlePointerDown(
  entry: SheetEntry,
  el: HTMLElement,
  corner: string,
  e: PointerSample,
): void {
  // preventDefault + stopPropagation, so the image's own body-drag stream
  // (registered on the parent) never sees this press.
  e.consume();
  const id = el.dataset["id"];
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

  let stop: Dispose = () => {};
  stop = onGlobalPointerStream({
    onMove: (mv: PointerSample) => {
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
      if (mv.shift) {
        // Aspect-ratio lock keyed off the longer-edge change.
        const ratio = startW / startH;
        if (w / h > ratio) w = h * ratio;
        else h = w / ratio;
      }
      el.style.setProperty("left", left + "px");
      el.style.setProperty("top", top + "px");
      el.style.setProperty("width", w + "px");
      el.style.setProperty("height", h + "px");
      positionPopover(entry, el);
    },
    onUp: () => {
      stop();
      record.w = el.offsetWidth;
      record.h = el.offsetHeight;
      record.anchor = pixelsToAnchor(entry.state, el.offsetLeft, el.offsetTop);
      const snapped = anchorToPixels(entry.state, record.anchor);
      el.style.setProperty("left", snapped.x + "px");
      el.style.setProperty("top", snapped.y + "px");
      positionPopover(entry, el);
      scheduleSave(entry);
    },
  });
}

// ── Popover ────────────────────────────────────────────────────────────

function ensurePopover(entry: SheetEntry, el: HTMLElement): void {
  if (!entry.imagePopover) {
    const pop = document.createElement("div");
    pop.classList.add("sheet-image-popover");
    pop.hidden = true;
    const editBtn = document.createElement("button");
    editBtn.setAttribute("type", "button");
    editBtn.classList.add("sheet-image-btn");
    editBtn.dataset["action"] = "edit";
    const editIcon = document.createElement("span");
    editIcon.classList.add("px-icon");
    editIcon.classList.add("px-pencil");
    editBtn.append(editIcon);
    tooltip(editBtn, "Edit FancyText");
    const delBtn = document.createElement("button");
    delBtn.setAttribute("type", "button");
    delBtn.classList.add("sheet-image-btn");
    delBtn.dataset["action"] = "delete";
    const delIcon = document.createElement("span");
    delIcon.classList.add("px-icon");
    delIcon.classList.add("px-trash");
    delBtn.append(delIcon);
    tooltip(delBtn, "Delete (Backspace)");
    pop.append(editBtn);
    pop.append(delBtn);
    overlayEl(entry).append(pop);
    entry.imagePopover = { el: pop, target: null };

    onElementDelegated(pop, "pointerdown", (target, e) => {
      const action = target.dataOf("button[data-action]", "action");
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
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
  const editBtn = entry.imagePopover.el.querySelector<HTMLElement>('[data-action="edit"]');
  if (editBtn) editBtn.style.setProperty("display", rec?.kind === "fancytext" ? "" : "none");
}

function positionPopover(entry: SheetEntry, el: HTMLElement): void {
  const pop = entry.imagePopover;
  if (!pop || !!pop.el.hidden) return;
  // Anchor above the image, falling below if there's no room.
  const w = pop.el.offsetWidth || 56;
  const h = pop.el.offsetHeight || 26;
  const left = el.offsetLeft + el.offsetWidth / 2 - w / 2;
  let top = el.offsetTop - h - 4;
  if (top < 0) top = el.offsetTop + el.offsetHeight + 4;
  pop.el.style.setProperty("left", Math.max(0, left) + "px");
  pop.el.style.setProperty("top", Math.max(0, top) + "px");
}

function recordFor(entry: SheetEntry, el: HTMLElement): SheetImage | undefined {
  const id = el.dataset["id"];
  return entry.state.images.find((im) => im.id === id);
}

// ── Edit / delete ─────────────────────────────────────────────────────

async function editImage(entry: SheetEntry, el: HTMLElement): Promise<void> {
  const rec = recordFor(entry, el);
  if (!rec || rec.kind !== "fancytext") return;
  const mod = await ensureFancyTextRenderer();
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
  const id = el.dataset["id"];
  entry.state.images = entry.state.images.filter((im) => im.id !== id);
  imageMap(entry).delete(id as string);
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
  const sel = overlayEl(entry).querySelector<HTMLElement>(".sheet-image.selected");
  if (sel) deleteImage(entry, sel);
}

export function hasSelectedImage(entry: SheetEntry): boolean {
  return !!overlayEl(entry).querySelector(".sheet-image.selected");
}

// Public hook: clears selection when user clicks outside the overlay.
export function clearOverlaySelection(entry: SheetEntry): void {
  clearSelectedImage(entry);
}
