// Burst's DOM-free document controller. The application owns its document,
// history, VFS, tools, and model mutations. Its VectorCanvas receives a closed
// SVG scene and returns semantic pointer/text events; native SVG nodes, pointer
// capture, measurement, and the floating textarea remain renderer-private.

import { nextFrame } from "../../sdk/gui/environment.ts";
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
  objectStepName,
  objectsStepName,
  reorderStepName,
} from "./model.ts";
import { serialize, parse } from "./serialize.ts";
import { renderDoc, drawSelection, drawPathEdit, pathGeometry, sceneColor } from "./render.ts";
import { Color } from "../../sdk/std/color.ts";
import { createVectorSurface, type VectorSurfaceBuilder } from "./vector-surface.ts";
import { createPanelsView, type BurstPanelsCallbacks, type BurstPanelsHandle } from "./panels.ts";
import type {
  BurstBox,
  BurstDoc,
  BurstEffect,
  BurstFill,
  BurstId,
  BurstLayer,
  BurstObj,
  BurstPathPoint,
  BurstSlice,
  BurstStroke,
  BurstStyle,
  BurstSymbol,
} from "./burst-types.ts";
import type { VectorCanvasNode } from "../../sdk/platform/renderer/vector-canvas-contract.ts";
import {
  type Box,
  type VectorCanvas,
  type VectorCanvasDoubleClick,
  type VectorCanvasPointerSample,
  type VectorCanvasTextEdit,
  type WindowKeySample,
} from "../../sdk/gui/toolkit.ts";
import { measureImage } from "../../sdk/platform/canvas.ts";
import { createHistory, type HistoryLabel } from "../../sdk/lib/history.ts";
import { markDocumentEdited, type DocWin } from "../../sdk/system/documents.ts";
import { readById, readBlob, writeById, isWritablePath } from "../../sdk/system/files.ts";
import { promptDialog, openFileDialog, saveFileDialog } from "../../sdk/system/dialog.ts";
import type { BurstViewHandle } from "./view.ts";
import { createWindowInstanceKey } from "../../sdk/system/windows/internal/window-instance.ts";
import { setWindowHistory } from "../../sdk/system/windows/internal/window-policy-state.ts";

export type {
  BurstBox,
  BurstDoc,
  BurstEffect,
  BurstFill,
  BurstId,
  BurstLayer,
  BurstObj,
  BurstPathPoint,
  BurstSlice,
  BurstStroke,
  BurstStyle,
  BurstSymbol,
};

const CLOSE_DIST = 8; // px from the first anchor that closes a pen path
const SAVE_DEBOUNCE_MS = 600;
const UNDO_LIMIT = 40;

// History panel names for a new shape, with the tool's own glyph.
const SHAPE_STEPS: Record<string, HistoryLabel> = {
  rect: { label: "New Rectangle", icon: "square" },
  ellipse: { label: "New Ellipse", icon: "circle" },
  line: { label: "New Line", icon: "minus" },
};
const MIN_SIZE = 2;

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${index} is out of range`);
  return value;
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
// The yore-window handle as Burst uses it (methods/state are stamped by
// app-mount / index.ts and are deliberately local to window-shaped values).
export interface BurstWin extends DocWin {}

// The shared mutable per-window record. share.js reads .share/.serializeDoc/.win.
export interface BurstEntry {
  win: BurstWin;
  view: BurstViewHandle;
  driver: BurstDriver | null;
  path: string | null;
  id: string | null;
  doc: BurstDoc;
  panels: BurstPanelsHandle | null;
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
  editing: { obj: BurstObj; isNew: boolean } | null;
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

export const burstWindowInstanceKey = createWindowInstanceKey<BurstEntry>("burst");

export interface BurstDriver {
  ready: Promise<void>;
  pickTool(tool: string): void;
  toggleSnap(): void;
  placeImage(): void;
  exitSymbolEdit(): void;
  deleteSelection(): void;
  groupSelection(): void;
  ungroupSelection(): void;
  reorderSelection(where: "up" | "down" | "front" | "back"): void;
  selectAll(): void;
  undo(): void;
  redo(): void;
  /** An Artboard handle drag proposing a new document size. */
  resizeDoc(change: {
    width: number;
    height: number;
    phase: "preview" | "commit" | "cancel";
  }): void;
  flushSave(): void;
  getHistory(): ReturnType<typeof createHistory> | null;
  revertApply(): Promise<void>;
  applyRemoteDoc(docStr: string): void;
  getDoc(): BurstDoc;
}

export function createBurstDriver(
  hosts: { canvas: VectorCanvas; props: Box; layers: Box; layerTools: Box },
  entry: BurstEntry,
): BurstDriver {
  const panelsView = createPanelsView(panelCallbacks(entry));
  hosts.props.child(panelsView.props);
  hosts.layers.child(panelsView.layers);
  hosts.layerTools.child(panelsView.layerTools);
  entry.panels = panelsView;
  entry.serializeDoc = () => serialize(entry.doc);
  hosts.canvas
    .onVectorPointer((sample) => onCanvasPointer(entry, sample))
    .onVectorDoubleClick((click) => onDoubleClick(entry, click))
    .onTextEdit((edit) => onTextEdit(entry, edit));

  entry.win.onKey((e) => {
    if (onKey(entry, e)) e.consume();
  });

  const ready = (async () => {
    await loadDoc(entry);
    entry.activeLayerId = requiredAt(
      entry.doc.layers,
      entry.doc.layers.length - 1,
      "Burst layer",
    ).id;
    entry.history = createHistory({
      snapshot: () => serialize(entry.doc),
      restore: (state: string) => {
        entry.doc = parse(state) as BurstDoc;
        const live = [...entry.selectedIds].filter((id) => findById(entry.doc, id));
        entry.selectedIds = new Set(live);
        entry.selectedId = live.at(-1) ?? null;
        renderAll(entry);
        scheduleSave(entry);
      },
      max: UNDO_LIMIT,
      enabled: () => !entry.readOnly,
    });
    setWindowHistory(entry.win, entry.history);
    setTool(entry, "select");
    renderAll(entry);
  })();
  entry.ready = ready;

  const driver: BurstDriver = {
    ready,
    pickTool(tool) {
      entry.win.activate();
      setTool(entry, tool);
    },
    toggleSnap() {
      entry.snap = !entry.snap;
      entry.view.setSnap(entry.snap);
    },
    placeImage() {
      entry.win.activate();
      placeImage(entry);
    },
    exitSymbolEdit() {
      exitSymbolEdit(entry);
    },
    deleteSelection() {
      if (!entry.readOnly) deleteSelection(entry);
    },
    groupSelection() {
      if (!entry.readOnly) groupSelection(entry);
    },
    ungroupSelection() {
      if (!entry.readOnly) ungroupSelection(entry);
    },
    reorderSelection(where) {
      if (!entry.readOnly) reorderSelection(entry, where);
    },
    selectAll() {
      if (!entry.readOnly) selectAll(entry);
    },
    undo() {
      if (!entry.readOnly) entry.history?.undo();
    },
    redo() {
      if (!entry.readOnly) entry.history?.redo();
    },
    resizeDoc({ width, height, phase }) {
      // The outline previews; the status bar reads the proposal out (Brush's
      // habit). A commit is one undo step, anchored top-left: objects keep
      // their document coordinates, so nothing on the canvas moves.
      if (phase !== "commit") {
        entry.view.setCoords(phase === "preview" ? `${width} × ${height}` : "");
        return;
      }
      entry.view.setCoords("");
      if (entry.readOnly || (width === entry.doc.width && height === entry.doc.height)) return;
      panelCallbacks(entry).commitDoc((doc) => {
        doc.width = width;
        doc.height = height;
      }, `Resize Document → ${width} × ${height}`);
    },
    flushSave() {
      return flushSave(entry);
    },
    getHistory() {
      return entry.history;
    },
    // The shared chrome records the restore as one named step before this
    // runs (document-window.ts restoreDocumentVersion).
    async revertApply() {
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
function panelCallbacks(entry: BurstEntry): BurstPanelsCallbacks {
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
    beginEdit: (label) => !entry.readOnly && entry.history?.record(label),
    preview: () => renderCanvasOnly(entry),
    endEdit: () => !entry.readOnly && scheduleSave(entry),
    commit: (fn: (obj: BurstObj) => void, label?: HistoryLabel) => {
      const obj = selectedObj(entry);
      if (!obj || entry.readOnly) return;
      entry.history?.record(label);
      fn(obj);
      renderAll(entry);
      scheduleSave(entry);
    },
    commitDoc: (fn: (doc: BurstDoc) => void, label?: HistoryLabel) => {
      if (entry.readOnly) return;
      entry.history?.record(label);
      fn(entry.doc);
      renderAll(entry);
      scheduleSave(entry);
    },
    commitMany: (fn: (objs: BurstObj[], doc: BurstDoc) => void, label?: HistoryLabel) => {
      const objs = selectedObjs(entry);
      if (!objs.length || entry.readOnly) return;
      entry.history?.record(label);
      fn(objs, entry.doc);
      renderAll(entry);
      scheduleSave(entry);
    },
    saveStyle: () => saveStyleFromSelection(entry),
    applyStyle: (style: BurstStyle) => applyStyleToSelection(entry, style),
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
      entry.history?.record("Delete Slice");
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
  entry.selectedId = ids.at(-1) ?? null;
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
  entry.selectedId = ids.has(id) ? id : (Array.from(ids).at(-1) ?? null);
  renderAll(entry);
}

function renderAll(entry: BurstEntry): void {
  renderCanvasOnly(entry);
  entry.panels!.renderProps(selectedObjs(entry), entry.doc);
  entry.panels!.renderLayers(entry.doc, entry.selectedId, entry.activeLayerId);
  entry.view.setStatus(statusText(entry));
}

function renderCanvasOnly(entry: BurstEntry): void {
  entry.view.setDocSize(entry.doc.width, entry.doc.height);
  entry.view.setDocResizable(!entry.readOnly);
  entry.view.setEditable(!entry.readOnly);
  entry.view.setHistoryState(!!entry.history?.canUndo(), !!entry.history?.canRedo());
  const surface = createVectorSurface();
  renderDoc(surface, entry.doc);
  if (entry.pen) {
    drawPenPreview(entry, surface);
  } else if (entry.tool === "subselect") {
    const obj = selectedObj(entry);
    if (obj?.kind === "path") {
      drawPathEdit(surface, entry.doc, obj, 1);
    } else {
      drawSelection(surface, entry.doc, [], null, 1, entry.doc.slices);
    }
  } else {
    const objs = entry.tool === "select" ? selectedObjs(entry) : [];
    drawSelection(surface, entry.doc, objs, entry.marquee, 1, entry.doc.slices);
  }
  const editing = entry.editing;
  entry.view.canvas.scene(
    surface.state({
      cursor: entry.tool === "select" || entry.tool === "subselect" ? "default" : "crosshair",
      ...(editing
        ? {
            textEditor: {
              key: String(editing.obj.id),
              value: editing.obj.text ?? "",
              x: editing.obj.x,
              y: editing.obj.y,
              width: Math.max(40, editing.obj.w),
              height: Math.max(editing.obj.size ?? 0, editing.obj.h),
              fontFamily: editing.obj.font,
              fontSize: editing.obj.size,
              lineHeight: editing.obj.lineHeight,
              color: sceneColor(
                (editing.obj.fill?.type === "solid" ? editing.obj.fill.color : null) ?? "#000",
              ),
            },
          }
        : {}),
    }),
  );
}

function saveStyleFromSelection(entry: BurstEntry): void {
  const obj = selectedObj(entry);
  if (!obj) return;
  // The style-name prompt is about the drawing in THIS window — a sheet.
  promptDialog("Style name:", {
    parent: entry.win,
    title: "Save Style",
    defaultValue: obj.styleRef || "",
  }).then((name: string | null) => {
    if (!name) return;
    entry.history?.record(`Save Style “${name}”`);
    addStyle(entry.doc, styleFromObject(name, obj));
    obj.styleRef = name;
    renderAll(entry);
    scheduleSave(entry);
  });
}

async function exportSlice(entry: BurstEntry, slice: BurstSlice): Promise<void> {
  const target = await saveFileDialog({
    name: `${slice.name}.png`,
    folder: "/Home/Documents",
    title: `Export ${slice.name}`,
    okLabel: "Export",
  });
  if (!target) return;
  try {
    const bytes = await entry.view.canvas.exportPng({
      scale: 2,
      region: { x: slice.x, y: slice.y, width: slice.w, height: slice.h },
    });
    const { write: vfsWrite } = await import("../../sdk/system/files.ts");
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: "image/png" });
    await vfsWrite(target, {
      type: "image",
      creator: "burst",
      blob,
      mime: "image/png",
      size: blob.size,
    });
  } catch (err) {
    console.error("[burst] slice export failed:", err);
  }
}

function applyStyleToSelection(entry: BurstEntry, style: BurstStyle): void {
  const obj = selectedObj(entry);
  if (!obj) return;
  entry.history?.record(`Apply Style “${style.name}”`);
  applyStyleModel(obj, style);
  renderAll(entry);
  scheduleSave(entry);
}

function drawPenPreview(entry: BurstEntry, surface: VectorSurfaceBuilder): void {
  const doc = entry.doc;
  const pts = entry.pen!.points;
  const nodes: VectorCanvasNode[] = [];
  const line = (x1: number, y1: number, x2: number, y2: number, color: Color) => ({
    kind: "line" as const,
    x1,
    y1,
    x2,
    y2,
    stroke: { color, width: 1 },
  });
  if (pts.length) {
    const path = {
      ...pathGeometry({ points: pts, closed: false }),
      paint: { type: "none" as const },
      stroke: { color: Color.hex("#1e90ff"), width: 1 },
    } as VectorCanvasNode;
    nodes.push(path);
    const lastPt = requiredAt(pts, pts.length - 1, "Burst pen point");
    const cursor = entry.pen!.cursor;
    if (cursor) nodes.push(line(lastPt.x, lastPt.y, cursor.x, cursor.y, Color.hex("#9ec5ff")));
    for (const p of pts) {
      if (p.h2) nodes.push(line(p.x, p.y, p.h2[0], p.h2[1], Color.hex("#1e90ff")));
      if (p.h1) nodes.push(line(p.x, p.y, p.h1[0], p.h1[1], Color.hex("#1e90ff")));
      for (const h of [p.h1, p.h2]) {
        if (!h) continue;
        nodes.push({
          kind: "ellipse",
          cx: h[0],
          cy: h[1],
          radiusX: 3,
          radiusY: 3,
          paint: { type: "solid", color: Color.hex("#1e90ff") },
        });
      }
    }
    for (const p of pts) {
      nodes.push({
        kind: "rectangle",
        x: p.x - 3,
        y: p.y - 3,
        width: 6,
        height: 6,
        paint: { type: "solid", color: Color.hex("#ffffff") },
        stroke: { color: Color.hex("#1e90ff"), width: 1 },
      });
    }
  }
  surface.setOverlay(nodes, doc.width, doc.height);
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

function onCanvasPointer(entry: BurstEntry, sample: VectorCanvasPointerSample): void {
  if (sample.phase === "down") onPointerDown(entry, sample);
  else if (sample.phase === "move") onPointerMove(entry, sample);
  else onPointerUp(entry);
}

function onDoubleClick(entry: BurstEntry, click: VectorCanvasDoubleClick): void {
  if (entry.tool !== "select") return;
  const hit = topmostAt(entry.doc, click.x, click.y) as BurstObj | null;
  if (hit?.kind === "text") {
    selOnly(entry, hit.id);
    entry.history?.record(`Edit ${objectStepName(hit)}`);
    openTextEditor(entry, hit, false);
  } else if (hit?.kind === "instance") {
    enterSymbolEdit(entry, hit);
  }
}

function onTextEdit(entry: BurstEntry, edit: VectorCanvasTextEdit): void {
  if (String(entry.editing?.obj.id) !== edit.key) return;
  commitText(entry, edit.text);
}

function maybeSnap(entry: BurstEntry, v: number): number {
  return entry.snap ? snapPx(v) : v;
}

// ── Pointer interaction ───────────────────────────────────────────────
function onPointerDown(entry: BurstEntry, e: VectorCanvasPointerSample): void {
  if (e.button !== 0) return;
  entry.win.activate();
  if (entry.readOnly) return; // peers follow the host's view, no editing
  const p = e;

  if (entry.tool === "select") {
    const obj = selectedObj(entry);
    if (e.hit?.kind === "rotate" && obj && entry.selectedIds.size === 1) {
      entry.history?.record(`Rotate ${objectStepName(obj)}`);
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
    const handle = e.hit?.kind === "handle" ? e.hit.key : null;
    if (handle && obj && entry.selectedIds.size === 1) {
      entry.history?.record(`Resize ${objectStepName(obj)}`);
      entry.drag = { mode: "resize", handle, startBox: bbox(obj) as BurstBox, recorded: true };
      return;
    }
    const hit = topmostAt(entry.doc, p.x, p.y) as BurstObj | null;
    if (hit) {
      if (e.modifiers.shift) {
        toggleSelection(entry, hit.id);
      } else if (!entry.selectedIds.has(hit.id)) {
        selectObject(entry, hit.id);
      }
      entry.drag = entry.selectedIds.has(hit.id)
        ? { mode: "move", startX: p.x, startY: p.y, recorded: false }
        : null;
    } else {
      if (!e.modifiers.shift && entry.selectedIds.size) selectObject(entry, null);
      entry.drag = {
        mode: "marquee",
        originX: p.x,
        originY: p.y,
        add: e.modifiers.shift,
        base: new Set(entry.selectedIds),
      };
    }
    return;
  }

  if (entry.tool === "subselect") {
    const obj = selectedObj(entry);
    const anchorIdx = e.hit?.kind === "anchor" ? e.hit.anchor : undefined;
    const hpt = e.hit?.kind === "control" ? e.hit.hpt : undefined;
    if (obj?.kind === "path" && (anchorIdx !== undefined || hpt !== undefined)) {
      entry.history?.record({ label: `Edit Points of ${objectStepName(obj)}`, icon: "node" });
      entry.drag =
        hpt !== undefined
          ? { mode: "handle", idx: hpt.index, which: hpt.which }
          : { mode: "anchor", idx: anchorIdx! };
      return;
    }
    const hit = topmostAt(entry.doc, p.x, p.y) as BurstObj | null;
    selectObject(entry, hit && hit.kind === "path" ? hit.id : null);
    entry.drag = null;
    return;
  }

  if (entry.tool === "slice") {
    entry.drag = { mode: "slice", originX: snapPx(p.x), originY: snapPx(p.y), rect: null };
    return;
  }

  if (entry.tool === "pen") {
    const pt = { x: maybeSnap(entry, p.x), y: maybeSnap(entry, p.y) };
    const pts = entry.pen?.points;
    if (pts && pts.length >= 3 && dist(pt, requiredAt(pts, 0, "Burst pen point")) <= CLOSE_DIST) {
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
    entry.history?.record({ label: "New Text", icon: "text-box" });
    const obj = createText(entry.doc, x, y, "") as BurstObj;
    addToActiveLayer(entry, obj);
    selOnly(entry, obj.id);
    openTextEditor(entry, obj, true);
    return;
  }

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
  entry.history?.record({ label: "New Path", icon: "pen-square" });
  const obj = createPath(entry.doc, pen.points, closed) as BurstObj;
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  setTool(entry, "select");
  scheduleSave(entry);
}

function beginShape(entry: BurstEntry, drag: Extract<DragState, { mode: "create" }>): BurstObj {
  entry.history?.record(SHAPE_STEPS[entry.tool] ?? SHAPE_STEPS.line);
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

function onPointerMove(entry: BurstEntry, e: VectorCanvasPointerSample): void {
  const p = e;
  entry.view.setCoords(`${Math.round(p.x)}, ${Math.round(p.y)}`);
  if (entry.pen) {
    entry.pen.cursor = { x: maybeSnap(entry, p.x), y: maybeSnap(entry, p.y) };
    const ai = entry.pen.activeIndex;
    if (ai != null && e.buttons & 1) {
      const a = requiredAt(entry.pen.points, ai, "Active Burst pen point");
      a.h2 = [p.x, p.y];
      a.h1 = [2 * a.x - p.x, 2 * a.y - p.y];
    }
    renderCanvasOnly(entry);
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
    entry.selectedId = Array.from(ids).at(-1) ?? null;
    renderCanvasOnly(entry);
    return;
  }

  if (drag.mode === "create" && !drag.created) beginShape(entry, drag);
  const obj = selectedObj(entry);
  if (!obj) return;

  if (drag.mode === "move") {
    if (!drag.recorded) {
      entry.history?.record(`Move ${objectsStepName(selectedObjs(entry))}`);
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
    if (entry.snap || e.modifiers.shift) rot = Math.round(rot / 15) * 15;
    obj.rotation = ((rot % 360) + 360) % 360;
  } else if (drag.mode === "anchor" && obj.kind === "path") {
    const a = requiredAt(obj.points ?? [], drag.idx, "Burst path anchor");
    const nx = maybeSnap(entry, p.x);
    const ny = maybeSnap(entry, p.y);
    const dx = nx - a.x;
    const dy = ny - a.y;
    a.x = nx;
    a.y = ny;
    if (a.h1) {
      a.h1 = [a.h1[0] + dx, a.h1[1] + dy];
    }
    if (a.h2) {
      a.h2 = [a.h2[0] + dx, a.h2[1] + dy];
    }
    syncPathBox(obj);
  } else if (drag.mode === "handle" && obj.kind === "path") {
    const a = requiredAt(obj.points ?? [], drag.idx, "Burst path anchor");
    const key: "h1" | "h2" = drag.which === 1 ? "h1" : "h2";
    const other: "h1" | "h2" = drag.which === 1 ? "h2" : "h1";
    a[key] = [p.x, p.y];
    if (a[other] && !e.modifiers.alt) a[other] = [2 * a.x - p.x, 2 * a.y - p.y];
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

function onPointerUp(entry: BurstEntry): void {
  if (entry.pen && entry.pen.activeIndex != null) {
    entry.pen.activeIndex = null;
    renderCanvasOnly(entry);
    return;
  }
  if (!entry.drag) return;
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
      entry.history?.record({ label: "New Slice", icon: "scissors" });
      addSlice(entry.doc, drag.rect, "");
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
  entry.editing = { obj, isNew };
  renderCanvasOnly(entry);
}

function commitText(entry: BurstEntry, text: string): void {
  const ed = entry.editing;
  if (!ed) return;
  entry.editing = null;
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
  if (ed.isNew) setTool(entry, "select");
  nextFrame(entry.view.canvas, () => {
    const bounds = entry.view.canvas.measureNode(String(ed.obj.id));
    if (bounds) {
      ed.obj.x = bounds.x;
      ed.obj.y = bounds.y;
      ed.obj.w = bounds.width;
      ed.obj.h = bounds.height;
      renderAll(entry);
    }
    scheduleSave(entry);
  });
}

// ── Image placement ───────────────────────────────────────────────────
async function placeImage(entry: BurstEntry): Promise<void> {
  const path = await openFileDialog({ title: "Place Image", folder: "/Home" });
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
  entry.history?.record({ label: "Place Image", icon: "image" });
  const obj = createBitmap(entry.doc, 10, 10, w, h, dataUrl) as BurstObj;
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  setTool(entry, "select");
  scheduleSave(entry);
}

async function blobToDataURL(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return `data:${blob.type || "application/octet-stream"};base64,${btoa(binary)}`;
}

async function imageSize(src: string): Promise<{ w: number; h: number }> {
  const bitmap = await measureImage(src);
  return { w: bitmap.width || 100, h: bitmap.height || 100 };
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
  return writeById(
    entry.id!,
    { type: "burst", creator: "burst", body },
    { window: entry.win },
  ).catch((err: unknown) => {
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
  entry.tool = tool;
  entry.view.setActiveTool(tool);
  renderAll(entry);
}

function deleteSelection(entry: BurstEntry): void {
  if (!entry.selectedIds.size) return;
  entry.history?.record(`Delete ${objectsStepName(selectedObjs(entry))}`);
  for (const id of entry.selectedIds) removeById(entry.doc, id);
  selOnly(entry, null);
  renderAll(entry);
  scheduleSave(entry);
}

function reorderSelection(entry: BurstEntry, where: string): void {
  if (!entry.selectedIds.size) return;
  entry.history?.record(reorderStepName(where));
  for (const id of entry.selectedIds) reorder(entry.doc, id, where);
  renderAll(entry);
  scheduleSave(entry);
}

function nudgeSelection(entry: BurstEntry, dx: number, dy: number): void {
  if (!entry.selectedIds.size || (!dx && !dy)) return;
  const now = Date.now();
  if (!entry._nudgeAt || now - entry._nudgeAt > 400)
    entry.history?.record(`Nudge ${objectsStepName(selectedObjs(entry))}`);
  entry._nudgeAt = now;
  for (const o of selectedObjs(entry)) moveObj(o, dx, dy);
  renderAll(entry);
  scheduleSave(entry);
}

function addToActiveLayer(entry: BurstEntry, obj: BurstObj): void {
  let idx = layerIndex(entry.doc, entry.activeLayerId as BurstId);
  if (idx < 0) idx = entry.doc.layers.length - 1;
  addObject(entry.doc, obj, idx);
}

function addLayerAction(entry: BurstEntry): void {
  if (entry.readOnly) return;
  entry.history?.record("New Layer");
  const layer = addLayer(entry.doc, undefined) as BurstLayer;
  entry.activeLayerId = layer.id;
  renderAll(entry);
  scheduleSave(entry);
}

function deleteLayerAction(entry: BurstEntry): void {
  if (entry.readOnly || entry.doc.layers.length <= 1) return;
  entry.history?.record("Delete Layer");
  const layer = entry.doc.layers.find((l) => l.id === entry.activeLayerId);
  if (layer) for (const o of layer.objects) entry.selectedIds.delete(o.id);
  removeLayer(entry.doc, entry.activeLayerId as BurstId);
  entry.activeLayerId = requiredAt(entry.doc.layers, entry.doc.layers.length - 1, "Burst layer").id;
  if (entry.selectedId != null && !findById(entry.doc, entry.selectedId)) entry.selectedId = null;
  renderAll(entry);
  scheduleSave(entry);
}

function toggleLayerFlag(entry: BurstEntry, layerId: BurstId, flag: "visible" | "locked"): void {
  if (entry.readOnly) return;
  const layer = entry.doc.layers.find((l) => l.id === layerId);
  if (!layer) return;
  entry.history?.record(
    flag === "visible"
      ? `${layer.visible ? "Hide" : "Show"} ${layer.name}`
      : `${layer.locked ? "Unlock" : "Lock"} ${layer.name}`,
  );
  layer[flag] = !layer[flag];
  renderAll(entry);
  scheduleSave(entry);
}

async function booleanSelection(entry: BurstEntry, op: string): Promise<void> {
  if (entry.readOnly) return;
  const ordered = orderedSelection(entry);
  if (ordered.length < 2) return;
  const { canBoolean, booleanOp } = await import("./boolean.ts");
  if (!ordered.every(canBoolean)) return;
  const result = booleanOp(entry.doc, ordered, op) as BurstObj | null;
  if (!result) return;
  entry.history?.record(op.charAt(0).toUpperCase() + op.slice(1));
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
  entry.history?.record("Create Symbol");
  const res = createSymbolFromSelection(entry.doc, ordered, "") as { instance: BurstObj } | null;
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
  entry.history?.record(`Place ${sym.name}`);
  const inst = createInstance(entry.doc, symbolId, 10, 10, sym.w, sym.h) as BurstObj;
  inst.name = sym.name;
  addToActiveLayer(entry, inst);
  selOnly(entry, inst.id);
  renderAll(entry);
  scheduleSave(entry);
}

function deleteSymbolAction(entry: BurstEntry, symbolId: BurstId): void {
  if (entry.readOnly) return;
  entry.history?.record("Delete Symbol");
  entry.doc.symbols = (entry.doc.symbols || []).filter((s) => s.id !== symbolId);
  renderAll(entry);
  scheduleSave(entry);
}

function enterSymbolEdit(entry: BurstEntry, instance: BurstObj): void {
  if (entry.readOnly || entry.symbolEdit) return;
  const symbol = findSymbol(entry.doc, instance.symbolId as BurstId) as BurstSymbol | null;
  if (!symbol) return;
  entry.history?.record(`Edit Symbol “${symbol.name}”`);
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
    enabled: () => !entry.readOnly,
  });
  // The History panel's steps start at the symbol, not at the document.
  entry.history.clear(`Symbol “${symbol.name}”`);
  setWindowHistory(entry.win, entry.history);
  entry.view.setEditBanner(symbol.name);
  renderAll(entry);
}

function exitSymbolEdit(entry: BurstEntry): void {
  const se = entry.symbolEdit;
  if (!se) return;
  se.symbol.children = requiredAt(entry.doc.layers, 0, "Symbol edit layer").objects;
  syncSymbolBox(se.symbol);
  se.mainDoc.nextId = Math.max(se.mainDoc.nextId, entry.doc.nextId);
  entry.doc = se.mainDoc;
  entry.history = se.mainHistory;
  setWindowHistory(entry.win, entry.history);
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
  entry.history?.record("Group");
  const group = groupObjects(entry.doc, objs) as BurstObj | null;
  if (!group) return;
  selOnly(entry, group.id);
  renderAll(entry);
  scheduleSave(entry);
}

function ungroupSelection(entry: BurstEntry): void {
  const groups = selectedObjs(entry).filter((o) => o.kind === "group");
  if (!groups.length) return;
  entry.history?.record("Ungroup");
  const childIds: BurstId[] = [];
  for (const gr of groups) childIds.push(...(ungroupObject(entry.doc, gr.id) as BurstId[]));
  setSelection(entry, childIds);
  scheduleSave(entry);
}

function selectAll(entry: BurstEntry): void {
  const ids: BurstId[] = [];
  for (const layer of entry.doc.layers) {
    if (!layer.visible || layer.locked) continue;
    for (const o of layer.objects) ids.push(o.id);
  }
  setSelection(entry, ids);
}

// What stays a key. Tools, Delete, Group and the arrange set are `burst.*`
// commands, and Select All, Undo and Redo are the canvas's edit operations
// (view.ts); arrow nudges, the pen's Enter/Escape and Escape (leave a symbol,
// deselect) have no command.
function onKey(entry: BurstEntry, e: WindowKeySample): boolean {
  if (e.inText) return false;
  if (entry.symbolEdit && e.key === "Escape") {
    exitSymbolEdit(entry);
    return true;
  }
  if (entry.readOnly) return false;
  if (e.meta || e.ctrl || e.alt) return false;
  if (e.key.startsWith("Arrow") && entry.selectedIds.size) {
    const step = e.shift ? 10 : 1;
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
  if (e.key === "Escape" && entry.selectedIds.size) {
    selectObject(entry, null);
    return true;
  }
  return false;
}
