// Burst's DOM-free document controller. The application owns its document,
// history, VFS, tools, and model mutations. Its VectorCanvas receives a closed
// SVG scene and returns semantic pointer/text events; native SVG nodes, pointer
// capture, measurement, and the floating textarea remain renderer-private.

import { documentSaves, type DocumentSaves } from "../../sdk/system/documents/saves.ts";
import type { FileBase } from "../../sdk/system/files.ts";
import { mountedEnvironmentOf, nextFrame } from "../../sdk/gui/environment.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import {
  newDoc,
  bbox,
  unionBox,
  createRect,
  createEllipse,
  createPolygon,
  createLine,
  createPath,
  createText,
  createBitmap,
  syncPathBox,
  syncAncestors,
  normalizeBox,
  constrainBox,
  constrainLineAngle,
  constrainResizeBox,
  computeSnapGuides,
  cloneObject,
  flipObjects,
  sampleColorAt,
  objectRepresentativeColor,
  addObject,
  findById,
  removeById,
  topmostAt,
  topmostDeepAt,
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
  moveLayer,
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
import { isBurstBody, serialize, parse } from "./serialize.ts";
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
  BurstSnapGuide,
  BurstStroke,
  BurstStyle,
  BurstSymbol,
} from "./burst-types.ts";
import type {
  VectorCanvasNode,
  VectorCanvasPngOptions,
  VectorCanvasState,
} from "../../sdk/gui/canvas.ts";
import {
  Menu,
  type Artboard,
  type Box,
  type VectorCanvas,
  type VectorCanvasDoubleClick,
  type VectorCanvasPointerSample,
  type VectorCanvasTextEdit,
  type WindowKeySample,
} from "../../sdk/gui/toolkit.ts";
import { measureImage } from "../../sdk/system/canvas.ts";
import { createHistory, type HistoryLabel } from "../../sdk/lib/history.ts";
import { markDocumentEdited, setDocumentTyping, type DocWin } from "../../sdk/system/documents.ts";
import { readById, readBlob, writeById, isWritablePath, folder } from "../../sdk/system/files.ts";
import { promptDialog, openFileDialog, saveFileDialog } from "../../sdk/system/dialog.ts";
import { ZOOM_LEVELS, type BurstViewHandle } from "./view.ts";
import {
  createWindowInstanceKey,
  setWindowHistory,
  type WindowRevertOptions,
} from "../../sdk/system/windows/state.ts";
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
  polygon: { label: "New Star", icon: "star" },
  line: { label: "New Line", icon: "minus" },
};
const MIN_SIZE = 2;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8;

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

type DragState =
  | { mode: "rotate"; cx: number; cy: number; startRot: number; startAngle: number }
  | { mode: "resize"; handle: string; startBox: BurstBox; recorded: boolean }
  | { mode: "move"; startX: number; startY: number; recorded: boolean; altClone?: boolean }
  | { mode: "marquee"; originX: number; originY: number; add: boolean; base: Set<BurstId> }
  | { mode: "slice"; originX: number; originY: number; rect: BurstBox | null }
  | { mode: "zoom"; originX: number; originY: number; alt: boolean; rect: BurstBox | null }
  | { mode: "create"; originX: number; originY: number; created: boolean }
  | { mode: "handle"; idx: number; which: number }
  | { mode: "anchor"; idx: number };
interface PanState {
  pointerId: number;
  startX: number;
  startY: number;
  scrollLeft: number;
  scrollTop: number;
}
interface PenState {
  points: BurstPathPoint[];
  cursor: { x: number; y: number } | null;
  activeIndex?: number | null;
}
export interface BurstShareModule {
  broadcastDoc?(entry: BurstEntry): void;
  stopSharing(entry: BurstEntry): Promise<void>;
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
  /** Its file, once the window has read it. */
  saves: DocumentSaves | null;
  doc: BurstDoc | null;
  panels: BurstPanelsHandle | null;
  tool: string;
  snap: boolean;
  showGrid?: boolean;
  zoom?: number;
  activeFill?: string;
  activeStroke?: string;
  selectedId: BurstId | null;
  selectedIds: Set<BurstId>;
  activeLayerId: BurstId | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  history: ReturnType<typeof createHistory> | null;
  unfollow: (() => void) | null;
  drag: DragState | null;
  pan?: PanState | null;
  spacePan?: boolean;
  altHeld?: boolean;
  scrollPos?: { left: number; top: number };
  guides?: BurstSnapGuide[];
  clipboard?: BurstObj[];
  statusHint?: string | null;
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
  toggleGrid(): void;
  zoomIn(): void;
  zoomOut(): void;
  setZoom(zoom: number): void;
  zoomFit(): void;
  setFillColor(color: string): void;
  setStrokeColor(color: string): void;
  swapColors(): void;
  placeImage(): void;
  /** Finish editing a symbol, into the document: nothing is saved before. */
  exitSymbolEdit(): void;
  deleteSelection(): void;
  duplicateSelection(): void;
  flipSelection(axis: "h" | "v"): void;
  copySelection(): void;
  cutSelection(): void;
  pasteClipboard(): void;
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
  exportSvg(): string;
  exportPng(options?: VectorCanvasPngOptions): Promise<Uint8Array>;
  flushSave(): Promise<unknown> | undefined;
  getHistory(): ReturnType<typeof createHistory> | null;
  revertApply(options?: WindowRevertOptions): Promise<void>;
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
  hosts: { artboard?: Artboard; canvas: VectorCanvas; props: Box; layers: Box; layerTools: Box },
  entry: BurstEntry,
): BurstDriver {
  entry.zoom ??= 1;
  entry.showGrid ??= false;
  entry.activeFill ??= "#4a90d9";
  entry.activeStroke ??= "#1f3a5f";
  entry.scrollPos ??= { left: 0, top: 0 };
  entry.guides ??= [];
  entry.clipboard ??= [];
  const artboard = hosts.artboard ?? entry.view.artboard;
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
    })
    .onRightClick((sample) => {
      openCanvasContextMenu(entry, sample.x, sample.y);
    });

  artboard
    .onOwnScroll((sample) => {
      entry.scrollPos = { left: sample.left, top: sample.top };
    })
    .onPointer((sample) => {
      return onArtboardPointer(entry, artboard, sample);
    })
    .onWheel((sample) => {
      if (!(sample.modifiers.ctrl || sample.modifiers.meta)) return undefined;
      if (sample.deltaY === 0) return undefined;
      zoomStep(entry, sample.deltaY < 0 ? 1 : -1);
      return { type: "prevent-default" };
    });

  entry.win.onKey((e) => {
    if (onKey(entry, e)) e.consume();
  });
  entry.win.onKeyStroke((e) => {
    if (e.inText || entry.editing) return undefined;
    if (e.key === " ") {
      const next = e.kind === "down";
      if (!!entry.spacePan !== next) {
        entry.spacePan = next;
        if (!next) entry.pan = null;
        if (entry.doc) renderCanvasOnly(entry);
      }
      return { type: "consume" };
    }
    if (e.key === "Alt") {
      const next = e.kind === "down";
      if (!!entry.altHeld !== next) {
        entry.altHeld = next;
        if (entry.doc && entry.tool === "zoom") renderCanvasOnly(entry);
      }
    }
    return undefined;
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
    entry.view.setZoom(entry.zoom ?? 1);
    entry.view.setShowGrid(!!entry.showGrid);
    entry.view.setActiveColors(entry.activeFill ?? "#4a90d9", entry.activeStroke ?? "#1f3a5f");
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
    toggleGrid() {
      entry.showGrid = !entry.showGrid;
      entry.view.setShowGrid(entry.showGrid);
      if (entry.doc) renderCanvasOnly(entry);
    },
    zoomIn() {
      zoomStep(entry, 1);
    },
    zoomOut() {
      zoomStep(entry, -1);
    },
    setZoom(z) {
      applyZoom(entry, z);
    },
    zoomFit() {
      zoomFit(entry);
    },
    setFillColor(color) {
      applyActiveFillColor(entry, color);
    },
    setStrokeColor(color) {
      applyActiveStrokeColor(entry, color);
    },
    swapColors() {
      swapActiveColors(entry);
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
    duplicateSelection() {
      if (!entry.readOnly) duplicateSelection(entry);
    },
    flipSelection(axis) {
      if (!entry.readOnly) flipSelection(entry, axis);
    },
    copySelection() {
      if (!entry.readOnly) copySelection(entry);
    },
    cutSelection() {
      if (!entry.readOnly) cutSelection(entry);
    },
    pasteClipboard() {
      if (!entry.readOnly) pasteClipboard(entry);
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
    exportSvg() {
      return withUnitZoomScene(entry, () => entry.view.canvas.exportSvg());
    },
    exportPng(options) {
      return withUnitZoomScene(entry, () => entry.view.canvas.exportPng(options));
    },
    flushSave() {
      return flushSave(entry);
    },
    getHistory() {
      return entry.history;
    },
    // The shared chrome records the restore as one named step before this
    // runs (document-window.ts restoreDocumentVersion).
    async revertApply({ ifUnedited, replacing } = {}) {
      if (ifUnedited) return showChanged(entry, replacing);
      replacing?.();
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
    moveLayer: (dir: 1 | -1) => {
      moveLayerAction(entry, dir);
    },
    renameLayer: (id: BurstId) => renameLayerAction(entry, id),
    renameObject: (id: BurstId) => renameObjectAction(entry, id),
    flipSelection: (axis: "h" | "v") => {
      flipSelection(entry, axis);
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

function syncSwatchesFromSelection(entry: BurstEntry): void {
  const obj = selectedObj(entry);
  if (obj) {
    const fillCol = obj.fill?.type === "solid" ? obj.fill.color : obj.fill?.stops[0]?.color;
    if (fillCol) entry.activeFill = fillCol;
    if (obj.stroke && obj.stroke.width > 0) entry.activeStroke = obj.stroke.color;
  }
  entry.view.setActiveColors(entry.activeFill ?? "#4a90d9", entry.activeStroke ?? "#1f3a5f");
}

function renderAll(entry: BurstEntry): void {
  syncSwatchesFromSelection(entry);
  renderCanvasOnly(entry);
  const propsPanels = entry.panels;
  if (!propsPanels) throw new TypeError("Burst properties panels are unavailable");
  propsPanels.renderProps(selectedObjs(entry), documentFor(entry));
  const layerPanels = entry.panels;
  if (!layerPanels) throw new TypeError("Burst layer panels are unavailable");
  layerPanels.renderLayers(documentFor(entry), entry.selectedId, entry.activeLayerId);
  entry.view.setStatus(statusText(entry));
}

function canvasCursorFor(entry: BurstEntry): NonNullable<VectorCanvasState["cursor"]> {
  if (entry.pan) return "grabbing";
  if (entry.tool === "hand" || entry.spacePan) return "grab";
  if (entry.tool === "zoom") return entry.altHeld ? "zoom-out" : "zoom-in";
  if (entry.tool === "text") return "text";
  if (entry.tool === "select" || entry.tool === "subselect") return "default";
  return "crosshair";
}

function buildSceneState(entry: BurstEntry, zoom: number): VectorCanvasState {
  const doc = documentFor(entry);
  const surface = createVectorSurface();
  renderDoc(surface, doc);
  const showGrid = !!entry.showGrid || zoom >= 4;
  if (entry.pen) {
    drawPenPreview(entry, surface, zoom);
  } else if (entry.tool === "subselect") {
    const obj = selectedObj(entry);
    if (obj?.kind === "path") {
      drawPathEdit(surface, doc, obj, zoom, showGrid);
    } else {
      drawSelection(surface, doc, obj ? [obj] : [], null, zoom, doc.slices, entry.guides, showGrid);
    }
  } else {
    const showSel =
      entry.tool === "select" ||
      entry.tool === "eyedropper" ||
      entry.tool === "hand" ||
      entry.tool === "zoom";
    const objs = showSel ? selectedObjs(entry) : [];
    drawSelection(surface, doc, objs, entry.marquee, zoom, doc.slices, entry.guides, showGrid);
  }
  const editing = entry.editing;
  const scaledWidth = Math.max(1, Math.round(doc.width * zoom));
  const scaledHeight = Math.max(1, Math.round(doc.height * zoom));
  return surface.state({
    width: scaledWidth,
    height: scaledHeight,
    ...(zoom === 1 ? {} : { viewBox: { x: 0, y: 0, width: doc.width, height: doc.height } }),
    cursor: canvasCursorFor(entry),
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
  });
}

/** Run an export operation against a 1× document scene so zoomed views still
 *  export SVG/PNG at the document's true logical dimensions and slice rects. */
function withUnitZoomScene<T>(entry: BurstEntry, run: () => T): T {
  const z = entry.zoom ?? 1;
  if (z === 1 || !entry.doc) return run();
  entry.view.canvas.scene(buildSceneState(entry, 1));
  try {
    return run();
  } finally {
    entry.view.canvas.scene(buildSceneState(entry, z));
  }
}

function renderCanvasOnly(entry: BurstEntry): void {
  const doc = documentFor(entry);
  const zoom = entry.zoom ?? 1;
  entry.view.setDocSize(doc.width, doc.height);
  entry.view.setDocResizable(!entry.readOnly);
  entry.view.setEditable(!entry.readOnly);
  entry.view.setHistoryState(!!entry.history?.canUndo(), !!entry.history?.canRedo());
  entry.view.setClipboardState(entry.selectedIds.size > 0, (entry.clipboard?.length ?? 0) > 0);
  entry.view.canvas.scene(buildSceneState(entry, zoom));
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
    const bytes = await withUnitZoomScene(entry, () =>
      entry.view.canvas.exportPng({
        scale: 2,
        region: { x: slice.x, y: slice.y, width: slice.w, height: slice.h },
      }),
    );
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

function drawPenPreview(entry: BurstEntry, surface: VectorSurfaceBuilder, zoom = 1): void {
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
    stroke: { color, width: 1 / zoom },
  });
  if (pts.length) {
    const path = {
      ...pathGeometry({ points: pts, closed: false }),
      paint: { type: "none" as const },
      stroke: { color: Color.hex("#1e90ff"), width: 1 / zoom },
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
          radiusX: 3 / zoom,
          radiusY: 3 / zoom,
          paint: { type: "solid", color: Color.hex("#1e90ff") },
        });
      }
    }
    const as = 6 / zoom;
    for (const p of pts) {
      nodes.push({
        kind: "rectangle",
        x: p.x - as / 2,
        y: p.y - as / 2,
        width: as,
        height: as,
        paint: { type: "solid", color: Color.hex("#ffffff") },
        stroke: { color: Color.hex("#1e90ff"), width: 1 / zoom },
      });
    }
  }
  if (doc === null) throw new TypeError("Burst pen preview has no loaded document");
  surface.setOverlay(nodes, doc.width, doc.height);
}

function statusText(entry: BurstEntry): string {
  if (entry.statusHint) return entry.statusHint;
  if (entry.tool === "hand" || entry.spacePan) return "Hand — drag to pan canvas";
  if (entry.tool === "zoom")
    return "Zoom — click to zoom in, Alt+click to zoom out, drag to zoom region";
  if (entry.tool === "eyedropper")
    return "Eyedropper — click to sample fill, Shift+click for stroke";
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
  if (entry.pan || entry.tool === "hand" || entry.spacePan) return;
  const p = e;

  if (entry.tool === "zoom") {
    entry.drag = {
      mode: "zoom",
      originX: p.x,
      originY: p.y,
      alt: e.modifiers.alt,
      rect: null,
    };
    return;
  }

  if (entry.readOnly) return; // peers follow the host's view, no editing

  if (entry.tool === "eyedropper") {
    sampleWithEyedropper(entry, p.x, p.y, e.modifiers.shift, e.modifiers.alt);
    return;
  }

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
        ? {
            mode: "move",
            startX: p.x,
            startY: p.y,
            recorded: false,
            altClone: e.modifiers.alt,
          }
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
    const handle = e.hit?.kind === "handle" ? e.hit.key : null;
    if (handle && obj && obj.kind !== "path" && entry.selectedIds.size === 1) {
      entry.history?.record(`Resize ${objectStepName(obj)}`);
      entry.drag = { mode: "resize", handle, startBox: bbox(obj), recorded: true };
      return;
    }
    const hit = topmostDeepAt(documentFor(entry), p.x, p.y);
    selectObject(entry, hit ? hit.id : null);
    entry.drag =
      hit && hit.kind !== "path"
        ? { mode: "move", startX: p.x, startY: p.y, recorded: false }
        : null;
    return;
  }

  if (entry.tool === "slice") {
    entry.drag = { mode: "slice", originX: snapPx(p.x), originY: snapPx(p.y), rect: null };
    return;
  }

  if (entry.tool === "pen") {
    const pt = { x: maybeSnap(entry, p.x), y: maybeSnap(entry, p.y) };
    const pts = entry.pen?.points;
    const closeDist = CLOSE_DIST / (entry.zoom ?? 1);
    if (pts && pts.length >= 3 && dist(pt, requiredAt(pts, 0, "Burst pen point")) <= closeDist) {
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
    if (entry.activeFill) obj.fill = { type: "solid", color: entry.activeFill };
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
  if (closed && entry.activeFill) obj.fill = { type: "solid", color: entry.activeFill };
  if (obj.stroke && entry.activeStroke) obj.stroke.color = entry.activeStroke;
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
  else if (entry.tool === "polygon") obj = createPolygon(documentFor(entry), x, y, 0, 0);
  else obj = createLine(documentFor(entry), x, y, x, y);
  if (obj.fill && entry.activeFill) obj.fill = { type: "solid", color: entry.activeFill };
  if (obj.stroke && entry.activeStroke) obj.stroke.color = entry.activeStroke;
  addToActiveLayer(entry, obj);
  selOnly(entry, obj.id);
  drag.created = true;
  return obj;
}

function onPointerMove(entry: BurstEntry, e: VectorCanvasPointerSample): void {
  const p = e;
  entry.view.setCoords(`${String(Math.round(p.x))}, ${String(Math.round(p.y))}`);
  if (entry.tool === "eyedropper" && !entry.drag) {
    const sampled = sampleColorAt(documentFor(entry), p.x, p.y);
    entry.statusHint = sampled
      ? `Eyedropper: ${sampled.color} (${sampled.source}) — click fill, Shift+click stroke`
      : "Eyedropper: transparent";
    entry.view.setStatus(statusText(entry));
    return;
  }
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

  if (drag.mode === "zoom") {
    const rect = normalizeBox(drag.originX, drag.originY, p.x, p.y);
    drag.rect = rect;
    entry.marquee = rect.w >= 6 || rect.h >= 6 ? rect : null;
    renderCanvasOnly(entry);
    return;
  }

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
      if (drag.altClone) {
        const doc = documentFor(entry);
        const originals = orderedSelection(entry);
        if (originals.length) {
          entry.history?.record(`Clone ${objectsStepName(originals)}`);
          const clones = originals.map((o) => {
            const copy = cloneObject(doc, o, 0, 0);
            addToActiveLayer(entry, copy);
            return copy;
          });
          entry.selectedIds = new Set(clones.map((c) => c.id));
          entry.selectedId = clones.at(-1)?.id ?? null;
        }
        drag.altClone = false;
      } else {
        entry.history?.record(`Move ${objectsStepName(selectedObjs(entry))}`);
      }
      drag.recorded = true;
    }
    let dx = p.x - drag.startX;
    let dy = p.y - drag.startY;
    const moving = selectedObjs(entry);
    const activeObj = selectedObj(entry) ?? obj;
    if (entry.snap) {
      dx = snapPx(activeObj.x + dx) - activeObj.x;
      dy = snapPx(activeObj.y + dy) - activeObj.y;
    }
    const selBox = unionBox(moving);
    if (entry.snap && selBox && !e.modifiers.alt) {
      const proposed = { x: selBox.x + dx, y: selBox.y + dy, w: selBox.w, h: selBox.h };
      const snapped = computeSnapGuides(
        documentFor(entry),
        entry.selectedIds,
        proposed,
        5 / (entry.zoom ?? 1),
      );
      dx += snapped.dx;
      dy += snapped.dy;
      entry.guides = snapped.guides;
    } else {
      entry.guides = [];
    }
    for (const o of moving) {
      moveObj(o, dx, dy);
      const found = findById(documentFor(entry), o.id);
      if (found?.parents.length) syncAncestors(found.parents);
    }
    drag.startX += dx;
    drag.startY += dy;
  } else if (drag.mode === "create") {
    const x = maybeSnap(entry, p.x);
    const y = maybeSnap(entry, p.y);
    if (obj.kind === "line") {
      const end = e.modifiers.shift
        ? constrainLineAngle(drag.originX, drag.originY, x, y)
        : { x, y };
      obj.x2 = maybeSnap(entry, end.x);
      obj.y2 = maybeSnap(entry, end.y);
    } else {
      const box = e.modifiers.shift
        ? constrainBox(drag.originX, drag.originY, x, y)
        : normalizeBox(drag.originX, drag.originY, x, y);
      obj.x = box.x;
      obj.y = box.y;
      obj.w = box.w;
      obj.h = box.h;
    }
  } else if (drag.mode === "resize") {
    applyResize(entry, obj, drag, p, e.modifiers.shift);
    const found = findById(documentFor(entry), obj.id);
    if (found?.parents.length) syncAncestors(found.parents);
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
    const found = findById(documentFor(entry), obj.id);
    if (found?.parents.length) syncAncestors(found.parents);
  } else if (drag.mode === "handle" && obj.kind === "path") {
    const points = obj.points;
    if (!points) throw new TypeError("Burst path has no editable points");
    const a = requiredAt(points, drag.idx, "Burst path anchor");
    const key: "h1" | "h2" = drag.which === 1 ? "h1" : "h2";
    const other: "h1" | "h2" = drag.which === 1 ? "h2" : "h1";
    a[key] = [p.x, p.y];
    if (a[other] && !e.modifiers.alt) a[other] = [2 * a.x - p.x, 2 * a.y - p.y];
    syncPathBox(obj);
    const found = findById(documentFor(entry), obj.id);
    if (found?.parents.length) syncAncestors(found.parents);
  }
  renderAll(entry);
}

function applyResize(
  entry: BurstEntry,
  obj: BurstObj,
  drag: Extract<DragState, { mode: "resize" }>,
  p: { x: number; y: number },
  constrain = false,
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
  let box = normalizeBox(x1, y1, x2, y2);
  if (constrain) box = constrainResizeBox(drag.startBox, h, box);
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
  entry.guides = [];

  if (drag.mode === "zoom") {
    entry.marquee = null;
    if (drag.rect && drag.rect.w >= 8 && drag.rect.h >= 8) {
      zoomToRect(entry, drag.rect);
    } else {
      zoomStep(entry, drag.alt ? -1 : 1, { x: drag.originX, y: drag.originY });
    }
    return;
  }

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
  if (obj && entry.snap) {
    setBox(obj, snapBox(bbox(obj)));
    const found = findById(documentFor(entry), obj.id);
    if (found?.parents.length) syncAncestors(found.parents);
  }
  renderAll(entry);
  scheduleSave(entry);
}

// ── Text editing ──────────────────────────────────────────────────────
function openTextEditor(entry: BurstEntry, obj: BurstObj, isNew: boolean): void {
  entry.editing = { obj, isNew };
  noteTyping(entry);
  renderCanvasOnly(entry);
}

function noteTyping(entry: BurstEntry): void {
  if (!entry.isPeer) setDocumentTyping(entry.win, entry.editing !== null);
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
    else scheduleSave(entry);
    noteTyping(entry);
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
    noteTyping(entry);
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
  let file: FileBase | null = null;
  let failure: unknown;
  try {
    const id = entry.id;
    const reading =
      id == null
        ? Promise.reject(new TypeError("Burst peer document has no file id"))
        : readById(id);
    const rec = await reading;
    body = rec.body || "";
    if (!isBurstBody(body)) throw new TypeError("The file holds no Burst drawing");
    file = rec;
  } catch (error) {
    failure = error;
    body = "";
  }
  entry.doc = (body ? parse(body) : newDoc()) as BurstDoc;
  entry.saves ??= documentSaves(
    entry.win,
    (saved, to) =>
      entry.id == null
        ? Promise.reject(new TypeError("Burst document has no file id"))
        : writeById(entry.id, { type: "burst", creator: "burst", body: saved }, to),
    {
      file: entry.id,
      isBusy: () => !!(entry.drag || entry.pen || entry.editing || entry.symbolEdit),
    },
  );
  if (file) entry.saves.loaded(file, serialize(entry.doc));
  else if (entry.id != null) entry.saves.unreadable(serialize(entry.doc), failure);
}

/** Shows the file as another program left it, if the user has not gone on and
 *  it holds a drawing. */
async function showChanged(
  entry: BurstEntry,
  replacing: WindowRevertOptions["replacing"],
): Promise<void> {
  if (entry.id == null) return;
  const shown = serialize(entry.doc);
  const file = await readById(entry.id);
  // (What was drawn is saved in a moment, and that asks whose version stays.)
  if (!file.body || entry.saveTimer || serialize(entry.doc) !== shown) return;
  if (!isBurstBody(file.body)) throw new TypeError("The file holds no Burst drawing");
  const doc = parse(file.body) as BurstDoc;
  const isSame = serialize(doc) === shown;
  if (!isSame) {
    if (replacing?.() === false) return;
    entry.doc = doc;
  }
  entry.saves?.loaded(file, serialize(entry.doc));
  if (isSame) return;
  if (!doc.layers.some((layer) => layer.id === entry.activeLayerId))
    entry.activeLayerId = doc.layers.at(-1)?.id ?? null;
  const live = [...entry.selectedIds].filter((id) => findById(doc, id));
  entry.selectedIds = new Set(live);
  entry.selectedId = live.at(-1) ?? null;
  renderAll(entry);
}

function flushSave(entry: BurstEntry): Promise<unknown> | undefined {
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (entry.symbolEdit) return;
  if (!entry.doc || !entry.path) return;
  if (!isWritablePath(entry.path)) return;
  return entry.saves?.save(serialize(entry.doc)).catch((err: unknown) => {
    console.error("[burst] save failed:", err);
  });
}

function scheduleSave(entry: BurstEntry): void {
  if (entry.symbolEdit) {
    // (Saved when the symbol is left.)
    if (!entry.isPeer) markDocumentEdited(entry.win);
    return;
  }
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
  entry.statusHint = null;
  entry.guides = [];
  entry.view.setActiveTool(tool);
  renderAll(entry);
}

// ── Panning (Hand tool, Spacebar hold, middle-mouse drag) ─────────────
function onArtboardPointer(
  entry: BurstEntry,
  artboard: Artboard,
  p: {
    phase: "down" | "move" | "up" | "cancel" | "enter" | "leave";
    pointerId: number;
    button: number;
    clientX: number;
    clientY: number;
  },
): { type: "prevent-default" } | undefined {
  if (p.phase === "down") {
    const wantsPan =
      p.button === 1 || (p.button === 0 && (entry.tool === "hand" || !!entry.spacePan));
    if (!wantsPan) return undefined;
    entry.win.activate();
    artboard.capturePointer(p.pointerId);
    const scroll = entry.scrollPos ?? { left: 0, top: 0 };
    entry.pan = {
      pointerId: p.pointerId,
      startX: p.clientX,
      startY: p.clientY,
      scrollLeft: scroll.left,
      scrollTop: scroll.top,
    };
    if (entry.doc) renderCanvasOnly(entry);
    return { type: "prevent-default" };
  }
  const pan = entry.pan;
  if (!pan || p.pointerId !== pan.pointerId) return undefined;
  if (p.phase === "move") {
    const left = Math.max(0, Math.round(pan.scrollLeft - (p.clientX - pan.startX)));
    const top = Math.max(0, Math.round(pan.scrollTop - (p.clientY - pan.startY)));
    entry.scrollPos = { left, top };
    artboard.scrollTo(left, top);
    return { type: "prevent-default" };
  }
  if (p.phase === "up" || p.phase === "cancel") {
    entry.pan = null;
    if (entry.doc) renderCanvasOnly(entry);
    return { type: "prevent-default" };
  }
  return undefined;
}

// ── Zooming (Zoom tool, commands, wheel, statusbar dropdown) ──────────
function applyZoom(
  entry: BurstEntry,
  nextZoom: number,
  anchorDoc?: { x: number; y: number },
): void {
  if (!entry.doc) return;
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(nextZoom * 100) / 100));
  entry.zoom = clamped;
  entry.view.setZoom(clamped);
  renderCanvasOnly(entry);
  if (anchorDoc) {
    const artboard = entry.view.artboard;
    const view = artboard.measureLayout();
    const left = Math.max(0, Math.round(anchorDoc.x * clamped - view.width / 2));
    const top = Math.max(0, Math.round(anchorDoc.y * clamped - view.height / 2));
    nextFrame(artboard, () => {
      entry.scrollPos = { left, top };
      artboard.scrollTo(left, top);
    });
  }
}

function zoomStep(entry: BurstEntry, dir: 1 | -1, anchorDoc?: { x: number; y: number }): void {
  const current = entry.zoom ?? 1;
  if (dir > 0) {
    const next = ZOOM_LEVELS.find((z) => z > current + 0.005) ?? MAX_ZOOM;
    applyZoom(entry, next, anchorDoc);
  } else {
    let next: number = MIN_ZOOM;
    for (const z of ZOOM_LEVELS) {
      if (z < current - 0.005) next = z;
    }
    applyZoom(entry, next, anchorDoc);
  }
}

function zoomFit(entry: BurstEntry): void {
  const doc = entry.doc;
  if (!doc) return;
  const artboard = entry.view.artboard;
  const view = artboard.measureLayout();
  const availW = Math.max(64, view.width - 20);
  const availH = Math.max(64, view.height - 20);
  const fit = Math.max(
    MIN_ZOOM,
    Math.min(MAX_ZOOM, Math.min(availW / doc.width, availH / doc.height)),
  );
  applyZoom(entry, fit);
  nextFrame(artboard, () => {
    entry.scrollPos = { left: 0, top: 0 };
    artboard.scrollTo(0, 0);
  });
}

function zoomToRect(entry: BurstEntry, rect: BurstBox): void {
  const artboard = entry.view.artboard;
  const view = artboard.measureLayout();
  const availW = Math.max(64, view.width - 16);
  const availH = Math.max(64, view.height - 16);
  const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.min(availW / rect.w, availH / rect.h)));
  applyZoom(entry, next, { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
}

// ── Eyedropper & active Fill/Stroke swatches ──────────────────────────
function sampleWithEyedropper(
  entry: BurstEntry,
  x: number,
  y: number,
  asStroke: boolean,
  sampleOnly: boolean,
): void {
  const sampled = sampleColorAt(documentFor(entry), x, y);
  if (!sampled) {
    entry.statusHint = "Eyedropper: nothing to sample";
    entry.view.setStatus(statusText(entry));
    return;
  }
  if (asStroke) entry.activeStroke = sampled.color;
  else entry.activeFill = sampled.color;
  entry.view.setActiveColors(entry.activeFill ?? "#4a90d9", entry.activeStroke ?? "#1f3a5f");

  const targets = sampleOnly ? [] : selectedObjs(entry);
  if (targets.length && !entry.readOnly) {
    entry.history?.record(
      asStroke ? `Sample Stroke → ${sampled.color}` : `Sample Fill → ${sampled.color}`,
    );
    for (const obj of targets) {
      if (asStroke) {
        if (obj.kind !== "bitmap" && obj.kind !== "group" && obj.kind !== "instance") {
          obj.stroke = {
            ...(obj.stroke ?? {
              color: sampled.color,
              width: 1,
              align: "center",
              cap: "butt",
              join: "miter",
              dash: null,
            }),
            color: sampled.color,
            width: Math.max(1, obj.stroke?.width ?? 1),
          };
        }
      } else if (
        obj.kind === "rect" ||
        obj.kind === "ellipse" ||
        obj.kind === "polygon" ||
        obj.kind === "path" ||
        obj.kind === "text"
      ) {
        obj.fill = { type: "solid", color: sampled.color };
      }
    }
    entry.statusHint = `Applied ${sampled.color} (${sampled.source}) to ${asStroke ? "stroke" : "fill"}`;
    renderAll(entry);
    scheduleSave(entry);
  } else {
    entry.statusHint = `Sampled ${sampled.color} from ${sampled.source}`;
    entry.view.setStatus(statusText(entry));
  }
}

function applyActiveFillColor(entry: BurstEntry, color: string): void {
  entry.activeFill = color;
  entry.view.setActiveColors(color, entry.activeStroke ?? "#1f3a5f");
  if (entry.readOnly || !entry.doc) return;
  const targets = selectedObjs(entry).filter(
    (o) =>
      o.kind === "rect" ||
      o.kind === "ellipse" ||
      o.kind === "polygon" ||
      o.kind === "path" ||
      o.kind === "text",
  );
  if (!targets.length) return;
  entry.history?.record(`Fill Color → ${color}`);
  for (const obj of targets) obj.fill = { type: "solid", color };
  renderAll(entry);
  scheduleSave(entry);
}

function applyActiveStrokeColor(entry: BurstEntry, color: string): void {
  entry.activeStroke = color;
  entry.view.setActiveColors(entry.activeFill ?? "#4a90d9", color);
  if (entry.readOnly || !entry.doc) return;
  const targets = selectedObjs(entry).filter(
    (o) => o.kind !== "bitmap" && o.kind !== "group" && o.kind !== "instance",
  );
  if (!targets.length) return;
  entry.history?.record(`Stroke Color → ${color}`);
  for (const obj of targets) {
    obj.stroke = {
      ...(obj.stroke ?? {
        color,
        width: 1,
        align: "center",
        cap: "butt",
        join: "miter",
        dash: null,
      }),
      color,
      width: Math.max(1, obj.stroke?.width ?? 1),
    };
  }
  renderAll(entry);
  scheduleSave(entry);
}

function swapActiveColors(entry: BurstEntry): void {
  const prevFill = entry.activeFill ?? "#4a90d9";
  const prevStroke = entry.activeStroke ?? "#1f3a5f";
  entry.activeFill = prevStroke;
  entry.activeStroke = prevFill;
  entry.view.setActiveColors(entry.activeFill, entry.activeStroke);
  if (entry.readOnly || !entry.doc) return;
  const targets = selectedObjs(entry);
  if (!targets.length) return;
  entry.history?.record("Swap Fill & Stroke");
  for (const obj of targets) {
    const fCol = objectRepresentativeColor({ ...obj, stroke: null });
    const sCol = obj.stroke?.color ?? null;
    if (
      sCol &&
      obj.kind !== "line" &&
      obj.kind !== "bitmap" &&
      obj.kind !== "group" &&
      obj.kind !== "instance"
    ) {
      obj.fill = { type: "solid", color: sCol };
    }
    if (fCol && obj.kind !== "bitmap" && obj.kind !== "group" && obj.kind !== "instance") {
      obj.stroke = {
        ...(obj.stroke ?? {
          color: fCol,
          width: 1,
          align: "center",
          cap: "butt",
          join: "miter",
          dash: null,
        }),
        color: fCol,
        width: Math.max(1, obj.stroke?.width ?? 1),
      };
    }
  }
  renderAll(entry);
  scheduleSave(entry);
}

// ── Duplicate, Copy/Cut/Paste, Flip ───────────────────────────────────
function duplicateSelection(entry: BurstEntry): void {
  const ordered = orderedSelection(entry);
  if (!ordered.length) return;
  const doc = documentFor(entry);
  entry.history?.record(`Duplicate ${objectsStepName(ordered)}`);
  const clones = ordered.map((o) => {
    const copy = cloneObject(doc, o, 10, 10);
    addToActiveLayer(entry, copy);
    return copy;
  });
  setSelection(
    entry,
    clones.map((c) => c.id),
  );
  scheduleSave(entry);
}

function copySelection(entry: BurstEntry): void {
  const ordered = orderedSelection(entry);
  if (!ordered.length) return;
  entry.clipboard = ordered.map((o) => structuredClone(o));
  entry.view.setClipboardState(entry.selectedIds.size > 0, true);
  entry.statusHint = `Copied ${objectsStepName(ordered)}`;
  entry.view.setStatus(statusText(entry));
}

function cutSelection(entry: BurstEntry): void {
  const ordered = orderedSelection(entry);
  if (!ordered.length) return;
  entry.clipboard = ordered.map((o) => structuredClone(o));
  deleteSelection(entry);
}

function pasteClipboard(entry: BurstEntry): void {
  const clip = entry.clipboard;
  if (!clip?.length) return;
  const doc = documentFor(entry);
  entry.history?.record(`Paste ${objectsStepName(clip)}`);
  const pasted = clip.map((o) => {
    const copy = cloneObject(doc, o, 12, 12);
    addToActiveLayer(entry, copy);
    return copy;
  });
  setSelection(
    entry,
    pasted.map((c) => c.id),
  );
  scheduleSave(entry);
}

function flipSelection(entry: BurstEntry, axis: "h" | "v"): void {
  const objs = selectedObjs(entry);
  if (!objs.length) return;
  entry.history?.record(
    `Flip ${objectsStepName(objs)} ${axis === "h" ? "Horizontally" : "Vertically"}`,
  );
  flipObjects(objs, axis);
  for (const o of objs) {
    const found = findById(documentFor(entry), o.id);
    if (found?.parents.length) syncAncestors(found.parents);
  }
  renderAll(entry);
  scheduleSave(entry);
}

// ── Canvas right-click context menu ───────────────────────────────────
function openCanvasContextMenu(entry: BurstEntry, x: number, y: number): void {
  const env = mountedEnvironmentOf(entry.win);
  if (!env) return;
  entry.win.activate();
  entry.view.canvas.focus();
  const cmd = (id: string) => entry.win.command(id)?.menuItem();
  const items: Menu[] = [];
  const push = (item: Menu | undefined) => {
    if (item) items.push(item);
  };
  push(cmd("edit.cut"));
  push(cmd("edit.copy"));
  push(cmd("edit.paste"));
  push(cmd("burst.duplicate"));
  push(cmd("burst.delete"));
  if (items.length) items.push(new Menu().separator());
  const arrangeItems = [
    cmd("burst.bring-to-front"),
    cmd("burst.bring-forward"),
    cmd("burst.send-backward"),
    cmd("burst.send-to-back"),
    new Menu().separator(),
    cmd("burst.group"),
    cmd("burst.ungroup"),
    new Menu().separator(),
    cmd("burst.flip-h"),
    cmd("burst.flip-v"),
  ].filter((item): item is Menu => item !== undefined);
  if (arrangeItems.length) items.push(new Menu("Arrange").replaceItems(arrangeItems));
  items.push(new Menu().separator());
  push(cmd("burst.zoom-in"));
  push(cmd("burst.zoom-out"));
  push(cmd("burst.zoom-actual"));
  push(cmd("burst.zoom-fit"));
  openContextMenu(x, y, new Menu("").replaceItems(items), env);
}

function moveLayerAction(entry: BurstEntry, dir: 1 | -1): void {
  if (entry.readOnly || entry.activeLayerId == null) return;
  const doc = documentFor(entry);
  const idx = layerIndex(doc, entry.activeLayerId);
  if (idx < 0 || idx + dir < 0 || idx + dir >= doc.layers.length) return;
  entry.history?.record(dir > 0 ? "Move Layer Up" : "Move Layer Down");
  moveLayer(doc, entry.activeLayerId, dir);
  renderAll(entry);
  scheduleSave(entry);
}

function renameLayerAction(entry: BurstEntry, layerId: BurstId): Promise<void> | undefined {
  if (entry.readOnly) return;
  const layer = documentFor(entry).layers.find((l) => l.id === layerId);
  if (!layer) return;
  return promptDialog("Layer name:", {
    parent: entry.win,
    title: "Rename Layer",
    defaultValue: layer.name ?? "",
  }).then((name: string | null) => {
    if (!name || name === layer.name) return;
    entry.history?.record(`Rename Layer → “${name}”`);
    layer.name = name;
    renderAll(entry);
    scheduleSave(entry);
  });
}

function renameObjectAction(entry: BurstEntry, id: BurstId): Promise<void> | undefined {
  if (entry.readOnly) return;
  const found = findById(documentFor(entry), id);
  if (!found) return;
  return promptDialog("Object name:", {
    parent: entry.win,
    title: "Rename Object",
    defaultValue: found.obj.name ?? "",
  }).then((name: string | null) => {
    if (!name || name === found.obj.name) return;
    entry.history?.record(`Rename Object → “${name}”`);
    found.obj.name = name;
    renderAll(entry);
    scheduleSave(entry);
  });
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
  for (const o of selectedObjs(entry)) {
    moveObj(o, dx, dy);
    const found = findById(documentFor(entry), o.id);
    if (found?.parents.length) syncAncestors(found.parents);
  }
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
  const collect = (list: BurstObj[]) => {
    for (const o of list) {
      if (entry.selectedIds.has(o.id)) out.push(o);
      if (o.kind === "group" && o.children?.length) collect(o.children);
    }
  };
  for (const layer of documentFor(entry).layers) collect(layer.objects);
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
