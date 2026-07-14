// burst-window.ts — Burst's DOM driver. view.ts builds the tool toolbox, the
// symbol-edit banner, and the statusbar as toolkit widgets and hands out TWO
// empty host boxes via `.hostEl()`: the canvas stage (pane A of the SplitView)
// and the right rail (pane B). This file owns both — everything genuinely DOM
// about a Burst window: the SVG document canvas + selection overlay, the
// select/move/resize/rotate interaction with pixel-snap, the pen tool, the
// floating-<textarea> text editor, marquee selection, the symbol-edit mode, the
// undo history, file load/save, and the Properties/Layers rail (built as raw
// DOM and driven by panels.js — see the panel-widgetization note in the PR).
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any` — the
// `.hostEl()` elements are cast once at entry and the model.js document shapes
// are typed structurally below. Pure data/geometry lives in model.js;
// serialize.js/render.js/boolean.js/export.js/panels.js/share.js stay .js.
//
// The bulk of this file is a faithful move of the classic index.js interaction
// code; the only changes are DOM lookups → driver-owned refs and chrome writes
// (tool state, status text, coords, symbol banner) → view-handle setters.

import {
  newDoc,
  bbox,
  createRect,
  createEllipse,
  createLine,
  createPath,
  createText,
  createBitmap,
  syncPathBox,
  normalizeBox,
  addObject,
  findById,
  removeById,
  topmostAt,
  objectsInRect,
  moveObj,
  setBox,
  reorder,
  snapBox,
  snapPx,
  groupObjects,
  ungroupObject,
  addLayer,
  removeLayer,
  layerIndex,
  addSlice,
  removeSlice,
  createSymbolFromSelection,
  createInstance,
  findSymbol,
  syncSymbolBox,
  styleFromObject,
  applyStyle as applyStyleModel,
  addStyle,
} from "./model.js";
import { serialize, parse } from "./serialize.js";
import { renderDoc, drawSelection, drawPathEdit, pathData } from "./render.js";
import { createPanels } from "./panels.js";
import { createHistory, historyKeydown } from "../../undo-history.js";
import { markDocumentEdited } from "../../document-window.js";
import { isTextInput } from "../../keyboard.js";
import { activateWindow } from "../../windows.js";
import { readById, readBlob, writeById, isWritablePath } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";
import { promptDialog } from "../../dialog.js";
import type { BurstViewHandle } from "./view.ts";

const SVGNS = "http://www.w3.org/2000/svg";
const CLOSE_DIST = 8; // px from the first anchor that closes a pen path
const SAVE_DEBOUNCE_MS = 600;
const UNDO_LIMIT = 40;
const MIN_SIZE = 2;

// Flush pending debounced saves when the page unloads (reload/tab close). The
// one genuine `window` global Burst needs, parked here behind a callback (same
// as text-window.ts / slide-window.ts) so index.ts stays free of it.
export function bindPageHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}

// ── structural slices of model.js's document shapes (checkJs:false) ──
export type BurstId = number | string;
export interface BurstBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface BurstPathPoint {
  x: number;
  y: number;
  h1?: number[] | null;
  h2?: number[] | null;
}
export interface BurstObj {
  id: BurstId;
  kind: string;
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  x2?: number;
  y2?: number;
  rotation?: number;
  points?: BurstPathPoint[];
  text?: string;
  font?: string;
  size?: number;
  lineHeight?: number;
  fill?: { color?: string } | null;
  styleRef?: string;
  symbolId?: BurstId;
}
export interface BurstLayer {
  id: BurstId;
  name?: string;
  visible: boolean;
  locked: boolean;
  objects: BurstObj[];
}
export interface BurstSymbol {
  id?: BurstId;
  name: string;
  w: number;
  h: number;
  children: BurstObj[];
}
export interface BurstSlice extends BurstBox {
  id?: BurstId;
  name: string;
}
export interface BurstDoc {
  width: number;
  height: number;
  layers: BurstLayer[];
  slices: BurstSlice[];
  styles: unknown[];
  symbols?: BurstSymbol[];
  nextId: number;
  bg?: unknown;
}
type DragState =
  | { mode: "rotate"; cx: number; cy: number; startRot: number; startAngle: number }
  | { mode: "resize"; handle: string; startBox: BurstBox; recorded: boolean }
  | { mode: "move"; startX: number; startY: number; recorded: boolean }
  | { mode: "marquee"; originX: number; originY: number; add: boolean; base: Set<BurstId> }
  | { mode: "slice"; originX: number; originY: number; rect: BurstBox | null }
  | { mode: "create"; originX: number; originY: number; created: boolean }
  | { mode: "handle"; idx: number; which: number }
  | { mode: "anchor"; idx: number };
interface PenState {
  points: BurstPathPoint[];
  cursor: { x: number; y: number } | null;
  activeIndex?: number | null;
}
interface BurstPanels {
  renderProps(objs: BurstObj[], doc: BurstDoc): void;
  renderLayers(doc: BurstDoc, selectedId: BurstId | null, activeLayerId: BurstId | null): void;
}
export interface BurstShareModule {
  broadcastDoc?(entry: BurstEntry): void;
  stopSharing(entry: BurstEntry): unknown;
}
export interface BurstShareInfo {
  open(): void;
  toggle(): void;
  update(s: unknown): void;
  close(): void;
}
// The cb-window handle as Burst uses it (setTitle/_history are stamped by
// app-mount / index.ts; shared optional declarations in js/types/globals.d.ts).
export interface BurstWin extends HTMLElement {
  setTitle(label: string): void;
  // Declared explicitly (not just inherited) so the DOM-free index.ts — which
  // the no-DOM gate compiles WITHOUT the dom lib, where the HTMLElement base
  // fails to resolve — still sees the members it drives on the opaque handle.
  dataset: Record<string, string | undefined>;
  _history?: unknown;
  _revert?: unknown;
}

// The shared mutable per-window record. share.js reads .share/.serializeDoc/.win.
export interface BurstEntry {
  win: BurstWin;
  view: BurstViewHandle;
  driver: BurstDriver | null;
  root: Node | null;
  path: string | null;
  id: string | null;
  doc: BurstDoc;
  canvas: SVGSVGElement | null;
  overlay: SVGSVGElement | null;
  stage: HTMLElement | null;
  panels: BurstPanels | null;
  tool: string;
  snap: boolean;
  selectedId: BurstId | null;
  selectedIds: Set<BurstId>;
  activeLayerId: BurstId | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  history: ReturnType<typeof createHistory> | null;
  unfollow: (() => void) | null;
  drag: DragState | null;
  marquee: BurstBox | null;
  pen: PenState | null;
  editing: { obj: BurstObj; textarea: HTMLTextAreaElement; isNew: boolean } | null;
  symbolEdit: {
    symbol: BurstSymbol;
    mainDoc: BurstDoc;
    mainHistory: ReturnType<typeof createHistory>;
    mainActiveLayerId: BurstId | null;
  } | null;
  share: unknown;
  shareMod: BurstShareModule | null;
  shareInfo: BurstShareInfo | null;
  readOnly: boolean;
  isPeer: boolean;
  serializeDoc: (() => string) | null;
  _nudgeAt?: number;
  ready?: Promise<void>;
}

export interface BurstDriver {
  ready: Promise<void>;
  pickTool(tool: string): void;
  toggleSnap(): void;
  placeImage(): void;
  exitSymbolEdit(): void;
  flushSave(): void;
  getHistory(): ReturnType<typeof createHistory> | null;
  revertApply(): Promise<void>;
  applyRemoteDoc(docStr: string): void;
  getDoc(): BurstDoc;
}

// Adopted-once sheet: the classic canvas/overlay/text-editor + Properties/Layers
// panel rules from style.css, minus the chrome now expressed as widgets (the
// toolbox, the statusbar coords, the symbol banner) and minus the `.burst-rail`
// border-left (the SplitView divider draws it). Keyed on the shadow root.
const BURST_CSS = `
.burst-canvas-wrap {
  overflow: auto; display: flex; align-items: center; justify-content: center;
  padding: 16px; background: rgb(var(--c-fg) / 0.06);
}
.burst-stage {
  position: relative; background-color: #fff;
  background-image: linear-gradient(45deg, #ddd 25%, transparent 25%),
    linear-gradient(-45deg, #ddd 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #ddd 75%),
    linear-gradient(-45deg, transparent 75%, #ddd 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
  box-shadow: 0 1px 6px rgb(0 0 0 / 0.25);
}
.burst-canvas, .burst-overlay { display: block; shape-rendering: geometricPrecision; }
.burst-overlay { position: absolute; inset: 0; touch-action: none; }
.burst-stage.tool-draw .burst-overlay { cursor: var(--cursor-crosshair); }
.burst-text-edit {
  position: absolute; margin: 0; padding: 0;
  border: 1px dashed rgb(var(--c-accent) / 0.8); background: rgb(255 255 255 / 0.85);
  color: inherit; resize: none; overflow: hidden; line-height: 1.3; white-space: pre; outline: none;
}
.burst-rail {
  display: flex; flex-direction: column; background: var(--bg-button); min-height: 0;
}
.burst-section {
  display: flex; flex-direction: column;
  border-bottom: 1px solid rgb(var(--c-fg) / 0.15); min-height: 0;
}
.burst-section-grow { flex: 1 1 auto; overflow: auto; }
.burst-section-props { flex: 0 1 auto; max-height: 60%; overflow: auto; }
.burst-section-props .burst-section-head { position: sticky; top: 0; z-index: 1; }
.burst-section-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 4px 8px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em;
  opacity: 0.7; background: rgb(var(--c-fg) / 0.05);
}
.burst-layer-tools { display: inline-flex; gap: 1px; }
.burst-layer-head { display: flex; align-items: center; gap: 2px; padding: 2px 6px; cursor: var(--cursor-pointer); }
.burst-layer-head.is-active { background: rgb(var(--c-accent) / 0.18); }
.burst-layer-name { margin-left: 2px; font-weight: bold; }
.burst-layer-obj { padding: 1px 6px 1px 30px; cursor: var(--cursor-pointer); }
.burst-layer-obj:hover { background: rgb(var(--c-fg) / 0.06); }
.burst-layer-obj.is-selected { background: rgb(var(--c-accent) / 0.2); }
.burst-props { padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
.burst-prop-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.burst-prop-label { opacity: 0.8; }
.burst-prop-color {
  width: 44px; height: 22px; padding: 0; border: 1px solid rgb(var(--c-fg) / 0.3);
  background: none; cursor: var(--cursor-pointer);
}
.burst-prop-num { width: 64px; }
.burst-prop-sub {
  display: flex; align-items: center; justify-content: space-between; margin-top: 6px;
  padding-top: 4px; border-top: 1px solid rgb(var(--c-fg) / 0.12); font-size: 12px;
  text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.6;
}
.burst-prop-row cb-select { min-width: 92px; }
.burst-fx-add { min-width: 72px; }
.burst-fx-head { display: flex; align-items: center; justify-content: space-between; margin-top: 4px; font-weight: bold; }
.burst-fx-tools { display: inline-flex; gap: 1px; }
.burst-icon-btn {
  width: 20px; height: 20px; display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid transparent; background: transparent; cursor: var(--cursor-pointer);
}
.burst-icon-btn:hover { background: rgb(var(--c-fg) / 0.1); }
.burst-icon-btn .px-icon { width: 14px; height: 14px; }
.burst-align-bar { display: flex; gap: 2px; margin-top: 4px; }
.burst-bool-bar { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 4px; }
.burst-bool-btn { flex: 1 1 calc(50% - 3px); }
.burst-align-bar .burst-icon-btn { width: 26px; height: 24px; border: 1px solid rgb(var(--c-fg) / 0.2); }
.burst-style-save { margin-top: 4px; width: 100%; }
.burst-style-list { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.burst-style-chip {
  display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px;
  border: 1px solid rgb(var(--c-fg) / 0.25); background: var(--bg-input); cursor: var(--cursor-pointer);
}
.burst-style-chip.is-selected { border-color: rgb(var(--c-accent) / 0.8); background: rgb(var(--c-accent) / 0.15); }
.burst-style-swatch { width: 12px; height: 12px; border: 1px solid rgb(var(--c-fg) / 0.3); }
.burst-slice-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 1px 0; }
.burst-slice-name { opacity: 0.85; }
`;

const adoptedRoots = new WeakSet<Node>();
function adoptSheet(rootNode: ShadowRoot | Document): void {
  if (adoptedRoots.has(rootNode)) return;
  adoptedRoots.add(rootNode);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(BURST_CSS);
  rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];
}

const RAIL_HTML = `
  <div class="burst-section burst-section-props cb-scroll-thin">
    <div class="burst-section-head">Properties</div>
    <div class="burst-props"></div>
  </div>
  <div class="burst-section burst-section-grow cb-scroll-thin">
    <div class="burst-section-head">Layers
      <span class="burst-layer-tools">
        <button class="burst-icon-btn burst-layer-add" title="New layer"><span class="px-icon px-plus"></span></button>
        <button class="burst-icon-btn burst-layer-del" title="Delete layer"><span class="px-icon px-trash"></span></button>
      </span>
    </div>
    <div class="burst-layers"></div>
  </div>`;

export function createBurstDriver(
  hosts: { stage: unknown; rail: unknown },
  entry: BurstEntry,
): BurstDriver {
  // ── Stage DOM (pane A) ──────────────────────────────────────────────────
  const wrap = hosts.stage as HTMLElement;
  wrap.className = "burst-canvas-wrap";
  const stage = document.createElement("div");
  stage.className = "burst-stage";
  const canvas = document.createElementNS(SVGNS, "svg");
  canvas.setAttribute("class", "burst-canvas");
  const overlay = document.createElementNS(SVGNS, "svg");
  overlay.setAttribute("class", "burst-overlay");
  stage.append(canvas, overlay);
  wrap.append(stage);
  entry.stage = stage;
  entry.canvas = canvas;
  entry.overlay = overlay;

  // ── Rail DOM (pane B) — panels.js owns everything inside ────────────────
  const rail = hosts.rail as HTMLElement;
  rail.className = "burst-rail";
  rail.innerHTML = RAIL_HTML;

  entry.root = stage.getRootNode();
  adoptSheet(entry.root as ShadowRoot | Document);
  entry.serializeDoc = () => serialize(entry.doc);

  // Pointer interaction lives on the overlay (top layer).
  overlay.addEventListener("pointerdown", (e: PointerEvent) => onPointerDown(entry, e));
  overlay.addEventListener("pointermove", (e: PointerEvent) => onPointerMove(entry, e));
  overlay.addEventListener("pointerup", (e: PointerEvent) => onPointerUp(entry, e));
  overlay.addEventListener("pointercancel", (e: PointerEvent) => onPointerUp(entry, e));
  // Double-click a text object (select tool) to re-edit it in place.
  overlay.addEventListener("dblclick", (e: MouseEvent) => {
    if (entry.tool !== "select") return;
    const p = docPoint(entry, e);
    const hit = topmostAt(entry.doc, p.x, p.y) as BurstObj | null;
    if (hit?.kind === "text") {
      selOnly(entry, hit.id);
      entry.history?.record();
      openTextEditor(entry, hit, false);
    } else if (hit?.kind === "instance") {
      enterSymbolEdit(entry, hit);
    }
  });

  entry.win.setKeyHandler!((e: KeyboardEvent) => onKey(entry, e));

  const ready = (async () => {
    await loadDoc(entry);
    entry.activeLayerId = entry.doc.layers[entry.doc.layers.length - 1].id;
    entry.panels = createPanels(rail, panelCallbacks(entry) as object) as unknown as BurstPanels;
    entry.history = createHistory({
      snapshot: () => serialize(entry.doc),
      restore: (state: string) => {
        entry.doc = parse(state) as BurstDoc;
        const live = [...entry.selectedIds].filter((id) => findById(entry.doc, id));
        entry.selectedIds = new Set(live);
        entry.selectedId = live.length ? live[live.length - 1] : null;
        renderAll(entry);
        scheduleSave(entry);
      },
      max: UNDO_LIMIT,
    });
    entry.win._history = entry.history;
    setTool(entry, "select");
    renderAll(entry);
  })();
  entry.ready = ready;

  const driver: BurstDriver = {
    ready,
    pickTool(tool) {
      activateWindow(entry.win);
      setTool(entry, tool);
    },
    toggleSnap() {
      entry.snap = !entry.snap;
      entry.view.setSnap(entry.snap);
    },
    placeImage() {
      activateWindow(entry.win);
      placeImage(entry);
    },
    exitSymbolEdit() {
      exitSymbolEdit(entry);
    },
    flushSave() {
      return flushSave(entry);
    },
    getHistory() {
      return entry.history;
    },
    async revertApply() {
      entry.history?.record();
      await loadDoc(entry);
      selOnly(entry, null);
      renderAll(entry);
    },
    applyRemoteDoc(docStr) {
      applyRemoteDoc(entry, docStr);
    },
    getDoc() {
      return entry.doc;
    },
  };
  entry.driver = driver;
  return driver;
}

// The Properties/Layers panel callback surface (unchanged from classic).
function panelCallbacks(entry: BurstEntry): unknown {
  return {
    onSelect: (id: BurstId | null) => selectObject(entry, id),
    addLayer: () => addLayerAction(entry),
    deleteLayer: () => deleteLayerAction(entry),
    toggleLayerVisible: (id: BurstId) => toggleLayerFlag(entry, id, "visible"),
    toggleLayerLocked: (id: BurstId) => toggleLayerFlag(entry, id, "locked"),
    activateLayer: (id: BurstId) => {
      entry.activeLayerId = id;
      renderAll(entry);
    },
    beginEdit: () => !entry.readOnly && entry.history?.record(),
    preview: () => renderCanvasOnly(entry),
    endEdit: () => !entry.readOnly && scheduleSave(entry),
    commit: (fn: (obj: BurstObj) => void) => {
      const obj = selectedObj(entry);
      if (!obj || entry.readOnly) return;
      entry.history?.record();
      fn(obj);
      renderAll(entry);
      scheduleSave(entry);
    },
    commitDoc: (fn: (doc: BurstDoc) => void) => {
      if (entry.readOnly) return;
      entry.history?.record();
      fn(entry.doc);
      renderAll(entry);
      scheduleSave(entry);
    },
    commitMany: (fn: (objs: BurstObj[], doc: BurstDoc) => void) => {
      const objs = selectedObjs(entry);
      if (!objs.length || entry.readOnly) return;
      entry.history?.record();
      fn(objs, entry.doc);
      renderAll(entry);
      scheduleSave(entry);
    },
    saveStyle: () => saveStyleFromSelection(entry),
    applyStyle: (style: unknown) => applyStyleToSelection(entry, style),
    booleanOp: (op: string) => booleanSelection(entry, op),
    createSymbol: () => createSymbolAction(entry),
    placeInstance: (symbolId: BurstId) => placeInstanceAction(entry, symbolId),
    deleteSymbol: (symbolId: BurstId) => deleteSymbolAction(entry, symbolId),
    editSymbol: () => {
      const obj = selectedObj(entry);
      if (obj?.kind === "instance") enterSymbolEdit(entry, obj);
    },
    exportSlice: (slice: BurstSlice) => exportSlice(entry, slice),
    deleteSlice: (id: BurstId) => {
      entry.history?.record();
      removeSlice(entry.doc, id);
      renderAll(entry);
      scheduleSave(entry);
    },
  };
}

// Apply a document published by the host (peer side): replace + re-render.
function applyRemoteDoc(entry: BurstEntry, docStr: string): void {
  entry.doc = parse(docStr) as BurstDoc;
  entry.activeLayerId = entry.doc.layers[entry.doc.layers.length - 1]?.id ?? null;
  entry.selectedIds = new Set();
  entry.selectedId = null;
  renderAll(entry);
}

// ── Selection helpers ─────────────────────────────────────────────────
function selectedObj(entry: BurstEntry): BurstObj | null {
  return entry.selectedId != null
    ? ((findById(entry.doc, entry.selectedId)?.obj as BurstObj | undefined) ?? null)
    : null;
}
function selectedObjs(entry: BurstEntry): BurstObj[] {
  const out: BurstObj[] = [];
  for (const id of entry.selectedIds) {
    const o = findById(entry.doc, id)?.obj as BurstObj | undefined;
    if (o) out.push(o);
  }
  return out;
}
function setSelection(entry: BurstEntry, ids: BurstId[]): void {
  entry.selectedIds = new Set(ids);
  entry.selectedId = ids.length ? ids[ids.length - 1] : null;
  renderAll(entry);
}
function selOnly(entry: BurstEntry, id: BurstId | null): void {
  entry.selectedId = id;
  entry.selectedIds = new Set(id == null ? [] : [id]);
}
function toggleSelection(entry: BurstEntry, id: BurstId): void {
  const ids = new Set(entry.selectedIds);
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  entry.selectedIds = ids;
  entry.selectedId = ids.has(id) ? id : ids.size ? [...ids][ids.size - 1] : null;
  renderAll(entry);
}

function renderAll(entry: BurstEntry): void {
  renderCanvasOnly(entry);
  entry.panels!.renderProps(selectedObjs(entry), entry.doc);
  entry.panels!.renderLayers(entry.doc, entry.selectedId, entry.activeLayerId);
  entry.view.setStatus(statusText(entry));
}

function renderCanvasOnly(entry: BurstEntry): void {
  renderDoc(entry.canvas, entry.doc);
  if (entry.pen) {
    drawPenPreview(entry);
    return;
  }
  if (entry.tool === "subselect") {
    const obj = selectedObj(entry);
    if (obj?.kind === "path") {
      drawPathEdit(entry.overlay, entry.doc, obj, 1);
      return;
    }
  }
  const objs = entry.tool === "select" ? selectedObjs(entry) : [];
  // render.js's JSDoc infers marquee/slices as null-only (from their `= null`
  // defaults) — widen at the seam, values are runtime-compatible.
  (
    drawSelection as unknown as (
      overlay: SVGSVGElement | null,
      doc: BurstDoc,
      objs: BurstObj[],
      marquee: BurstBox | null,
      zoom: number,
      slices: BurstSlice[] | null,
    ) => void
  )(entry.overlay, entry.doc, objs, entry.marquee, 1, entry.doc.slices);
}

function saveStyleFromSelection(entry: BurstEntry): void {
  const obj = selectedObj(entry);
  if (!obj) return;
  promptDialog("Style name:", { title: "Save Style", defaultValue: obj.styleRef || "" }).then(
    (name: string | null) => {
      if (!name) return;
      entry.history?.record();
      addStyle(entry.doc, styleFromObject(name, obj));
      obj.styleRef = name;
      renderAll(entry);
      scheduleSave(entry);
    },
  );
}

async function exportSlice(entry: BurstEntry, slice: BurstSlice): Promise<void> {
  const target = await pickPath({
    mode: "save",
    defaultName: `${slice.name}.png`,
    startPath: "/Home/Documents",
    title: `Export ${slice.name}`,
    okLabel: "Export",
  });
  if (!target) return;
  try {
    const { toPNGRegion } = await import("./export.js");
    const body = await toPNGRegion(entry.doc, slice, 2);
    const { write: vfsWrite } = await import("../../vfs/index.js");
    await vfsWrite(target, { type: "image", creator: "burst", body });
  } catch (err) {
    console.error("[burst] slice export failed:", err);
  }
}

function applyStyleToSelection(entry: BurstEntry, style: unknown): void {
  const obj = selectedObj(entry);
  if (!obj) return;
  entry.history?.record();
  applyStyleModel(obj, style);
  renderAll(entry);
  scheduleSave(entry);
}

function drawPenPreview(entry: BurstEntry): void {
  const overlay = entry.overlay!;
  const doc = entry.doc;
  overlay.setAttribute("width", String(doc.width));
  overlay.setAttribute("height", String(doc.height));
  overlay.setAttribute("viewBox", `0 0 ${doc.width} ${doc.height}`);
  const pts = entry.pen!.points;
  const frag = document.createDocumentFragment();
  const line = (x1: number, y1: number, x2: number, y2: number, color: string) => {
    const l = document.createElementNS(SVGNS, "line");
    l.setAttribute("x1", String(x1));
    l.setAttribute("y1", String(y1));
    l.setAttribute("x2", String(x2));
    l.setAttribute("y2", String(y2));
    l.setAttribute("stroke", color);
    l.setAttribute("stroke-width", "1");
    return l;
  };
  if (pts.length) {
    const path = document.createElementNS(SVGNS, "path");
    path.setAttribute("d", pathData({ points: pts, closed: false }));
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "#1e90ff");
    path.setAttribute("stroke-width", "1");
    frag.appendChild(path);
    const lastPt = pts[pts.length - 1];
    const cursor = entry.pen!.cursor;
    if (cursor) frag.appendChild(line(lastPt.x, lastPt.y, cursor.x, cursor.y, "#9ec5ff"));
    for (const p of pts) {
      if (p.h2) frag.appendChild(line(p.x, p.y, p.h2[0], p.h2[1], "#1e90ff"));
      if (p.h1) frag.appendChild(line(p.x, p.y, p.h1[0], p.h1[1], "#1e90ff"));
      for (const h of [p.h1, p.h2]) {
        if (!h) continue;
        const c = document.createElementNS(SVGNS, "circle");
        c.setAttribute("cx", String(h[0]));
        c.setAttribute("cy", String(h[1]));
        c.setAttribute("r", "3");
        c.setAttribute("fill", "#1e90ff");
        frag.appendChild(c);
      }
    }
    for (const p of pts) {
      const m = document.createElementNS(SVGNS, "rect");
      m.setAttribute("x", String(p.x - 3));
      m.setAttribute("y", String(p.y - 3));
      m.setAttribute("width", "6");
      m.setAttribute("height", "6");
      m.setAttribute("fill", "#ffffff");
      m.setAttribute("stroke", "#1e90ff");
      frag.appendChild(m);
    }
  }
  overlay.replaceChildren(frag);
}

function statusText(entry: BurstEntry): string {
  if (entry.selectedIds.size > 1) return `${entry.selectedIds.size} objects selected`;
  const obj = selectedObj(entry);
  if (obj) {
    const b = bbox(obj);
    return `${obj.name}  ${Math.round(b.w)} × ${Math.round(b.h)}`;
  }
  return `${entry.doc.width} × ${entry.doc.height}`;
}

function selectObject(entry: BurstEntry, id: BurstId | null): void {
  setSelection(entry, id == null ? [] : [id]);
}

// ── Pointer coordinate mapping ────────────────────────────────────────
function docPoint(entry: BurstEntry, e: MouseEvent): { x: number; y: number } {
  const r = entry.canvas!.getBoundingClientRect();
  const sx = entry.doc.width / r.width;
  const sy = entry.doc.height / r.height;
  return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy };
}

function maybeSnap(entry: BurstEntry, v: number): number {
  return entry.snap ? snapPx(v) : v;
}

// ── Pointer interaction ───────────────────────────────────────────────
function onPointerDown(entry: BurstEntry, e: PointerEvent): void {
  if (e.button !== 0) return;
  activateWindow(entry.win);
  if (entry.readOnly) return; // peers follow the host's view, no editing
  const p = docPoint(entry, e);
  const target = e.target as HTMLElement | null;

  if (entry.tool === "select") {
    const obj = selectedObj(entry);
    if (target?.dataset?.rotate && obj && entry.selectedIds.size === 1) {
      entry.overlay!.setPointerCapture(e.pointerId);
      entry.history?.record();
      const b = bbox(obj);
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      entry.drag = {
        mode: "rotate",
        cx,
        cy,
        startRot: obj.rotation || 0,
        startAngle: (Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI,
      };
      return;
    }
    const handle = target?.dataset?.handle;
    if (handle && obj && entry.selectedIds.size === 1) {
      entry.overlay!.setPointerCapture(e.pointerId);
      entry.history?.record();
      entry.drag = { mode: "resize", handle, startBox: bbox(obj) as BurstBox, recorded: true };
      return;
    }
    const hit = topmostAt(entry.doc, p.x, p.y) as BurstObj | null;
    if (hit) {
      entry.overlay!.setPointerCapture(e.pointerId);
      if (e.shiftKey) {
        toggleSelection(entry, hit.id);
      } else if (!entry.selectedIds.has(hit.id)) {
        selectObject(entry, hit.id);
      }
      entry.drag = entry.selectedIds.has(hit.id)
        ? { mode: "move", startX: p.x, startY: p.y, recorded: false }
        : null;
    } else {
      entry.overlay!.setPointerCapture(e.pointerId);
      if (!e.shiftKey && entry.selectedIds.size) selectObject(entry, null);
      entry.drag = {
        mode: "marquee",
        originX: p.x,
        originY: p.y,
        add: e.shiftKey,
        base: new Set(entry.selectedIds),
      };
    }
    return;
  }

  if (entry.tool === "subselect") {
    const obj = selectedObj(entry);
    const anchorIdx = target?.dataset?.anchor;
    const hpt = target?.dataset?.hpt;
    if (obj?.kind === "path" && (anchorIdx != null || hpt != null)) {
      entry.overlay!.setPointerCapture(e.pointerId);
      entry.history?.record();
      entry.drag =
        hpt != null
          ? { mode: "handle", idx: Number(hpt.split(":")[0]), which: Number(hpt.split(":")[1]) }
          : { mode: "anchor", idx: Number(anchorIdx) };
      return;
    }
    const hit = topmostAt(entry.doc, p.x, p.y) as BurstObj | null;
    selectObject(entry, hit && hit.kind === "path" ? hit.id : null);
    entry.drag = null;
    return;
  }

  if (entry.tool === "slice") {
    entry.overlay!.setPointerCapture(e.pointerId);
    entry.drag = { mode: "slice", originX: snapPx(p.x), originY: snapPx(p.y), rect: null };
    return;
  }

  if (entry.tool === "pen") {
    entry.overlay!.setPointerCapture(e.pointerId);
    const pt = { x: maybeSnap(entry, p.x), y: maybeSnap(entry, p.y) };
    const pts = entry.pen?.points;
    if (pts && pts.length >= 3 && dist(pt, pts[0]) <= CLOSE_DIST) {
      finishPen(entry, true);
      return;
    }
    const anchor = { x: pt.x, y: pt.y };
    if (!entry.pen) entry.pen = { points: [anchor], cursor: pt };
    else pts!.push(anchor);
    entry.pen.activeIndex = entry.pen.points.length - 1;
    renderAll(entry);
    return;
  }

  if (entry.tool === "text") {
    const x = maybeSnap(entry, p.x);
    const y = maybeSnap(entry, p.y);
    entry.history?.record();
    const obj = createText(entry.doc, x, y, "") as BurstObj;
    addToActiveLayer(entry, obj);
    selOnly(entry, obj.id);
    openTextEditor(entry, obj, true);
    return;
  }

  entry.overlay!.setPointerCapture(e.pointerId);
  entry.drag = {
    mode: "create",
    originX: maybeSnap(entry, p.x),
    originY: maybeSnap(entry, p.y),
    created: false,
  };
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function finishPen(entry: BurstEntry, closed: boolean): void {
  const pen = entry.pen;
  entry.pen = null;
  if (!pen || pen.points.length < 2) {
    renderAll(entry);
    return;
  }
  entry.history?.record();
  const obj = createPath(entry.doc, pen.points, closed) as BurstObj;
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  setTool(entry, "select");
  scheduleSave(entry);
}

function beginShape(entry: BurstEntry, drag: Extract<DragState, { mode: "create" }>): BurstObj {
  entry.history?.record();
  const { originX: x, originY: y } = drag;
  let obj: BurstObj;
  if (entry.tool === "rect") obj = createRect(entry.doc, x, y, 0, 0) as BurstObj;
  else if (entry.tool === "ellipse") obj = createEllipse(entry.doc, x, y, 0, 0) as BurstObj;
  else obj = createLine(entry.doc, x, y, x, y) as BurstObj;
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  drag.created = true;
  return obj;
}

function onPointerMove(entry: BurstEntry, e: PointerEvent): void {
  const p = docPoint(entry, e);
  entry.view.setCoords(`${Math.round(p.x)}, ${Math.round(p.y)}`);
  if (entry.pen) {
    entry.pen.cursor = { x: maybeSnap(entry, p.x), y: maybeSnap(entry, p.y) };
    const ai = entry.pen.activeIndex;
    if (ai != null && e.buttons & 1) {
      const a = entry.pen.points[ai];
      a.h2 = [p.x, p.y];
      a.h1 = [2 * a.x - p.x, 2 * a.y - p.y];
    }
    drawPenPreview(entry);
    return;
  }
  const drag = entry.drag;
  if (!drag) return;

  if (drag.mode === "slice") {
    drag.rect = normalizeBox(drag.originX, drag.originY, snapPx(p.x), snapPx(p.y)) as BurstBox;
    entry.marquee = drag.rect;
    renderCanvasOnly(entry);
    return;
  }

  if (drag.mode === "marquee") {
    const rect = normalizeBox(drag.originX, drag.originY, p.x, p.y) as BurstBox;
    entry.marquee = rect;
    const inside = (objectsInRect(entry.doc, rect) as BurstObj[]).map((o) => o.id);
    const ids = drag.add ? new Set([...drag.base, ...inside]) : new Set(inside);
    entry.selectedIds = ids;
    entry.selectedId = ids.size ? [...ids][ids.size - 1] : null;
    renderCanvasOnly(entry);
    return;
  }

  if (drag.mode === "create" && !drag.created) beginShape(entry, drag);
  const obj = selectedObj(entry);
  if (!obj) return;

  if (drag.mode === "move") {
    if (!drag.recorded) {
      entry.history?.record();
      drag.recorded = true;
    }
    let dx = p.x - drag.startX;
    let dy = p.y - drag.startY;
    if (entry.snap) {
      dx = snapPx(obj.x + dx) - obj.x;
      dy = snapPx(obj.y + dy) - obj.y;
    }
    for (const o of selectedObjs(entry)) moveObj(o, dx, dy);
    drag.startX += dx;
    drag.startY += dy;
  } else if (drag.mode === "create") {
    const x = maybeSnap(entry, p.x);
    const y = maybeSnap(entry, p.y);
    if (obj.kind === "line") {
      obj.x2 = x;
      obj.y2 = y;
    } else {
      const box = normalizeBox(drag.originX, drag.originY, x, y) as BurstBox;
      obj.x = box.x;
      obj.y = box.y;
      obj.w = box.w;
      obj.h = box.h;
    }
  } else if (drag.mode === "resize") {
    applyResize(entry, obj, drag, p);
  } else if (drag.mode === "rotate") {
    const ang = (Math.atan2(p.y - drag.cy, p.x - drag.cx) * 180) / Math.PI;
    let rot = drag.startRot + (ang - drag.startAngle);
    if (entry.snap || e.shiftKey) rot = Math.round(rot / 15) * 15;
    obj.rotation = ((rot % 360) + 360) % 360;
  } else if (drag.mode === "anchor" && obj.kind === "path") {
    const a = obj.points![drag.idx];
    const nx = maybeSnap(entry, p.x);
    const ny = maybeSnap(entry, p.y);
    const dx = nx - a.x;
    const dy = ny - a.y;
    a.x = nx;
    a.y = ny;
    if (a.h1) {
      a.h1[0] += dx;
      a.h1[1] += dy;
    }
    if (a.h2) {
      a.h2[0] += dx;
      a.h2[1] += dy;
    }
    syncPathBox(obj);
  } else if (drag.mode === "handle" && obj.kind === "path") {
    const a = obj.points![drag.idx];
    const key: "h1" | "h2" = drag.which === 1 ? "h1" : "h2";
    const other: "h1" | "h2" = drag.which === 1 ? "h2" : "h1";
    a[key] = [p.x, p.y];
    if (a[other] && !e.altKey) a[other] = [2 * a.x - p.x, 2 * a.y - p.y];
    syncPathBox(obj);
  }
  renderAll(entry);
}

function applyResize(
  entry: BurstEntry,
  obj: BurstObj,
  drag: Extract<DragState, { mode: "resize" }>,
  p: { x: number; y: number },
): void {
  const b = { ...drag.startBox };
  let x1 = b.x;
  let y1 = b.y;
  let x2 = b.x + b.w;
  let y2 = b.y + b.h;
  const px = maybeSnap(entry, p.x);
  const py = maybeSnap(entry, p.y);
  const h = drag.handle;
  if (h.includes("w")) x1 = px;
  if (h.includes("e")) x2 = px;
  if (h.includes("n")) y1 = py;
  if (h.includes("s")) y2 = py;
  const box = normalizeBox(x1, y1, x2, y2) as BurstBox;
  if (box.w < MIN_SIZE) box.w = MIN_SIZE;
  if (box.h < MIN_SIZE) box.h = MIN_SIZE;
  setBox(obj, box);
}

function onPointerUp(entry: BurstEntry, e: PointerEvent): void {
  if (entry.pen && entry.pen.activeIndex != null) {
    entry.pen.activeIndex = null;
    entry.overlay!.releasePointerCapture?.(e.pointerId);
    drawPenPreview(entry);
    return;
  }
  if (!entry.drag) return;
  entry.overlay!.releasePointerCapture?.(e.pointerId);
  const drag = entry.drag;
  entry.drag = null;

  if (drag.mode === "marquee") {
    entry.marquee = null;
    renderAll(entry);
    return;
  }

  if (drag.mode === "slice") {
    entry.marquee = null;
    if (drag.rect && drag.rect.w >= MIN_SIZE && drag.rect.h >= MIN_SIZE) {
      entry.history?.record();
      addSlice(entry.doc, drag.rect);
      scheduleSave(entry);
    }
    setTool(entry, "select");
    renderAll(entry);
    return;
  }

  if (drag.mode === "anchor" || drag.mode === "handle") {
    renderAll(entry);
    scheduleSave(entry);
    return;
  }

  if (drag.mode === "create" && !drag.created) {
    renderAll(entry);
    return;
  }

  const obj = selectedObj(entry);
  if (drag.mode === "create" && obj) {
    setTool(entry, "select");
  }
  if (obj && entry.snap) setBox(obj, snapBox(bbox(obj)) as BurstBox);
  renderAll(entry);
  scheduleSave(entry);
}

// ── Text editing ──────────────────────────────────────────────────────
function openTextEditor(entry: BurstEntry, obj: BurstObj, isNew: boolean): void {
  if (entry.editing) commitText(entry);
  const stage = entry.stage!;
  const ta = document.createElement("textarea");
  ta.className = "burst-text-edit";
  ta.value = obj.text || "";
  ta.style.left = obj.x + "px";
  ta.style.top = obj.y + "px";
  ta.style.fontFamily = obj.font || "";
  ta.style.fontSize = obj.size + "px";
  ta.style.lineHeight = String(obj.lineHeight);
  ta.style.color = obj.fill?.color || "#000";
  const autosize = () => {
    ta.style.width = "auto";
    ta.style.height = "auto";
    ta.style.width = Math.max(40, ta.scrollWidth + 4) + "px";
    ta.style.height = Math.max(obj.size || 0, ta.scrollHeight) + "px";
  };
  ta.addEventListener("input", autosize);
  ta.addEventListener("keydown", (ev: KeyboardEvent) => {
    ev.stopPropagation();
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      commitText(entry);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      commitText(entry);
    }
  });
  entry.editing = { obj, textarea: ta, isNew };
  stage.appendChild(ta);
  autosize();
  requestAnimationFrame(() => {
    ta.focus();
    ta.select();
    ta.addEventListener("blur", () => commitText(entry));
  });
}

function commitText(entry: BurstEntry): void {
  const ed = entry.editing;
  if (!ed) return;
  entry.editing = null;
  const text = ed.textarea.value;
  ed.textarea.remove();
  if (!text.trim()) {
    removeById(entry.doc, ed.obj.id);
    entry.selectedIds.delete(ed.obj.id);
    if (entry.selectedId === ed.obj.id) entry.selectedId = null;
    renderAll(entry);
    if (ed.isNew) setTool(entry, "select");
    return;
  }
  ed.obj.text = text;
  renderAll(entry);
  const node = entry.canvas!.querySelector(`[data-id="${ed.obj.id}"]`) as SVGGraphicsElement | null;
  if (node && node.getBBox) {
    try {
      const b = node.getBBox();
      ed.obj.x = b.x;
      ed.obj.y = b.y;
      ed.obj.w = b.width;
      ed.obj.h = b.height;
    } catch {
      /* getBBox can throw on a detached node — ignore, keep the model box */
    }
  }
  if (ed.isNew) setTool(entry, "select");
  renderAll(entry);
  scheduleSave(entry);
}

// ── Image placement ───────────────────────────────────────────────────
async function placeImage(entry: BurstEntry): Promise<void> {
  const path = await pickPath({ title: "Place Image", mode: "file", startPath: "/Home" });
  if (!path) return;
  let dataUrl;
  try {
    const blob = await readBlob(path);
    dataUrl = await blobToDataURL(blob);
  } catch (err) {
    console.error("[burst] image read failed:", err);
    return;
  }
  const dims = await imageSize(dataUrl).catch(() => ({ w: 100, h: 100 }));
  let w = dims.w;
  let h = dims.h;
  const maxW = entry.doc.width * 0.9;
  const maxH = entry.doc.height * 0.9;
  const scale = Math.min(1, maxW / w, maxH / h);
  w = Math.round(w * scale);
  h = Math.round(h * scale);
  entry.history?.record();
  const obj = createBitmap(entry.doc, 10, 10, w, h, dataUrl) as BurstObj;
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  setTool(entry, "select");
  scheduleSave(entry);
}

function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as string);
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

function imageSize(src: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 100, h: img.naturalHeight || 100 });
    img.onerror = reject;
    img.src = src;
  });
}

// ── Persistence ───────────────────────────────────────────────────────
async function loadDoc(entry: BurstEntry): Promise<void> {
  let body = "";
  try {
    const rec = await readById(entry.id!);
    body = rec.body || "";
  } catch {
    body = "";
  }
  entry.doc = (body ? parse(body) : newDoc()) as BurstDoc;
}

function flushSave(entry: BurstEntry): Promise<unknown> | void {
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (entry.symbolEdit) return;
  if (!entry.doc || !entry.path) return;
  if (!isWritablePath(entry.path)) return;
  const body = serialize(entry.doc);
  return writeById(entry.id!, { type: "burst", creator: "burst", body }).catch((err: unknown) => {
    console.error("[burst] save failed:", err);
  });
}

function scheduleSave(entry: BurstEntry): void {
  if (entry.symbolEdit) return;
  if (entry.share && !entry.readOnly) entry.shareMod?.broadcastDoc?.(entry);
  if (entry.isPeer) return;
  markDocumentEdited(entry.win);
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

// ── UI plumbing ───────────────────────────────────────────────────────
function setTool(entry: BurstEntry, tool: string): void {
  if (entry.pen && tool !== "pen") finishPen(entry, false);
  if (entry.editing) commitText(entry);
  entry.tool = tool;
  entry.view.setActiveTool(tool);
  entry.stage!.classList.toggle("tool-draw", tool !== "select" && tool !== "subselect");
  renderAll(entry);
}

function deleteSelection(entry: BurstEntry): void {
  if (!entry.selectedIds.size) return;
  entry.history?.record();
  for (const id of entry.selectedIds) removeById(entry.doc, id);
  selOnly(entry, null);
  renderAll(entry);
  scheduleSave(entry);
}

function reorderSelection(entry: BurstEntry, where: string): void {
  if (!entry.selectedIds.size) return;
  entry.history?.record();
  for (const id of entry.selectedIds) reorder(entry.doc, id, where);
  renderAll(entry);
  scheduleSave(entry);
}

function nudgeSelection(entry: BurstEntry, dx: number, dy: number): void {
  if (!entry.selectedIds.size || (!dx && !dy)) return;
  const now = Date.now();
  if (!entry._nudgeAt || now - entry._nudgeAt > 400) entry.history?.record();
  entry._nudgeAt = now;
  for (const o of selectedObjs(entry)) moveObj(o, dx, dy);
  renderAll(entry);
  scheduleSave(entry);
}

function addToActiveLayer(entry: BurstEntry, obj: BurstObj): void {
  let idx = layerIndex(entry.doc, entry.activeLayerId);
  if (idx < 0) idx = entry.doc.layers.length - 1;
  addObject(entry.doc, obj, idx);
}

function addLayerAction(entry: BurstEntry): void {
  if (entry.readOnly) return;
  entry.history?.record();
  const layer = addLayer(entry.doc) as BurstLayer;
  entry.activeLayerId = layer.id;
  renderAll(entry);
  scheduleSave(entry);
}

function deleteLayerAction(entry: BurstEntry): void {
  if (entry.readOnly || entry.doc.layers.length <= 1) return;
  entry.history?.record();
  const layer = entry.doc.layers.find((l) => l.id === entry.activeLayerId);
  if (layer) for (const o of layer.objects) entry.selectedIds.delete(o.id);
  removeLayer(entry.doc, entry.activeLayerId);
  entry.activeLayerId = entry.doc.layers[entry.doc.layers.length - 1].id;
  if (entry.selectedId != null && !findById(entry.doc, entry.selectedId)) entry.selectedId = null;
  renderAll(entry);
  scheduleSave(entry);
}

function toggleLayerFlag(entry: BurstEntry, layerId: BurstId, flag: "visible" | "locked"): void {
  if (entry.readOnly) return;
  const layer = entry.doc.layers.find((l) => l.id === layerId);
  if (!layer) return;
  entry.history?.record();
  layer[flag] = !layer[flag];
  renderAll(entry);
  scheduleSave(entry);
}

async function booleanSelection(entry: BurstEntry, op: string): Promise<void> {
  if (entry.readOnly) return;
  const ordered = orderedSelection(entry);
  if (ordered.length < 2) return;
  const { canBoolean, booleanOp } = await import("./boolean.js");
  if (!ordered.every(canBoolean)) return;
  const result = booleanOp(entry.doc, ordered, op) as BurstObj | null;
  if (!result) return;
  entry.history?.record();
  for (const o of ordered) removeById(entry.doc, o.id);
  addToActiveLayer(entry, result);
  selOnly(entry, result.id);
  renderAll(entry);
  scheduleSave(entry);
}

// ── Symbols ───────────────────────────────────────────────────────────
function createSymbolAction(entry: BurstEntry): void {
  if (entry.readOnly) return;
  const ordered = orderedSelection(entry);
  if (!ordered.length) return;
  entry.history?.record();
  const res = createSymbolFromSelection(entry.doc, ordered) as { instance: BurstObj } | null;
  if (!res) return;
  for (const o of ordered) removeById(entry.doc, o.id);
  addToActiveLayer(entry, res.instance);
  selOnly(entry, res.instance.id);
  renderAll(entry);
  scheduleSave(entry);
}

function placeInstanceAction(entry: BurstEntry, symbolId: BurstId): void {
  if (entry.readOnly) return;
  const sym = findSymbol(entry.doc, symbolId) as BurstSymbol | null;
  if (!sym) return;
  entry.history?.record();
  const inst = createInstance(entry.doc, symbolId, 10, 10, sym.w, sym.h) as BurstObj;
  inst.name = sym.name;
  addToActiveLayer(entry, inst);
  selOnly(entry, inst.id);
  renderAll(entry);
  scheduleSave(entry);
}

function deleteSymbolAction(entry: BurstEntry, symbolId: BurstId): void {
  if (entry.readOnly) return;
  entry.history?.record();
  entry.doc.symbols = (entry.doc.symbols || []).filter((s) => s.id !== symbolId);
  renderAll(entry);
  scheduleSave(entry);
}

function enterSymbolEdit(entry: BurstEntry, instance: BurstObj): void {
  if (entry.readOnly || entry.symbolEdit) return;
  const symbol = findSymbol(entry.doc, instance.symbolId) as BurstSymbol | null;
  if (!symbol) return;
  entry.history?.record();
  entry.symbolEdit = {
    symbol,
    mainDoc: entry.doc,
    mainHistory: entry.history!,
    mainActiveLayerId: entry.activeLayerId,
  };
  const sdoc = newDoc(Math.max(1, symbol.w), Math.max(1, symbol.h)) as BurstDoc;
  sdoc.bg = null;
  sdoc.layers = [
    {
      id: -1,
      name: symbol.name,
      visible: true,
      locked: false,
      objects: structuredClone(symbol.children),
    },
  ];
  sdoc.styles = entry.doc.styles;
  sdoc.symbols = entry.doc.symbols;
  sdoc.nextId = entry.doc.nextId;
  entry.doc = sdoc;
  entry.activeLayerId = -1;
  entry.selectedIds = new Set();
  entry.selectedId = null;
  entry.history = createHistory({
    snapshot: () => serialize(entry.doc),
    restore: (s: string) => {
      entry.doc = parse(s) as BurstDoc;
      entry.doc.symbols = entry.symbolEdit!.mainDoc.symbols;
      entry.selectedIds = new Set();
      entry.selectedId = null;
      renderAll(entry);
    },
    max: UNDO_LIMIT,
  });
  entry.win._history = entry.history;
  entry.view.setEditBanner(symbol.name);
  renderAll(entry);
}

function exitSymbolEdit(entry: BurstEntry): void {
  const se = entry.symbolEdit;
  if (!se) return;
  se.symbol.children = entry.doc.layers[0].objects;
  syncSymbolBox(se.symbol);
  se.mainDoc.nextId = Math.max(se.mainDoc.nextId, entry.doc.nextId);
  entry.doc = se.mainDoc;
  entry.history = se.mainHistory;
  entry.win._history = entry.history;
  entry.activeLayerId = se.mainActiveLayerId;
  entry.symbolEdit = null;
  entry.selectedIds = new Set();
  entry.selectedId = null;
  entry.view.setEditBanner(null);
  renderAll(entry);
  scheduleSave(entry);
}

function orderedSelection(entry: BurstEntry): BurstObj[] {
  const out: BurstObj[] = [];
  for (const layer of entry.doc.layers) {
    for (const o of layer.objects) if (entry.selectedIds.has(o.id)) out.push(o);
  }
  return out;
}

function groupSelection(entry: BurstEntry): void {
  const objs = selectedObjs(entry);
  if (objs.length < 2) return;
  entry.history?.record();
  const group = groupObjects(entry.doc, objs) as BurstObj | null;
  if (!group) return;
  selOnly(entry, group.id);
  renderAll(entry);
  scheduleSave(entry);
}

function ungroupSelection(entry: BurstEntry): void {
  const groups = selectedObjs(entry).filter((o) => o.kind === "group");
  if (!groups.length) return;
  entry.history?.record();
  const childIds: BurstId[] = [];
  for (const gr of groups) childIds.push(...(ungroupObject(entry.doc, gr.id) as BurstId[]));
  setSelection(entry, childIds);
  scheduleSave(entry);
}

function onKey(entry: BurstEntry, e: KeyboardEvent): boolean {
  if (isTextInput(e)) return false;
  if (entry.symbolEdit && e.key === "Escape") {
    exitSymbolEdit(entry);
    return true;
  }
  if (entry.readOnly) return false;
  if (e.metaKey || e.ctrlKey) {
    if (historyKeydown(entry.history!, e)) return true;
    const k = e.key.toLowerCase();
    if (k === "]") {
      reorderSelection(entry, e.shiftKey ? "front" : "up");
      return true;
    }
    if (k === "[") {
      reorderSelection(entry, e.shiftKey ? "back" : "down");
      return true;
    }
    if (k === "a") {
      const ids: BurstId[] = [];
      for (const layer of entry.doc.layers) {
        if (!layer.visible || layer.locked) continue;
        for (const o of layer.objects) ids.push(o.id);
      }
      setSelection(entry, ids);
      return true;
    }
    if (k === "g") {
      if (e.shiftKey) ungroupSelection(entry);
      else groupSelection(entry);
      return true;
    }
    return false;
  }
  if (e.altKey) return false;
  if (e.key.startsWith("Arrow") && entry.selectedIds.size) {
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    nudgeSelection(entry, dx, dy);
    return true;
  }
  if (entry.pen) {
    if (e.key === "Enter") {
      finishPen(entry, false);
      return true;
    }
    if (e.key === "Escape") {
      entry.pen = null;
      renderAll(entry);
      return true;
    }
  }
  switch (e.key) {
    case "Delete":
    case "Backspace":
      deleteSelection(entry);
      return true;
    case "Escape":
      if (entry.selectedIds.size) {
        selectObject(entry, null);
        return true;
      }
      return false;
    case "v":
    case "V":
      setTool(entry, "select");
      return true;
    case "r":
    case "R":
      setTool(entry, "rect");
      return true;
    case "o":
    case "O":
      setTool(entry, "ellipse");
      return true;
    case "l":
    case "L":
      setTool(entry, "line");
      return true;
    case "p":
    case "P":
      setTool(entry, "pen");
      return true;
    case "a":
    case "A":
      setTool(entry, "subselect");
      return true;
    case "t":
    case "T":
      setTool(entry, "text");
      return true;
  }
  return false;
}
