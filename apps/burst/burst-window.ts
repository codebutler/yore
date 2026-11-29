// Burst's DOM-free document controller. The application owns its document,
// history, VFS, tools, and model mutations. Its VectorCanvas receives a closed
// SVG scene and returns semantic pointer/text events; native SVG nodes, pointer
// capture, measurement, and the floating textarea remain renderer-private.

import { mountedEnvironmentOf, nextFrame } from "../../sdk/gui/environment.ts";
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
import { readById, readBlob, writeById, isWritablePath, folder } from "../../sdk/system/files.ts";
import { promptDialog, openFileDialog, saveFileDialog } from "../../sdk/system/dialog.ts";
import type { BurstViewHandle } from "./view.ts";
import { createWindowInstanceKey } from "../../sdk/system/windows/internal/window-instance.ts";
import { setWindowHistory } from "../../sdk/system/windows/internal/window-policy-state.ts";
import type { ShareInfo } from "../../sdk/net/yorelink/share.ts";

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
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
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
export type BurstShareInfo = Pick<ShareInfo, "open" | "toggle" | "update" | "close">;
// The yore-window handle as Burst uses it (methods/state are stamped by
// app-mount / index.ts and are deliberately local to window-shaped values).
export type BurstWin = DocWin;

// The shared mutable per-window record. share.js reads .share/.serializeDoc/.win.
export interface BurstEntry {
  win: BurstWin;
  view: BurstViewHandle;
  driver: BurstDriver | null;
  path: string | null | undefined;
  id: string | null | undefined;
  doc: BurstDoc | null;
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
    mainDoc: BurstDoc | null;
    mainHistory: ReturnType<typeof createHistory> | null;
    mainActiveLayerId: BurstId | null;
  } | null;
  share: unknown;
  shareMod: BurstShareModule | null;
  shareInfo: BurstShareInfo | null;
  readOnly: boolean;
  isPeer: boolean;
  serializeDoc: (() => string) | null;
  _nudgeAt?: number;
  ready?: Promise<unknown>;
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
  flushSave(): Promise<unknown> | undefined;
  getHistory(): ReturnType<typeof createHistory> | null;
  revertApply(): Promise<void>;
  applyRemoteDoc(docStr: string): void;
  getDoc(): BurstDoc | null;
}

/** The pending window starts with doc:null until loadDoc finishes. Model
 * operations require that loaded document; read it anew at each operation so
 * callbacks can replace it without a stale controller-wide snapshot. */
function documentFor(entry: BurstEntry): BurstDoc {
  const doc = entry.doc;
  if (doc === null) throw new TypeError("Burst document is not loaded");
  return doc;
}

/** Detached document work retains its original failure in Burst's diagnostic route. */
function observeBurstFailure(completion: Promise<unknown>, label: string): void {
  void completion.then(undefined, async (error: unknown) => {
    const logger: { error(...args: unknown[]): unknown } = console;
    try {
      await logger.error(label, error);
    } catch {
      // A failed diagnostic sink must not create a detached rejection.
    }
  });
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
    .onVectorPointer((sample) => {
      onCanvasPointer(entry, sample);
    })
    .onVectorDoubleClick((click) => {
      onDoubleClick(entry, click);
    })
    .onTextEdit((edit) => {
      onTextEdit(entry, edit);
    });

  entry.win.onKey((e) => {
    if (onKey(entry, e)) e.consume();
  });

  const ready = (async () => {
    await loadDoc(entry);
    entry.activeLayerId = requiredAt(
      documentFor(entry).layers,
      documentFor(entry).layers.length - 1,
      "Burst layer",
    ).id;
    entry.history = createHistory({
      snapshot: () => serialize(entry.doc),
      restore: (state: string) => {
        entry.doc = parse(state) as BurstDoc;
        const live = [...entry.selectedIds].filter((id) => findById(documentFor(entry), id));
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
      const owner = mountedEnvironmentOf(entry.win);
      const placing = placeImage(entry);
      if (owner) owner.retirement.own(placing);
      else observeBurstFailure(placing, "[burst] image placement failed:");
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
        entry.view.setCoords(phase === "preview" ? `${String(width)} × ${String(height)}` : "");
        return;
      }
      entry.view.setCoords("");
      if (
        entry.readOnly ||
        (width === documentFor(entry).width && height === documentFor(entry).height)
      )
        return;
      panelCallbacks(entry).commitDoc(
        (doc) => {
          doc.width = width;
          doc.height = height;
        },
        `Resize Document → ${String(width)} × ${String(height)}`,
      );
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
    onSelect: (id: BurstId | null) => {
      selectObject(entry, id);
    },
    addLayer: () => {
      addLayerAction(entry);
    },
    deleteLayer: () => {
      deleteLayerAction(entry);
    },
    toggleLayerVisible: (id: BurstId) => {
      toggleLayerFlag(entry, id, "visible");
    },
    toggleLayerLocked: (id: BurstId) => {
      toggleLayerFlag(entry, id, "locked");
    },
    activateLayer: (id: BurstId) => {
      entry.activeLayerId = id;
      renderAll(entry);
    },
    beginEdit: (label) => {
      if (!entry.readOnly) entry.history?.record(label);
    },
    preview: () => {
      renderCanvasOnly(entry);
    },
    endEdit: () => {
      if (!entry.readOnly) scheduleSave(entry);
    },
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
      fn(documentFor(entry));
      renderAll(entry);
      scheduleSave(entry);
    },
    commitMany: (fn: (objs: BurstObj[], doc: BurstDoc) => void, label?: HistoryLabel) => {
      const objs = selectedObjs(entry);
      if (!objs.length || entry.readOnly) return;
      entry.history?.record(label);
      fn(objs, documentFor(entry));
      renderAll(entry);
      scheduleSave(entry);
    },
    saveStyle: () => saveStyleFromSelection(entry),
    applyStyle: (style: BurstStyle) => {
      applyStyleToSelection(entry, style);
    },
    booleanOp: (op: string) => booleanSelection(entry, op),
    createSymbol: () => {
      createSymbolAction(entry);
    },
    placeInstance: (symbolId: BurstId) => {
      placeInstanceAction(entry, symbolId);
    },
    deleteSymbol: (symbolId: BurstId) => {
      deleteSymbolAction(entry, symbolId);
    },
    editSymbol: () => {
      const obj = selectedObj(entry);
      if (obj?.kind === "instance") enterSymbolEdit(entry, obj);
    },
    exportSlice: (slice: BurstSlice) => exportSlice(entry, slice),
    deleteSlice: (id: BurstId) => {
      entry.history?.record("Delete Slice");
      removeSlice(documentFor(entry), id);
      renderAll(entry);
      scheduleSave(entry);
    },
  };
}

// Apply a document published by the host (peer side): replace + re-render.
function applyRemoteDoc(entry: BurstEntry, docStr: string): void {
  entry.doc = parse(docStr) as BurstDoc;
  entry.activeLayerId = documentFor(entry).layers[documentFor(entry).layers.length - 1]?.id ?? null;
  entry.selectedIds = new Set();
  entry.selectedId = null;
  renderAll(entry);
}

// ── Selection helpers ─────────────────────────────────────────────────
function selectedObj(entry: BurstEntry): BurstObj | null {
  return entry.selectedId != null
    ? (findById(documentFor(entry), entry.selectedId)?.obj ?? null)
    : null;
}
function selectedObjs(entry: BurstEntry): BurstObj[] {
  const out: BurstObj[] = [];
  for (const id of entry.selectedIds) {
    const o = findById(documentFor(entry), id)?.obj;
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
  const propsPanels = entry.panels;
  if (!propsPanels) throw new TypeError("Burst properties panels are unavailable");
  propsPanels.renderProps(selectedObjs(entry), documentFor(entry));
  const layerPanels = entry.panels;
  if (!layerPanels) throw new TypeError("Burst layer panels are unavailable");
  layerPanels.renderLayers(documentFor(entry), entry.selectedId, entry.activeLayerId);
  entry.view.setStatus(statusText(entry));
}

function renderCanvasOnly(entry: BurstEntry): void {
  entry.view.setDocSize(documentFor(entry).width, documentFor(entry).height);
  entry.view.setDocResizable(!entry.readOnly);
  entry.view.setEditable(!entry.readOnly);
  entry.view.setHistoryState(!!entry.history?.canUndo(), !!entry.history?.canRedo());
  const surface = createVectorSurface();
  renderDoc(surface, documentFor(entry));
  if (entry.pen) {
    drawPenPreview(entry, surface);
  } else if (entry.tool === "subselect") {
    const obj = selectedObj(entry);
    if (obj?.kind === "path") {
      drawPathEdit(surface, documentFor(entry), obj, 1);
    } else {
      drawSelection(surface, documentFor(entry), [], null, 1, documentFor(entry).slices);
    }
  } else {
    const objs = entry.tool === "select" ? selectedObjs(entry) : [];
    drawSelection(surface, documentFor(entry), objs, entry.marquee, 1, documentFor(entry).slices);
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

function saveStyleFromSelection(entry: BurstEntry): Promise<void> | undefined {
  const obj = selectedObj(entry);
  if (!obj) return;
  // The style-name prompt is about the drawing in THIS window — a sheet.
  return promptDialog("Style name:", {
    parent: entry.win,
    title: "Save Style",
    defaultValue: obj.styleRef || "",
  }).then((name: string | null) => {
    if (!name) return;
    entry.history?.record(`Save Style “${name}”`);
    addStyle(documentFor(entry), styleFromObject(name, obj));
    obj.styleRef = name;
    renderAll(entry);
    scheduleSave(entry);
  });
}

async function exportSlice(entry: BurstEntry, slice: BurstSlice): Promise<void> {
  const target = await saveFileDialog({
    name: `${slice.name}.png`,
    folder: folder("documents"),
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
    const blob = new Blob([bytes.slice().buffer], { type: "image/png" });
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
  const pen = entry.pen;
  if (!pen) throw new TypeError("Burst pen preview has no active path");
  const pts = pen.points;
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
    const cursorPen = entry.pen;
    if (!cursorPen) throw new TypeError("Burst pen path disappeared before reading its cursor");
    const cursor = cursorPen.cursor;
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
  if (doc === null) throw new TypeError("Burst pen preview has no loaded document");
  surface.setOverlay(nodes, doc.width, doc.height);
}

function statusText(entry: BurstEntry): string {
  if (entry.selectedIds.size > 1) return `${String(entry.selectedIds.size)} objects selected`;
  const obj = selectedObj(entry);
  if (obj) {
    const b = bbox(obj);
    return `${String(obj.name)}  ${String(Math.round(b.w))} × ${String(Math.round(b.h))}`;
  }
  return `${String(documentFor(entry).width)} × ${String(documentFor(entry).height)}`;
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
  const hit = topmostAt(documentFor(entry), click.x, click.y);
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
      entry.drag = { mode: "resize", handle, startBox: bbox(obj), recorded: true };
      return;
    }
    const hit = topmostAt(documentFor(entry), p.x, p.y);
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
      if (hpt !== undefined) entry.drag = { mode: "handle", idx: hpt.index, which: hpt.which };
      else if (anchorIdx !== undefined) entry.drag = { mode: "anchor", idx: anchorIdx };
      return;
    }
    const hit = topmostAt(documentFor(entry), p.x, p.y);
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
    else {
      if (!pts) throw new TypeError("Burst pen points disappeared before adding an anchor");
      pts.push(anchor);
    }
    entry.pen.activeIndex = entry.pen.points.length - 1;
    renderAll(entry);
    return;
  }

  if (entry.tool === "text") {
    const x = maybeSnap(entry, p.x);
    const y = maybeSnap(entry, p.y);
    entry.history?.record({ label: "New Text", icon: "text-box" });
    const obj = createText(documentFor(entry), x, y, "");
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
  const obj = createPath(documentFor(entry), pen.points, closed);
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  setTool(entry, "select");
  scheduleSave(entry);
}

function beginShape(entry: BurstEntry, drag: Extract<DragState, { mode: "create" }>): BurstObj {
  entry.history?.record(SHAPE_STEPS[entry.tool] ?? SHAPE_STEPS.line);
  const { originX: x, originY: y } = drag;
  let obj: BurstObj;
  if (entry.tool === "rect") obj = createRect(documentFor(entry), x, y, 0, 0) as BurstObj;
  else if (entry.tool === "ellipse") obj = createEllipse(documentFor(entry), x, y, 0, 0);
  else obj = createLine(documentFor(entry), x, y, x, y);
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  drag.created = true;
  return obj;
}

function onPointerMove(entry: BurstEntry, e: VectorCanvasPointerSample): void {
  const p = e;
  entry.view.setCoords(`${String(Math.round(p.x))}, ${String(Math.round(p.y))}`);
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
    drag.rect = normalizeBox(drag.originX, drag.originY, snapPx(p.x), snapPx(p.y));
    entry.marquee = drag.rect;
    renderCanvasOnly(entry);
    return;
  }

  if (drag.mode === "marquee") {
    const rect = normalizeBox(drag.originX, drag.originY, p.x, p.y);
    entry.marquee = rect;
    const inside = objectsInRect(documentFor(entry), rect).map((o) => o.id);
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
      const box = normalizeBox(drag.originX, drag.originY, x, y);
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
    const points = obj.points;
    if (!points) throw new TypeError("Burst path has no editable points");
    const a = requiredAt(points, drag.idx, "Burst path anchor");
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
    const points = obj.points;
    if (!points) throw new TypeError("Burst path has no editable points");
    const a = requiredAt(points, drag.idx, "Burst path anchor");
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
  const box = normalizeBox(x1, y1, x2, y2);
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
      addSlice(documentFor(entry), drag.rect, "");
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
  if (obj && entry.snap) setBox(obj, snapBox(bbox(obj)));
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
    removeById(documentFor(entry), ed.obj.id);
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
  const path = await openFileDialog({ title: "Place Image", folder: folder("home") });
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
  const maxW = documentFor(entry).width * 0.9;
  const maxH = documentFor(entry).height * 0.9;
  const scale = Math.min(1, maxW / w, maxH / h);
  w = Math.round(w * scale);
  h = Math.round(h * scale);
  entry.history?.record({ label: "Place Image", icon: "image" });
  const obj = createBitmap(documentFor(entry), 10, 10, w, h, dataUrl);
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
    const id = entry.id;
    const reading =
      id == null
        ? Promise.reject(new TypeError("Burst peer document has no file id"))
        : readById(id);
    const rec = await reading;
    body = rec.body || "";
  } catch {
    body = "";
  }
  entry.doc = (body ? parse(body) : newDoc()) as BurstDoc;
}

function flushSave(entry: BurstEntry): Promise<unknown> | undefined {
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (entry.symbolEdit) return;
  if (!entry.doc || !entry.path) return;
  if (!isWritablePath(entry.path)) return;
  const body = serialize(entry.doc);
  const id = entry.id;
  const saving =
    id == null
      ? Promise.reject(new TypeError("Burst document has no file id"))
      : writeById(id, { type: "burst", creator: "burst", body }, { window: entry.win });
  return saving.catch((err: unknown) => {
    console.error("[burst] save failed:", err);
  });
}

function scheduleSave(entry: BurstEntry): void {
  if (entry.symbolEdit) return;
  if (entry.share && !entry.readOnly) entry.shareMod?.broadcastDoc?.(entry);
  if (entry.isPeer) return;
  markDocumentEdited(entry.win);
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => {
    const owner = mountedEnvironmentOf(entry.win);
    const saving = flushSave(entry);
    if (saving) {
      if (owner) owner.retirement.own(saving);
      else observeBurstFailure(saving, "[burst] detached save failed:");
    }
  }, SAVE_DEBOUNCE_MS);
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
  for (const id of entry.selectedIds) removeById(documentFor(entry), id);
  selOnly(entry, null);
  renderAll(entry);
  scheduleSave(entry);
}

function reorderSelection(entry: BurstEntry, where: string): void {
  if (!entry.selectedIds.size) return;
  entry.history?.record(reorderStepName(where));
  for (const id of entry.selectedIds) reorder(documentFor(entry), id, where);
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
  let idx = layerIndex(documentFor(entry), entry.activeLayerId as BurstId);
  if (idx < 0) idx = documentFor(entry).layers.length - 1;
  addObject(documentFor(entry), obj, idx);
}

function addLayerAction(entry: BurstEntry): void {
  if (entry.readOnly) return;
  entry.history?.record("New Layer");
  const layer = addLayer(documentFor(entry), undefined);
  entry.activeLayerId = layer.id;
  renderAll(entry);
  scheduleSave(entry);
}

function deleteLayerAction(entry: BurstEntry): void {
  if (entry.readOnly || documentFor(entry).layers.length <= 1) return;
  entry.history?.record("Delete Layer");
  const layer = documentFor(entry).layers.find((l) => l.id === entry.activeLayerId);
  if (layer) for (const o of layer.objects) entry.selectedIds.delete(o.id);
  removeLayer(documentFor(entry), entry.activeLayerId as BurstId);
  entry.activeLayerId = requiredAt(
    documentFor(entry).layers,
    documentFor(entry).layers.length - 1,
    "Burst layer",
  ).id;
  if (entry.selectedId != null && !findById(documentFor(entry), entry.selectedId))
    entry.selectedId = null;
  renderAll(entry);
  scheduleSave(entry);
}

function toggleLayerFlag(entry: BurstEntry, layerId: BurstId, flag: "visible" | "locked"): void {
  if (entry.readOnly) return;
  const layer = documentFor(entry).layers.find((l) => l.id === layerId);
  if (!layer) return;
  entry.history?.record(
    flag === "visible"
      ? `${layer.visible ? "Hide" : "Show"} ${String(layer.name)}`
      : `${layer.locked ? "Unlock" : "Lock"} ${String(layer.name)}`,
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
  const result = booleanOp(documentFor(entry), ordered, op) as BurstObj | null;
  if (!result) return;
  entry.history?.record(op.charAt(0).toUpperCase() + op.slice(1));
  for (const o of ordered) removeById(documentFor(entry), o.id);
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
  const res = createSymbolFromSelection(documentFor(entry), ordered, "") as {
    instance: BurstObj;
  } | null;
  if (!res) return;
  for (const o of ordered) removeById(documentFor(entry), o.id);
  addToActiveLayer(entry, res.instance);
  selOnly(entry, res.instance.id);
  renderAll(entry);
  scheduleSave(entry);
}

function placeInstanceAction(entry: BurstEntry, symbolId: BurstId): void {
  if (entry.readOnly) return;
  const sym = findSymbol(documentFor(entry), symbolId);
  if (!sym) return;
  entry.history?.record(`Place ${sym.name}`);
  const inst = createInstance(documentFor(entry), symbolId, 10, 10, sym.w, sym.h);
  inst.name = sym.name;
  addToActiveLayer(entry, inst);
  selOnly(entry, inst.id);
  renderAll(entry);
  scheduleSave(entry);
}

function deleteSymbolAction(entry: BurstEntry, symbolId: BurstId): void {
  if (entry.readOnly) return;
  entry.history?.record("Delete Symbol");
  documentFor(entry).symbols = (documentFor(entry).symbols || []).filter((s) => s.id !== symbolId);
  renderAll(entry);
  scheduleSave(entry);
}

function enterSymbolEdit(entry: BurstEntry, instance: BurstObj): void {
  if (entry.readOnly || entry.symbolEdit) return;
  const symbol = findSymbol(documentFor(entry), instance.symbolId as BurstId);
  if (!symbol) return;
  entry.history?.record(`Edit Symbol “${symbol.name}”`);
  entry.symbolEdit = {
    symbol,
    mainDoc: entry.doc,
    mainHistory: entry.history,
    mainActiveLayerId: entry.activeLayerId,
  };
  const sdoc = newDoc(Math.max(1, symbol.w), Math.max(1, symbol.h));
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
  sdoc.styles = documentFor(entry).styles;
  sdoc.symbols = documentFor(entry).symbols;
  sdoc.nextId = documentFor(entry).nextId;
  entry.doc = sdoc;
  entry.activeLayerId = -1;
  entry.selectedIds = new Set();
  entry.selectedId = null;
  entry.history = createHistory({
    snapshot: () => serialize(entry.doc),
    restore: (s: string) => {
      entry.doc = parse(s) as BurstDoc;
      const editingSymbol = entry.symbolEdit;
      if (!editingSymbol)
        throw new TypeError("Burst symbol edit ended before restoring its history");
      const mainDoc = editingSymbol.mainDoc;
      if (!mainDoc) throw new TypeError("Burst symbol history has no parent document");
      documentFor(entry).symbols = mainDoc.symbols;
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
  se.symbol.children = requiredAt(documentFor(entry).layers, 0, "Symbol edit layer").objects;
  syncSymbolBox(se.symbol);
  const mainDoc = se.mainDoc;
  if (!mainDoc) throw new TypeError("Burst symbol edit has no parent document");
  mainDoc.nextId = Math.max(mainDoc.nextId, documentFor(entry).nextId);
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
  for (const layer of documentFor(entry).layers) {
    for (const o of layer.objects) if (entry.selectedIds.has(o.id)) out.push(o);
  }
  return out;
}

function groupSelection(entry: BurstEntry): void {
  const objs = selectedObjs(entry);
  if (objs.length < 2) return;
  entry.history?.record("Group");
  const group = groupObjects(documentFor(entry), objs);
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
  for (const gr of groups) childIds.push(...ungroupObject(documentFor(entry), gr.id));
  setSelection(entry, childIds);
  scheduleSave(entry);
}

function selectAll(entry: BurstEntry): void {
  const ids: BurstId[] = [];
  for (const layer of documentFor(entry).layers) {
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
