// slide-window.ts — Slide's DOM driver. The view (view.ts) builds the toolbar,
// paint sub-toolbar, play bar, and statusbar as toolkit widgets and hands out
// ONE empty host box (the stage) via `.hostEl()`; this file owns that element
// and everything genuinely DOM about a stack window: the card stage/frame, card
// rendering, the author controller (tool select, drag-to-place, move/resize,
// inline rich-text editing + format bar, button/shape dialogs, delete), the
// paint sub-tool controller (draw onto the current layer's canvas + commit), the
// undo history, file load/save, windowed Play, and the card-content CSS adopted
// into the window's shadow root. DOM-typed driver: checked with the real `dom`
// lib by tsconfig.drivers.json (whose `files` list also exempts it from the
// no-DOM gate), zero `any` — `.hostEl()` elements are cast once at entry.
// Pure data lives in model.js; pure helpers in slide-model.ts;
// index.ts drives the lifecycle over this driver + the shared mutable `entry`
// (which share.js reads: entry.stack/applyCollab/win). Rendering (render.js),
// links (link.js), transitions (transition.js), scripting (script.js), the
// fullscreen present overlay (present.js), and collab (share.js) stay .js.

import { renderCard } from "./render.ts";
import {
  parseStack,
  serializeStack,
  newObject,
  bgForCard,
  addCardAfter,
  addBackgroundAfter,
  deleteCard as modelDeleteCard,
  duplicateCard as modelDuplicateCard,
  assignBg,
  TRANSITIONS,
} from "./model.ts";
import { stampLine, strokeRect, strokeEllipse, floodFill } from "../../pixel-draw.ts";
import { createHistory, historyKeydown } from "../../undo-history.ts";
import { markDocumentEdited, DocWin } from "../../document-window.ts";
import { readById, writeById, isWritablePath } from "../../vfs/index.ts";
import { savedRangeWithin, restoreRange } from "../../shadow-selection.ts";
import { tooltip } from "../../tooltip.ts";
import type { SlideViewHandle } from "./view.ts";
import { SAVE_DEBOUNCE_MS, UNDO_MAX, stripSlideNav, truncate } from "./slide-model.ts";
import { createSelect } from "../../components/yore-select.ts";
import { Box, FieldLabel, Input, TextArea, Button } from "../../../sdk/gui/toolkit.ts";
import { wrapEl } from "../../../sdk/platform/dom.ts";

const ERASER = "#ffffff";

// Flush pending debounced saves when the page unloads (reload/tab close). The
// one genuine `window` global Slide needs, parked here behind a callback (same
// as text-window.ts / paint-window.ts) so index.ts stays free of it.
export function bindPageHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}

// The yore-window handle as Slide uses it (setTitle/_history/_revert are stamped
// by app-mount / index.ts; shared optional declarations in js/types/globals.d.ts).
export interface SlideWin extends HTMLElement {
  setTitle(label: string): void;
  // Declared explicitly (not just inherited) so the DOM-free index.ts — which
  // the no-DOM gate compiles WITHOUT the dom lib, where the HTMLElement base
  // fails to resolve — still sees the members it drives on the opaque handle.
  dataset: Record<string, string | undefined>;
  classList: DOMTokenList;
  getAttribute(name: string): string | null;
  // The app's own per-window record, stashed on the yore-window element so it
  // survives window-cache hits (matches globals.d.ts's global HTMLElement
  // `_instance?: unknown` — narrowed to Slide's concrete shape here, same
  // posture as `_history`/`_revert` below).
  _instance?: SlideEntry;
  _history?: DocWin["_history"];
  _revert?: DocWin["_revert"];
}

// ── structural slices of model.js's stack shapes (checkJs:false) ──
export type SlideLink =
  | { kind: "rel"; dir: string }
  | { kind: "card"; index: number }
  | { kind: "url"; url: string }
  | { kind: "file"; path: string }
  | { kind: "script"; src: string };
export interface SlideObj {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  content?: string;
  rich?: unknown;
  label?: string;
  src?: string;
  link?: SlideLink | null;
  shape?: string;
  stroke?: string;
  strokeWidth?: number;
  fill?: string;
}
export interface SlideCard {
  id?: string;
  objects: SlideObj[];
  bgId?: string;
  paint?: string;
  transition?: string;
}
export interface SlideBackground {
  id: string;
  objects: SlideObj[];
  paint?: string;
}
export interface SlideStack {
  version?: number;
  cards: SlideCard[];
  backgrounds: SlideBackground[];
  current: number;
  width: number;
  height: number;
}

// Structural slices of the .js seams (share.js / share-dialogs.js).
export interface SlideShareModule {
  isSharing(entry: SlideEntry): boolean;
  pushLocal(entry: SlideEntry): void;
  stopSharing(entry: SlideEntry): unknown;
}
export interface SlideShareInfo {
  open(): void;
  toggle(): void;
  update(s: unknown): void;
  close(): void;
}

// The shared mutable per-window record. share.js reads
// .stack/.applyCollab/.win; play/present/link read .stack/.goto/.win/.root.
export interface SlideEntry {
  win: SlideWin;
  view: SlideViewHandle;
  driver: SlideDriver | null;
  id: string | null;
  path: string | null;
  stack: SlideStack | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  editLayer: "card" | "bg";
  isPeer: boolean;
  history: ReturnType<typeof createHistory> | null;
  shareMod: SlideShareModule | null;
  shareInfo: SlideShareInfo | null;
  unfollow: (() => void) | null;
  root: (Node & { host?: Element | null; activeElement?: Element | null }) | null;
  goto: (i: number) => void;
  applyCollab?: () => Promise<void>;
  updateStatusLabel?: () => void;
  playState: { stop: () => void } | null;
  ready?: Promise<void>;
}

export interface SlideDriver {
  ready: Promise<void>;
  gotoCard(index: number): void;
  updateStatusLabel(): void;
  scheduleSave(): void;
  flushSave(): void;
  newCard(): void;
  newBackground(): void;
  duplicateCard(): void;
  deleteCard(): void;
  prev(): void;
  next(): void;
  setTool(tool: string): void;
  toggleLayer(): void;
  insertClipart(): void;
  setPaintTool(tool: string): void;
  setPaintColor(hex: string): void;
  setPaintSize(size: number): void;
  openJumpMenu(bounds: { left: number; bottom: number }): void;
  startPlay(): void;
  startPresentation(): void;
  exportPdf(): Promise<unknown>;
  applyCollab(): Promise<void>;
}

// Card-content CSS adopted into the window's shadow root (once). Styles the
// driver's raw stage/card DOM — the exact rules the classic style.css carried
// for card content, minus the toolbar/statusbar chrome (now toolkit widgets).
// The classic `:host(...)` state toggles (edit-bg / paint-active / play-active)
// are rewritten as classes on the stage container the driver owns.
const CARD_CSS = `
.slide-stage {
  flex: 1; overflow: auto; display: flex; align-items: center; justify-content: center;
  background: rgb(var(--c-fg) / 0.06); padding: 20px;
}
.slide-card-frame {
  position: relative; background: var(--bg-input);
  border: 1px solid rgb(var(--c-fg) / 0.3); box-shadow: 0 4px 12px rgb(0 0 0 / 0.2);
}
.slide-text-format {
  position: absolute; display: none; z-index: 20; gap: 2px; padding: 2px;
  background: var(--bg-window); border: 1px solid rgb(var(--c-fg) / 0.4);
  border-radius: 4px; box-shadow: 0 2px 6px rgb(0 0 0 / 0.25);
}
.slide-text-format button {
  width: 26px; height: 22px; display: flex; align-items: center; justify-content: center; padding: 0;
}
.slide-card { position: relative; overflow: hidden; }
.slide-obj.is-selected { outline: 1px dashed rgb(var(--c-accent)); outline-offset: 2px; }
.slide-obj-text[contenteditable="true"] {
  background: var(--bg-input); box-shadow: 0 0 0 1px rgb(var(--c-accent)); outline: none;
}
.slide-obj .slide-resize {
  position: absolute; right: -4px; bottom: -4px; width: 8px; height: 8px;
  background: rgb(var(--c-accent)); cursor: var(--cursor-nwse-resize); display: none;
}
.slide-obj.is-selected .slide-resize { display: block; }
.slide-edit-bg .slide-card .slide-obj[data-layer="card"],
.slide-edit-bg .slide-card canvas.slide-paint[data-layer="card"] { opacity: 0.35; }
.slide-card .slide-obj[data-layer="card"],
.slide-card canvas.slide-paint[data-layer="card"] { opacity: 1; }
.slide-card .slide-obj[data-layer="bg"],
.slide-card canvas.slide-paint[data-layer="bg"] { opacity: 0.55; }
.slide-edit-bg .slide-card .slide-obj[data-layer="bg"],
.slide-edit-bg .slide-card canvas.slide-paint[data-layer="bg"] { opacity: 1; }
.slide-card[data-tool="text"], .slide-card[data-tool="button"],
.slide-card[data-tool="image"], .slide-card[data-tool="shape"] { cursor: var(--cursor-crosshair); }
.slide-paint-active .slide-obj { pointer-events: none; }
.slide-paint-active .slide-card { cursor: var(--cursor-crosshair); }
.slide-stage.slide-play-active { padding: 0; background: #000; }
.slide-stage.slide-play-active .slide-card-frame { border: 0; box-shadow: none; }
.slide-card canvas.slide-paint { position: absolute; inset: 0; image-rendering: pixelated; }
.slide-obj { position: absolute; box-sizing: border-box; }
.slide-obj-text { padding: 4px 6px; font: 14px/1.3 'VT323', monospace; color: rgb(var(--c-fg)); overflow: hidden; }
.slide-obj-button {
  display: flex; align-items: center; justify-content: center; background: var(--bg-button);
  border: 1px solid rgb(var(--c-fg) / 0.4); border-radius: 4px; font: 14px/1 'VT323', monospace;
  color: rgb(var(--c-fg)); user-select: none;
}
.slide-obj-shape > svg { display: block; width: 100%; height: 100%; overflow: visible; }
`;

const adoptedRoots = new WeakSet<Node>();
function adoptCardSheet(rootNode: ShadowRoot | Document): void {
  if (adoptedRoots.has(rootNode)) return;
  adoptedRoots.add(rootNode);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CARD_CSS);
  rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];
}

export function createSlideDriver(host: unknown, entry: SlideEntry): SlideDriver {
  const stage = host as HTMLElement;
  const view = entry.view;

  // Build the stage → frame → card DOM inside the view's host box.
  stage.className = "slide-stage";
  const frame = document.createElement("div");
  frame.className = "slide-card-frame";
  const cardEl = document.createElement("div");
  cardEl.className = "slide-card";
  cardEl.dataset.role = "card";
  cardEl.setAttribute("tabindex", "0"); // hold keyboard focus after a pointer drag
  frame.appendChild(cardEl);
  stage.append(frame);

  const rootNode = stage.getRootNode() as ShadowRoot;
  entry.root = rootNode;
  adoptCardSheet(rootNode);

  // Driver-owned paint color input (a known toolkit gap). Lives in the view's
  // paint color slot; drives the paint tool's stroke color.
  let paintColor = "#000000";
  view.withPaintColorHost((el) => {
    const input = document.createElement("input");
    input.type = "color";
    input.value = paintColor;
    input.style.cssText = "width:28px;height:22px;padding:1px;";
    input.addEventListener("input", () => (paintColor = input.value));
    (el as HTMLElement).appendChild(input);
  });

  // ── author + paint tool state ────────────────────────────────────────────
  let tool = "pointer";
  let selectedId: string | null = null;
  // paint sub-tool state
  let ptool = "pencil";
  let psize = 1;
  let pactive = false;
  let pctx: CanvasRenderingContext2D | null = null;
  let pdrawing = false;
  let plastX = 0;
  let plastY = 0;
  let pstartX = 0;
  let pstartY = 0;
  let psnapshot: ImageData | null = null;
  let editingEl: HTMLElement | null = null;
  let formatBar: HTMLElement | null = null;

  function currentCard(): SlideCard {
    return entry.stack!.cards[entry.stack!.current];
  }
  // The container whose `.objects` array author edits mutate — driven by
  // editLayer on the entry.
  function currentLayer(): SlideCard | SlideBackground {
    if (entry.editLayer === "bg") return bgForCard(entry.stack!, currentCard()) as SlideBackground;
    return currentCard();
  }
  function findObj(id: string | null): SlideObj | undefined {
    if (!id) return undefined;
    return currentLayer().objects.find((o) => o.id === id);
  }

  function renderCurrent(mode: "author" | "present"): void {
    const stack = entry.stack!;
    const card = currentCard();
    renderCard(cardEl, card, bgForCard(stack, card), {
      mode,
      width: stack.width,
      height: stack.height,
    });
  }

  function rerender(): void {
    renderCurrent("author");
    if (selectedId) select(selectedId);
  }

  function select(id: string | null): void {
    selectedId = id;
    const activeLayer = entry.editLayer;
    cardEl.querySelectorAll<HTMLElement>(".slide-obj").forEach((el) => {
      el.classList.toggle("is-selected", el.dataset.id === id && el.dataset.layer === activeLayer);
    });
  }

  // ── tool selection ────────────────────────────────────────────────────────
  function setTool(name: string): void {
    const prev = tool;
    tool = name;
    cardEl.dataset.tool = name;
    view.setActiveTool(name);
    if (name !== "pointer") select(null);
    if (name === "paint") activatePaint();
    else if (prev === "paint") {
      deactivatePaint();
      rerender();
    }
  }

  function toggleLayer(): void {
    if (entry.playState) return;
    // Order matters with paint active: deactivate FIRST (commits the OLD
    // layer's canvas), THEN flip, THEN reactivate against the NEW layer.
    if (tool === "paint") deactivatePaint();
    entry.editLayer = entry.editLayer === "bg" ? "card" : "bg";
    syncLayerUI();
    select(null);
    if (tool === "paint") activatePaint();
    updateStatusLabel();
  }

  function syncLayerUI(): void {
    const bg = entry.editLayer === "bg";
    stage.classList.toggle("slide-edit-bg", bg);
    view.setBgActive(bg);
  }

  async function insertClipart(): Promise<void> {
    if (entry.playState) return;
    setTool("pointer");
    const { openClipartPicker } = await import("../../clipart.ts");
    const result = await openClipartPicker();
    if (!result) return;
    const stack = entry.stack!;
    const dim = await imgDimensions(result.dataUrl);
    const w = Math.min(dim.w, stack.width);
    const h = Math.min(dim.h, stack.height);
    const x = Math.max(0, Math.round((stack.width - w) / 2));
    const y = Math.max(0, Math.round((stack.height - h) / 2));
    const obj = newObject("image", { x, y, w, h, src: result.dataUrl }) as SlideObj;
    currentLayer().objects.push(obj);
    rerender();
    select(obj.id);
    scheduleSave();
  }

  // ── author pointer: place / select / move / resize ────────────────────────
  cardEl.addEventListener("pointerdown", (e: PointerEvent) => {
    if (entry.playState) return;
    if (tool === "paint") {
      paintPointerDown(e);
      return;
    }
    const target = e.target as HTMLElement;
    // Let the browser handle caret placement inside an editing text field.
    if (target.closest?.('[contenteditable="true"]')) return;
    cardEl.focus();
    const activeLayer = entry.editLayer;
    const objEl = target.closest<HTMLElement>(".slide-obj");
    const handle = target.closest<HTMLElement>(".slide-resize");
    if (objEl && objEl.dataset.layer !== activeLayer) {
      select(null);
      return;
    }

    if (tool === "pointer") {
      if (handle && objEl) beginResize(objEl, e);
      else if (objEl) {
        select(objEl.dataset.id!);
        beginMove(objEl, e);
      } else select(null);
      return;
    }

    if (tool === "image") {
      e.preventDefault();
      placeImage(e);
      return;
    }

    const r = cardEl.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left);
    const y = Math.round(e.clientY - r.top);
    const obj = newObject(tool, { x, y, w: 1, h: 1 }) as SlideObj;
    currentLayer().objects.push(obj);
    rerender();
    select(obj.id);
    const newEl = cardEl.querySelector<HTMLElement>(`.slide-obj[data-id="${obj.id}"]`)!;
    beginResize(newEl, e, true);
  });

  async function placeImage(e: PointerEvent): Promise<void> {
    const { pickPath } = await import("../../file-picker.ts");
    const path = await pickPath({ mode: "open", accept: ["image"] });
    if (!path) {
      setTool("pointer");
      return;
    }
    const { readBlob } = await import("../../vfs/index.ts");
    const blob = await readBlob(path);
    const src = await blobToDataURL(blob);
    const dim = await imgDimensions(src);
    const stack = entry.stack!;
    const r = cardEl.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left);
    const y = Math.round(e.clientY - r.top);
    const w = Math.min(dim.w, stack.width - x);
    const h = Math.min(dim.h, stack.height - y);
    const obj = newObject("image", { x, y, w, h, src }) as SlideObj;
    currentLayer().objects.push(obj);
    rerender();
    select(obj.id);
    setTool("pointer");
    scheduleSave();
  }

  function beginMove(objEl: HTMLElement, downEv: PointerEvent): void {
    const obj = findObj(objEl.dataset.id!)!;
    const startX = downEv.clientX;
    const startY = downEv.clientY;
    const ox = obj.x;
    const oy = obj.y;
    const stack = entry.stack!;
    const move = (ev: PointerEvent) => {
      obj.x = clamp(ox + ev.clientX - startX, 0, stack.width - obj.w);
      obj.y = clamp(oy + ev.clientY - startY, 0, stack.height - obj.h);
      objEl.style.left = obj.x + "px";
      objEl.style.top = obj.y + "px";
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      scheduleSave();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function beginResize(objEl: HTMLElement, downEv: PointerEvent, fromZero = false): void {
    const obj = findObj(objEl.dataset.id!)!;
    const r = cardEl.getBoundingClientRect();
    const ow = obj.w;
    const oh = obj.h;
    const startX = downEv.clientX;
    const startY = downEv.clientY;
    const move = (ev: PointerEvent) => {
      if (fromZero) {
        obj.w = Math.max(10, Math.round(ev.clientX - r.left - obj.x));
        obj.h = Math.max(10, Math.round(ev.clientY - r.top - obj.y));
      } else {
        obj.w = Math.max(10, ow + ev.clientX - startX);
        obj.h = Math.max(10, oh + ev.clientY - startY);
      }
      objEl.style.width = obj.w + "px";
      objEl.style.height = obj.h + "px";
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (fromZero && tool !== "pointer") setTool("pointer");
      rerender();
      scheduleSave();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  // ── inline rich-text editing + format bar ────────────────────────────────
  cardEl.addEventListener("dblclick", (e: MouseEvent) => {
    if (entry.playState) return;
    const objEl = (e.target as HTMLElement).closest<HTMLElement>(".slide-obj-text");
    if (!objEl) return;
    const obj = findObj(objEl.dataset.id!);
    if (!obj) return;
    objEl.setAttribute("contenteditable", "true");
    objEl.focus();
    editingEl = objEl;
    showFormatBar(obj);
    const endEdit = async () => {
      objEl.removeEventListener("blur", endEdit);
      objEl.removeAttribute("contenteditable");
      if (editingEl === objEl) editingEl = null;
      hideFormatBar();
      const { serializeRich, hasFormatting, richToPlain } = await import("./rich.ts");
      const rich = serializeRich(objEl);
      obj.content = richToPlain(rich) || objEl.textContent || "";
      if (hasFormatting(rich)) obj.rich = rich;
      else delete obj.rich;
      rerender();
      select(obj.id);
      scheduleSave();
    };
    objEl.addEventListener("blur", endEdit);
  });

  function ensureFormatBar(): HTMLElement {
    if (formatBar) return formatBar;
    const bar = document.createElement("div");
    bar.className = "slide-text-format";
    const mkBtn = (cmd: string, icon: string, tip: string) => {
      const b = document.createElement("button");
      b.type = "button";
      const ic = document.createElement("span");
      ic.className = "px-icon " + icon;
      b.appendChild(ic);
      tooltip(b, tip);
      b.addEventListener("mousedown", (ev: MouseEvent) => {
        ev.preventDefault();
        if (editingEl) {
          const range = savedRangeWithin(rootNode, editingEl);
          editingEl.focus();
          restoreRange(rootNode, range);
        }
        document.execCommand(cmd);
      });
      return b;
    };
    bar.append(
      mkBtn("bold", "px-bold-solid", "Bold"),
      mkBtn("italic", "px-italics-solid", "Italic"),
      mkBtn("underline", "px-underline-solid", "Underline"),
    );
    frame.appendChild(bar);
    formatBar = bar;
    return bar;
  }
  function showFormatBar(obj: SlideObj): void {
    const bar = ensureFormatBar();
    bar.style.left = obj.x + "px";
    bar.style.top = (obj.y >= 28 ? obj.y - 28 : obj.y + obj.h + 4) + "px";
    bar.style.display = "flex";
  }
  function hideFormatBar(): void {
    if (formatBar) formatBar.style.display = "none";
  }

  // ── dblclick a button / shape → properties dialog ─────────────────────────
  cardEl.addEventListener("dblclick", async (e: MouseEvent) => {
    if (entry.playState) return;
    const target = e.target as HTMLElement;
    const btnEl = target.closest<HTMLElement>(".slide-obj-button");
    if (btnEl) {
      const obj = findObj(btnEl.dataset.id!);
      if (obj) {
        e.stopPropagation();
        await openButtonDialog(obj);
      }
      return;
    }
    const shapeEl = target.closest<HTMLElement>(".slide-obj-shape");
    if (shapeEl) {
      const obj = findObj(shapeEl.dataset.id!);
      if (obj) {
        e.stopPropagation();
        await openShapeDialog(obj);
      }
    }
  });

  async function openShapeDialog(obj: SlideObj): Promise<void> {
    const { customDialog } = await import("../../dialog.ts");
    // Toolkit widgets for the row structure; the color/range inputs stay
    // native (CLAUDE.md's documented "known gaps" — no custom helper yet)
    // and `createSelect` stays the classic yore-select (an accepted helper, not
    // a toolkit widget, since most of its construction sites are classic
    // — non-toolkit — call sites; see CLAUDE.md's UI-primitives notes).
    const wrap = new Box();

    const typeRow = new Box().mB(8);
    typeRow.child(new FieldLabel("Shape").flexCol().mB(2));
    const typeSel = createSelect({
      options: [
        { value: "rect", label: "Rectangle" },
        { value: "ellipse", label: "Ellipse" },
        { value: "line", label: "Line" },
      ],
      value: obj.shape || "rect",
    });
    typeSel.style.width = "100%";
    typeRow.el.appendChild(typeSel);
    wrap.child(typeRow);

    const strokeRow = new Box().mB(8);
    strokeRow.child(new FieldLabel("Stroke").flexCol().mB(2));
    const strokeColor = document.createElement("input");
    strokeColor.type = "color";
    strokeColor.value = obj.stroke || "#000000";
    const strokeWidth = document.createElement("input");
    strokeWidth.type = "range";
    strokeWidth.min = "1";
    strokeWidth.max = "20";
    strokeWidth.value = String(obj.strokeWidth ?? 2);
    strokeWidth.style.marginLeft = "8px";
    strokeWidth.style.verticalAlign = "middle";
    strokeRow.el.append(strokeColor, strokeWidth);
    wrap.child(strokeRow);

    const fillRow = new Box().mB(8);
    fillRow.child(new FieldLabel("Fill").flexCol().mB(2));
    const hasFill = obj.fill && obj.fill !== "none";
    const fillSel = createSelect({
      options: [
        { value: "none", label: "No fill" },
        { value: "solid", label: "Solid" },
      ],
      value: hasFill ? "solid" : "none",
    });
    const fillColor = document.createElement("input");
    fillColor.type = "color";
    fillColor.value = hasFill ? obj.fill! : "#cccccc";
    fillColor.style.marginLeft = "8px";
    fillRow.el.append(fillSel, fillColor);
    wrap.child(fillRow);

    const syncFill = () => {
      const isLine = typeSel.value === "line";
      fillRow.el.hidden = isLine;
      fillColor.style.display = fillSel.value === "solid" && !isLine ? "" : "none";
    };
    typeSel.addEventListener("change", syncFill);
    fillSel.addEventListener("change", syncFill);
    syncFill();

    const ok = await customDialog({
      title: "Shape",
      body: wrap,
      okLabel: "OK",
      cancelLabel: "Cancel",
    });
    if (!ok) return;
    obj.shape = typeSel.value;
    obj.stroke = strokeColor.value;
    obj.strokeWidth = Number(strokeWidth.value) || 1;
    obj.fill = fillSel.value === "solid" ? fillColor.value : "none";
    rerender();
    scheduleSave();
  }

  async function openButtonDialog(obj: SlideObj): Promise<void> {
    let draft = {
      label: obj.label || "",
      linkKey: linkToKey(obj.link),
      url: obj.link?.kind === "url" ? obj.link.url : "",
      path: obj.link?.kind === "file" ? obj.link.path : "",
      script: obj.link?.kind === "script" ? obj.link.src : "",
    };
    while (true) {
      const result = await runButtonDialog(draft);
      if (result.action === "cancel") return;
      if (result.action === "pickFile") {
        draft = result.draft;
        const { pickPath } = await import("../../file-picker.ts");
        const p = await pickPath({ mode: "open" });
        if (p) draft.path = p;
        continue;
      }
      draft = result.draft;
      obj.label = draft.label;
      if (draft.linkKey === "url") obj.link = { kind: "url", url: draft.url };
      else if (draft.linkKey === "file") obj.link = { kind: "file", path: draft.path };
      else if (draft.linkKey === "script") obj.link = { kind: "script", src: draft.script };
      else obj.link = parseLinkKey(draft.linkKey);
      rerender();
      scheduleSave();
      return;
    }
  }

  async function runButtonDialog(draft: {
    label: string;
    linkKey: string;
    url: string;
    path: string;
    script: string;
  }): Promise<{ action: "ok" | "cancel" | "pickFile"; draft: typeof draft }> {
    const { customDialog } = await import("../../dialog.ts");
    const stack = entry.stack!;

    // Toolkit widgets for the row structure; `createSelect` stays the
    // classic yore-select (an accepted helper, not a toolkit widget) and the
    // file-picker "Choose…" button keeps the documented pre-existing
    // click-through-.yore-dialog-btn.primary compat hook unchanged.
    const wrap = new Box();

    const labelRow = new Box().mB(8);
    labelRow.child(new FieldLabel("Label").flexCol().mB(2));
    const labelInputWidget = new Input({ bare: true }).w("100%").boxBorder();
    labelInputWidget.value(draft.label);
    const labelInput = labelInputWidget.el as HTMLInputElement;
    labelRow.child(labelInputWidget);
    wrap.child(labelRow);

    const linkRow = new Box().mB(8);
    linkRow.child(new FieldLabel("Link to").flexCol().mB(2));
    const linkSel = createSelect({
      options: [
        { value: "rel:next", label: "Next card" },
        { value: "rel:prev", label: "Previous card" },
        { value: "rel:first", label: "First card" },
        { value: "rel:last", label: "Last card" },
        ...stack.cards.map((_, i) => ({ value: "card:" + i, label: `Card ${i + 1}` })),
        { value: "url", label: "Open URL…" },
        { value: "file", label: "Open file…" },
        { value: "script", label: "Run script…" },
      ],
      value: draft.linkKey,
    });
    linkSel.style.width = "100%";
    linkRow.el.appendChild(linkSel);
    wrap.child(linkRow);

    const urlRow = new Box().mB(8);
    urlRow.el.hidden = true;
    urlRow.child(new FieldLabel("URL").flexCol().mB(2));
    const urlInputWidget = new Input({ bare: true }).w("100%").boxBorder();
    (urlInputWidget.el as HTMLInputElement).type = "url";
    urlInputWidget.placeholder("https://…");
    urlInputWidget.value(draft.url);
    const urlInput = urlInputWidget.el as HTMLInputElement;
    urlRow.child(urlInputWidget);
    wrap.child(urlRow);

    const fileRow = new Box().mB(8);
    fileRow.el.hidden = true;
    fileRow.child(new FieldLabel("File").flexCol().mB(2));
    const fileInputWidget = new Input({ bare: true }).w("80%").boxBorder();
    (fileInputWidget.el as HTMLInputElement).readOnly = true;
    fileInputWidget.value(draft.path);
    const fileInput = fileInputWidget.el as HTMLInputElement;
    const filePickWidget = new Button("Choose…");
    let pickRequested = false;
    filePickWidget.onClick(() => {
      pickRequested = true;
      // customDialog is body-mounted, so its primary button lives in the
      // light document — click it to force-resolve, then run pickPath.
      document.querySelector<HTMLButtonElement>(".yore-dialog .yore-dialog-btn.primary")?.click();
    });
    fileRow.child(fileInputWidget).child(filePickWidget);
    wrap.child(fileRow);

    const scriptRow = new Box().mB(8);
    scriptRow.el.hidden = true;
    scriptRow.child(new FieldLabel("Script (Wren)").flexCol().mB(2));
    const scriptAreaWidget = new TextArea().rows(6).spellcheck(false);
    scriptAreaWidget.placeholder(
      'Slide.next()\nSlide.answer("Hello!")\nG["n"] = (G["n"] || 0) + 1  // persists across clicks',
    );
    scriptAreaWidget.value(draft.script);
    scriptAreaWidget.el.style.resize = "vertical";
    const scriptArea = scriptAreaWidget.el as HTMLTextAreaElement;
    scriptRow.child(scriptAreaWidget);
    wrap.child(scriptRow);

    const syncRows = () => {
      urlRow.el.hidden = linkSel.value !== "url";
      fileRow.el.hidden = linkSel.value !== "file";
      scriptRow.el.hidden = linkSel.value !== "script";
    };
    linkSel.addEventListener("change", syncRows);
    syncRows();

    const ok = await customDialog({
      title: "Button",
      body: wrap,
      okLabel: "OK",
      cancelLabel: "Cancel",
    });

    const snapshot = {
      label: labelInput.value,
      linkKey: linkSel.value,
      url: urlInput.value,
      path: fileInput.value,
      script: scriptArea.value,
    };
    if (pickRequested) return { action: "pickFile", draft: snapshot };
    if (!ok) return { action: "cancel", draft: snapshot };
    return { action: "ok", draft: snapshot };
  }

  function linkToKey(link: SlideLink | null | undefined): string {
    if (!link) return "rel:next";
    if (link.kind === "rel") return "rel:" + link.dir;
    if (link.kind === "card") return "card:" + link.index;
    if (link.kind === "url") return "url";
    if (link.kind === "file") return "file";
    if (link.kind === "script") return "script";
    return "rel:next";
  }
  function parseLinkKey(key: string): SlideLink {
    if (key.startsWith("rel:")) return { kind: "rel", dir: key.slice(4) };
    if (key.startsWith("card:")) return { kind: "card", index: Number(key.slice(5)) };
    return { kind: "rel", dir: "next" };
  }

  // ── paint sub-tool controller ─────────────────────────────────────────────
  function paintCanvas(): HTMLCanvasElement | null {
    return cardEl.querySelector<HTMLCanvasElement>(
      `canvas.slide-paint[data-layer="${entry.editLayer}"]`,
    );
  }
  function activatePaint(): void {
    if (pactive) return;
    const canvas = paintCanvas();
    if (!canvas) return;
    pactive = true;
    stage.classList.add("slide-paint-active");
    pctx = canvas.getContext("2d");
    view.setPaintActive(true);
    view.setActivePaintTool(ptool);
  }
  function deactivatePaint(): void {
    if (!pactive) return;
    pactive = false;
    stage.classList.remove("slide-paint-active");
    view.setPaintActive(false);
    commitPaint();
  }
  async function commitPaint(): Promise<void> {
    const canvas = paintCanvas();
    if (!canvas) return;
    const dataURL = canvas.toDataURL("image/png");
    const stack = entry.stack!;
    if (entry.editLayer === "bg") {
      (bgForCard(stack, stack.cards[stack.current]) as SlideBackground).paint = dataURL;
    } else {
      stack.cards[stack.current].paint = dataURL;
    }
    scheduleSave();
  }
  function setPaintTool(t: string): void {
    ptool = t;
    view.setActivePaintTool(t);
  }
  function setPaintColor(hex: string): void {
    paintColor = hex;
  }
  function setPaintSize(n: number): void {
    psize = n;
  }
  function paintPointerDown(e: PointerEvent): void {
    if (!pactive || !pctx) return;
    const r = cardEl.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left);
    const y = Math.round(e.clientY - r.top);
    pdrawing = true;
    plastX = pstartX = x;
    plastY = pstartY = y;
    const c = ptool === "eraser" ? ERASER : paintColor;
    if (ptool === "pencil" || ptool === "brush" || ptool === "eraser") {
      const s = ptool === "pencil" ? 1 : psize;
      stampLine(pctx, x, y, x, y, c, s);
    } else if (ptool === "line" || ptool === "rect" || ptool === "ellipse") {
      psnapshot = pctx.getImageData(0, 0, pctx.canvas.width, pctx.canvas.height);
    } else if (ptool === "fill") {
      floodFill(pctx, x, y, c);
      pdrawing = false;
      commitPaint();
    }
  }
  const onPaintMove = (e: PointerEvent) => {
    if (!pdrawing || !pactive || !pctx) return;
    const r = cardEl.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left);
    const y = Math.round(e.clientY - r.top);
    const c = ptool === "eraser" ? ERASER : paintColor;
    if (ptool === "pencil" || ptool === "brush" || ptool === "eraser") {
      const s = ptool === "pencil" ? 1 : psize;
      stampLine(pctx, plastX, plastY, x, y, c, s);
      plastX = x;
      plastY = y;
    } else if (ptool === "line" || ptool === "rect" || ptool === "ellipse") {
      pctx.putImageData(psnapshot!, 0, 0);
      if (ptool === "line") stampLine(pctx, pstartX, pstartY, x, y, c, psize);
      if (ptool === "rect") strokeRect(pctx, pstartX, pstartY, x, y, c, psize);
      if (ptool === "ellipse") strokeEllipse(pctx, pstartX, pstartY, x, y, c, psize);
    }
  };
  const onPaintUp = () => {
    if (!pdrawing) return;
    pdrawing = false;
    psnapshot = null;
    commitPaint();
  };
  window.addEventListener("pointermove", onPaintMove);
  window.addEventListener("pointerup", onPaintUp);

  // ── navigation + status ───────────────────────────────────────────────────
  function gotoCard(index: number): void {
    const stack = entry.stack!;
    stack.current = Math.max(0, Math.min(index, stack.cards.length - 1));
    renderCurrent("author");
    select(null);
    updateStatusLabel();
    scheduleSave();
  }
  entry.goto = gotoCard;

  function updateStatusLabel(): void {
    const stack = entry.stack!;
    view.setCardLabel(`Card ${stack.current + 1} of ${stack.cards.length}`);
    view.setLayerChip(entry.editLayer === "bg" ? "Background" : "");
  }
  entry.updateStatusLabel = updateStatusLabel;

  function prev(): void {
    if (entry.stack!.current > 0) gotoCard(entry.stack!.current - 1);
  }
  function next(): void {
    if (entry.stack!.current < entry.stack!.cards.length - 1) gotoCard(entry.stack!.current + 1);
  }
  function newCard(): void {
    addCardAfter(entry.stack!, entry.stack!.current);
    gotoCard(entry.stack!.current);
  }
  function newBackground(): void {
    addBackgroundAfter(entry.stack!, entry.stack!.current);
    gotoCard(entry.stack!.current);
  }
  function duplicateCard(): void {
    modelDuplicateCard(entry.stack!, entry.stack!.current);
    gotoCard(entry.stack!.current);
  }
  async function deleteCard(): Promise<void> {
    if (entry.stack!.cards.length <= 1) return;
    const { confirmDialog } = await import("../../dialog.ts");
    const ok = await confirmDialog(`Delete card ${entry.stack!.current + 1}?`);
    if (!ok) return;
    modelDeleteCard(entry.stack!, entry.stack!.current);
    gotoCard(entry.stack!.current);
  }

  async function openJumpMenu(bounds: { left: number; bottom: number }): Promise<void> {
    const { openMenu } = await import("../../../sdk/gui/menu.ts");
    const stack = entry.stack!;
    interface JumpMenuItem {
      label?: string;
      indicator?: "radio" | "check";
      current?: boolean;
      action?: () => void;
      separator?: boolean;
      items?: JumpMenuItem[];
    }
    const items: JumpMenuItem[] = stack.cards.map((c, i) => {
      const firstText = c.objects.find((o) => o.kind === "text" && o.content);
      const hint = firstText ? ` — ${truncate(firstText.content!, 30)}` : "";
      return {
        label: `Card ${i + 1}${hint}`,
        indicator: "radio" as const,
        current: i === stack.current,
        action: () => gotoCard(i),
      };
    });

    if (stack.backgrounds.length > 1) {
      const curCard = stack.cards[stack.current];
      const bgItems = stack.backgrounds.map((bg, i) => {
        const count = stack.cards.filter((c) => c.bgId === bg.id).length;
        return {
          label: `Background ${i + 1} (${count} card${count === 1 ? "" : "s"})`,
          indicator: "radio" as const,
          current: bg.id === curCard.bgId,
          action: () => {
            assignBg(stack, stack.current, bg.id);
            gotoCard(stack.current);
          },
        };
      });
      items.push({ separator: true });
      items.push({ label: `Background of Card ${stack.current + 1}`, items: bgItems });
    }

    const curCard = stack.cards[stack.current];
    const transItems = (TRANSITIONS as Array<{ id: string; label: string }>).map((t) => ({
      label: t.label,
      indicator: "radio" as const,
      current: (curCard.transition || "none") === t.id,
      action: () => {
        curCard.transition = t.id;
        scheduleSave();
      },
    }));
    items.push({ separator: true });
    items.push({ label: `Transition entering Card ${stack.current + 1}`, items: transItems });

    openMenu({ x: bounds.left, y: bounds.bottom, items });
  }

  // ── save + history ────────────────────────────────────────────────────────
  function scheduleSave(): void {
    // Push live edits to collab peers first (works for fileless peer windows).
    if (entry.shareMod?.isSharing(entry)) entry.shareMod.pushLocal(entry);
    if (!isWritablePath(entry.path!)) return;
    markDocumentEdited(entry.win);
    entry.history?.commit();
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(), SAVE_DEBOUNCE_MS);
  }

  function flushSave(): void {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!isWritablePath(entry.path!)) return;
    writeById(entry.id!, {
      type: "slide",
      creator: "slide",
      body: serializeStack(entry.stack!),
    }).catch((e: unknown) => console.error("[slide] save failed:", e));
  }

  // Re-render the current card after a remote collab change lands (share.js
  // rebuilds entry.stack, then calls this).
  async function applyCollab(): Promise<void> {
    const stack = entry.stack!;
    const card = stack.cards[stack.current];
    if (!card) return;
    renderCurrent("author");
    select(null);
    updateStatusLabel();
  }
  entry.applyCollab = applyCollab;

  // ── windowed Play mode ────────────────────────────────────────────────────
  function startPlay(): void {
    if (entry.playState) return;
    const stack = entry.stack!;
    if (tool === "paint") deactivatePaint();

    const prevSize = {
      width: entry.win.style.width || entry.win.offsetWidth + "px",
      height: entry.win.style.height || entry.win.offsetHeight + "px",
    };
    const padPx = 8;
    const titleBarPx = 28;
    entry.win.style.width = stack.width + padPx * 2 + "px";
    entry.win.style.height = stack.height + padPx * 2 + titleBarPx + "px";

    stage.classList.add("slide-play-active");
    view.setPlayActive(true);

    let scriptsSession: { dispose(): void; run(src: string): unknown } | null = null;
    const scriptsPromise = import("./script.ts").then(({ createScriptSession }) => {
      scriptsSession = createScriptSession({
        go: (i: number) => gotoIndex(i),
        count: stack.cards.length,
        current: () => stack.current,
      });
      return scriptsSession;
    });

    renderCurrent("present");

    const onClick = async (e: MouseEvent) => {
      const btnEl = (e.target as HTMLElement).closest<HTMLElement>(".slide-obj-button");
      if (!btnEl) return;
      const layer = btnEl.dataset.layer;
      const card = stack.cards[stack.current];
      const objs =
        layer === "bg" ? (bgForCard(stack, card) as SlideBackground).objects : card.objects;
      const obj = objs.find((o) => o.id === btnEl.dataset.id);
      if (!obj?.link) return;
      if (obj.link.kind === "rel") {
        gotoIndex(relTarget(obj.link.dir, stack.current, stack.cards.length));
      } else if (obj.link.kind === "card") {
        gotoIndex(obj.link.index);
      } else if (obj.link.kind === "script") {
        (await scriptsPromise).run(obj.link.src);
      } else {
        const { executeLink } = await import("./link.ts");
        executeLink(entry.win as import("./present.ts").PresentWin, obj.link);
      }
    };
    cardEl.addEventListener("click", onClick);

    const onKey = (e: KeyboardEvent) => {
      const inThisWindow =
        rootNode.activeElement != null ||
        entry.win.contains(document.activeElement) ||
        document.activeElement === document.body;
      if (!inThisWindow) return;
      if (e.key === "ArrowRight" || e.key === " ") gotoIndex(stack.current + 1);
      else if (e.key === "ArrowLeft") gotoIndex(stack.current - 1);
      else if (e.key === "Home") gotoIndex(0);
      else if (e.key === "End") gotoIndex(stack.cards.length - 1);
      else if (e.key === "Escape") stop();
    };
    window.addEventListener("keydown", onKey);

    async function gotoIndex(i: number): Promise<void> {
      const p = stack.current;
      stack.current = Math.max(0, Math.min(i, stack.cards.length - 1));
      const card = stack.cards[stack.current];
      renderCard(cardEl, card, bgForCard(stack, card), {
        mode: "present",
        width: stack.width,
        height: stack.height,
      });
      if (stack.current !== p) {
        const { playTransition } = await import("./transition.ts");
        playTransition(wrapEl(cardEl), card.transition || "none");
      }
    }

    function stop(): void {
      if (!entry.playState) return;
      cardEl.removeEventListener("click", onClick);
      window.removeEventListener("keydown", onKey);
      scriptsSession?.dispose();
      scriptsPromise.then((s: { dispose(): void } | null) => s?.dispose()).catch(() => {});
      stage.classList.remove("slide-play-active");
      view.setPlayActive(false);
      entry.win.style.width = prevSize.width;
      entry.win.style.height = prevSize.height;
      renderCurrent("author");
      entry.playState = null;
    }

    entry.playState = { stop };
  }

  async function startPresentation(): Promise<void> {
    const { startPresentation: run } = await import("./present.ts");
    run(entry.win as import("./present.ts").PresentWin);
  }

  // Render the whole deck to a PDF (one card per page). Cards render into a
  // hidden holder INSIDE the stage (shadow root) so the adopted .slide-card /
  // .slide-obj CSS applies; present mode drops the author resize handles.
  async function exportPdf(): Promise<unknown> {
    const stack = entry.stack;
    if (!stack) return null;
    const { bgForCard: bgFor } = await import("./model.ts");
    const { pdfFromElementPages } = await import("../../export-pdf.ts");
    const holder = document.createElement("div");
    holder.style.cssText = "position:absolute;left:-100000px;top:0;pointer-events:none;";
    stage.appendChild(holder);
    try {
      const els: HTMLElement[] = [];
      for (const card of stack.cards) {
        const bg = bgFor(stack, card) as SlideBackground | null;
        const el = document.createElement("div");
        el.className = "slide-card";
        holder.appendChild(el);
        renderCard(el, card, bg, { mode: "present", width: stack.width, height: stack.height });
        await drawPaintLayer(el, "bg", bg?.paint);
        await drawPaintLayer(el, "card", card.paint);
        els.push(el);
      }
      return await pdfFromElementPages(els, { background: "#ffffff" });
    } finally {
      holder.remove();
    }
  }

  // ── keyboard: undo/redo + delete selected object ──────────────────────────
  entry.win.addEventListener("keydown", (e: KeyboardEvent) => {
    if (entry.playState) return; // play mode owns its keys
    // Inline text editing owns its keys.
    if (
      e.composedPath?.().some((el) => (el as Element | null)?.matches?.('[contenteditable="true"]'))
    )
      return;
    if (historyKeydown(entry.history!, e)) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (!selectedId) return;
      const layer = currentLayer();
      layer.objects = layer.objects.filter((o) => o.id !== selectedId);
      select(null);
      rerender();
      scheduleSave();
    }
  });

  // ── boot: load stack, render, build history ───────────────────────────────
  const ready = (async () => {
    if (entry.isPeer) {
      entry.stack = parseStack("") as SlideStack; // empty until the session syncs
    } else {
      const rec = await readById(entry.id!).catch(() => null);
      entry.stack = parseStack(rec?.body || "") as SlideStack;
    }
    setTool("pointer");
    syncLayerUI();
    renderCurrent("author");
    updateStatusLabel();

    entry.history = createHistory({
      snapshot: () => serializeStack(entry.stack!),
      restore: (json: string) => {
        entry.stack = parseStack(json) as SlideStack;
        gotoCard(entry.stack.current);
      },
      equals: (a: string, b: string) => stripSlideNav(a) === stripSlideNav(b),
      enabled: () => !entry.shareMod?.isSharing(entry),
      max: UNDO_MAX,
    });
    entry.history!.sync();
  })();

  const driver: SlideDriver = {
    ready,
    gotoCard,
    updateStatusLabel,
    scheduleSave,
    flushSave,
    newCard,
    newBackground,
    duplicateCard,
    deleteCard,
    prev,
    next,
    setTool,
    toggleLayer,
    insertClipart,
    setPaintTool,
    setPaintColor,
    setPaintSize,
    openJumpMenu,
    startPlay,
    startPresentation,
    exportPdf,
    applyCollab,
  };
  return driver;
}

function drawPaintLayer(
  cardEl: HTMLElement,
  layer: string,
  dataURL: string | undefined,
): Promise<void> {
  if (!dataURL) return Promise.resolve();
  const canvas = cardEl.querySelector<HTMLCanvasElement>(
    `canvas.slide-paint[data-layer="${layer}"]`,
  );
  if (!canvas) return Promise.resolve();
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        canvas.getContext("2d")!.drawImage(img, 0, 0);
      } catch {
        /* ignore */
      }
      resolve();
    };
    img.onerror = () => resolve();
    img.src = dataURL;
  });
}

// ── helpers ─────────────────────────────────────────────────────────────────
function relTarget(dir: string, i: number, len: number): number {
  return dir === "next"
    ? Math.min(i + 1, len - 1)
    : dir === "prev"
      ? Math.max(i - 1, 0)
      : dir === "first"
        ? 0
        : dir === "last"
          ? len - 1
          : i;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function imgDimensions(src: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const i = new Image();
    i.onload = () => resolve({ w: i.naturalWidth, h: i.naturalHeight });
    i.onerror = () => resolve({ w: 200, h: 150 });
    i.src = src;
  });
}
