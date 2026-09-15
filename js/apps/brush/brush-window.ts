// brush-window.ts — Brush's canvas driver. The stacked artwork, preview, and
// cursor canvases plus resize affordances are regular toolkit widgets composed
// into the view's canvas Box. Drawing uses the renderer-owned pixel editor
// capability and pointer capture stays inside Widget.onPointerStream.
//
// Save/snapshot uses a renderer-owned image value; native bitmap realization
// never crosses this driver.

import type { KeySample, PointerSample } from "../../../sdk/platform/input.ts";
import {
  Box,
  Canvas,
  type CanvasPixelEditor,
  accentColor as accent,
  windowColor as bgWindow,
  foregroundColor as fg,
} from "../../../sdk/gui/toolkit.ts";
import { decodeImage } from "../../../sdk/platform/canvas.ts";
import type {
  CanvasImage,
  CanvasPixels,
} from "../../../sdk/platform/renderer/canvas-values-contract.ts";
import { createHistory, historyKeydown } from "../../undo-history.ts";
import { markDocumentEdited, type DocWin } from "../../document-window.ts";
import { readById, writeById, isWritablePath } from "../../vfs/index.ts";
import { activateWindow } from "../../window-manager/index.ts";
import { createWindowInstanceKey } from "../../window-manager/window-instance.ts";
import { newStrokeId } from "./strokes.ts";
import type { BrushViewHandle } from "./view.ts";
import type { BrushShareState } from "./share.ts";
import {
  toolLabel,
  clampDim,
  SAVE_DEBOUNCE_MS,
  UNDO_LIMIT,
  SHARE_W,
  SHARE_H,
  CANVAS_INSET,
  HANDLE_HALF,
  HANDLE_NEAR_PX,
  TOOL_KEYS,
} from "./brush-model.ts";

// The yore-window handle as Brush uses it — the shared document-window shape
// (js/document-window.ts's DocWin carries document policy state externally; no local
// redeclaration) plus the members Brush drives that DocWin leaves optional or
// doesn't model Brush's per-window application record; that record lives in
// the handle-keyed window instance registry.
export interface BrushWin extends DocWin {}

// Structural slice of the lazily-imported collab module (./share.ts) the
// driver calls through — index.ts stashes the module on entry.shareMod.
export interface BrushShareModule {
  broadcastStroke(entry: BrushEntry, stroke: BrushDraft): Promise<void>;
  broadcastCursor(entry: BrushEntry, x: number, y: number): void;
  stopSharing(entry: BrushEntry): Promise<void>;
  startCursorLoop(entry: BrushEntry, cursors: Canvas): void;
  stopCursorLoop(entry: BrushEntry, cursors: Canvas): void;
}
export interface BrushShareInfo {
  open(): void;
  toggle(): void;
  update(s: unknown): void;
  close(): void;
}
export interface BrushDraft {
  strokeId?: string;
  tool: string;
  color: string;
  size: number;
  points?: Array<{ x: number; y: number }>;
  start?: { x: number; y: number };
  end?: { x: number; y: number };
  point?: { x: number; y: number };
  /** `tool: "image"` — full-canvas baseline blit (data URL), collab-only. */
  dataURL?: string;
}

// The shared mutable per-window record. share.ts reads/writes
// .baseEditor/.share/.win off this same object (its own structural slice).
export interface BrushEntry {
  win: BrushWin;
  view: BrushViewHandle;
  driver: BrushDriver | null;
  id: string | null;
  path: string | null;
  /** Renderer-owned pixel editor used for local and remote stroke replay. */
  baseEditor: CanvasPixelEditor | null;
  tool: string;
  size: number;
  fg: string;
  bg: string;
  drawing: boolean;
  button: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  draft: BrushDraft | null;
  history: ReturnType<typeof createHistory> | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  share: BrushShareState | null;
  shareMod: BrushShareModule | null;
  isPeer: boolean;
  readOnly: boolean;
  shareInfo: BrushShareInfo | null;
  unfollow: (() => void) | null;
  ready?: Promise<void>;
}

export const brushWindowInstanceKey = createWindowInstanceKey<BrushEntry>("brush");

export interface BrushDriver {
  ready: Promise<void>;
  setTool(tool: string): void;
  setSize(size: number): void;
  setFg(hex: string): void;
  setBg(hex: string): void;
  swapColors(): void;
  clearAll(): void;
  onKey(k: KeySample): boolean;
  flushSave(): Promise<unknown> | void;
  scheduleSave(): void;
  loadInto(): Promise<void>;
  pushUndo(): void;
  /** PNG data URL of the current base canvas (collab baseline + exports).
   *  Async: the bitmap is snapshotted at call time, encoded off a Blob. */
  snapshot(): Promise<string>;
  /** The base canvas's backing-store size in pixels (PDF export page size). */
  canvasSize(): { width: number; height: number };
  /** Collab: normalize to the shared board size, keep the artist's pixels. */
  prepCanvas(): void;
  onShareStart(mod: BrushShareModule): void;
  onShareStop(mod: BrushShareModule): void;
  onShareStatus(s: unknown): void;
}

// Build the canvas widgets into the view's canvas-wrap and return the driver.
export function createBrushDriver(wrap: Box, entry: BrushEntry): BrushDriver {
  const view = entry.view;

  const mkCanvas = (): Canvas =>
    new Canvas().backing(480, 320).w(480).h(320).absolute().top(1).left(1).pixelated();
  const base = mkCanvas().cursor("crosshair").touchAction("none");
  const preview = mkCanvas().pointerEvents("none");
  const cursors = mkCanvas().pointerEvents("none").setHidden(true);

  const outline = new Box()
    .absolute()
    .top(1)
    .left(1)
    .border(accent(), 1, "dashed")
    .boxBorder()
    .pointerEvents("none")
    .z(4)
    .setHidden(true);

  const HANDLE_CURSOR = {
    right: "ew-resize",
    bottom: "ns-resize",
    corner: "nwse-resize",
  } as const;
  const HANDLE_TIP = {
    right: "Resize width",
    bottom: "Resize height",
    corner: "Resize canvas",
  };
  const handles = (["right", "bottom", "corner"] as const).map((edge) => {
    const widget = new Box()
      .absolute()
      .w(7)
      .h(7)
      .bg(fg(0.85))
      .border(bgWindow())
      .boxContent()
      .z(5)
      .touchAction("none")
      .opacity(0)
      .pointerEvents("none")
      .motion(["opacity"], 80, "linear")
      .cursor(HANDLE_CURSOR[edge])
      .tooltip(HANDLE_TIP[edge]);
    return { edge, widget };
  });

  wrap.children([base, preview, cursors, outline, ...handles.map(({ widget }) => widget)]);

  const baseEditor = base.pixelEditor();
  const previewEditor = preview.pixelEditor();
  entry.baseEditor = baseEditor;

  // White ground so saves/picks see solid pixels; replaced by loadInto if the
  // file already has bytes.
  baseEditor.fill(entry.bg);

  // ── geometry ────────────────────────────────────────────────────────────
  function positionHandles(): void {
    const w = baseEditor.width;
    const h = baseEditor.height;
    for (const { edge, widget } of handles) {
      if (edge === "right") {
        widget.left(CANVAS_INSET + w - HANDLE_HALF);
        widget.top(CANVAS_INSET + Math.round(h / 2) - HANDLE_HALF);
      } else if (edge === "bottom") {
        widget.left(CANVAS_INSET + Math.round(w / 2) - HANDLE_HALF);
        widget.top(CANVAS_INSET + h - HANDLE_HALF);
      } else {
        widget.left(CANVAS_INSET + w - HANDLE_HALF);
        widget.top(CANVAS_INSET + h - HANDLE_HALF);
      }
    }
  }

  // Keep the three stacked canvases' ON-SCREEN boxes equal to the artwork's
  // pixel dimensions (1 backing px == 1 CSS px — the classic invariant, where
  // writing the ELEMENT's width/height moved the layout box in the same task).
  // Control here is transferred offscreen, so the placeholder element's
  // intrinsic size only catches up to the renderer-owned bitmap at the NEXT frame
  // commit; anything that reads geometry in the meantime (positionHandles, the
  // resize outline, px()'s pointer→pixel mapping) would see a stale box for a
  // frame. Writing the CSS size makes it track synchronously again, and stops
  // the box depending on placeholder-propagation behaviour at all.
  function setCanvasBox(w: number, h: number): void {
    for (const canvas of [base, preview, cursors]) canvas.w(w).h(h);
  }

  function resizeCanvas(w: number, h: number): void {
    // Guarded per-dimension writes (a canvas dimension write CLEARS the
    // bitmap, so a same-size write must stay a no-op — the classic guards).
    baseEditor.resize(w, h);
    previewEditor.resize(w, h);
    cursors.setBacking(w, h);
    setCanvasBox(w, h);
    entry.history?.clear();
    positionHandles();
  }

  function preserveResize(w: number, h: number): void {
    if (entry.readOnly) return;
    pushUndo();
    const stash = baseEditor.readPixels();
    resizeCanvas(w, h);
    baseEditor.fill(entry.bg);
    baseEditor.writePixels(stash);
    scheduleSave();
  }

  function showOutline(w: number, h: number): void {
    outline.setHidden(false).w(w).h(h);
  }

  // True while a handle drag is in flight — pauses the proximity toggling
  // (the classic `resizing` flag; reset in the drag's own up/cancel, which
  // pointer capture makes reliable — the classic window-level pointerup
  // listener existed only as belt-and-braces for the same condition).
  let resizing = false;

  function wireResize(): void {
    for (const { edge, widget } of handles) {
      let drag: {
        pointerId: number;
        startW: number;
        startH: number;
        startX: number;
        startY: number;
        newW: number;
        newH: number;
      } | null = null;
      const end = (ev: PointerSample): void => {
        if (!drag || ev.pointerId !== drag.pointerId) return;
        outline.setHidden(true);
        for (const handle of handles) handle.widget.opacity(0);
        const { startW, startH, newW, newH } = drag;
        drag = null;
        resizing = false;
        if (newW !== startW || newH !== startH) preserveResize(newW, newH);
      };
      widget.onPointerStream({
        capture: true,
        onDown(p: PointerSample) {
          if (drag) return;
          p.preventDefault();
          activateWindow(entry.win);
          resizing = true;
          drag = {
            pointerId: p.pointerId,
            startW: baseEditor.width,
            startH: baseEditor.height,
            startX: p.clientX,
            startY: p.clientY,
            newW: baseEditor.width,
            newH: baseEditor.height,
          };
          for (const handle of handles) handle.widget.opacity(1);
          showOutline(drag.newW, drag.newH);
        },
        onMove(p: PointerSample) {
          if (!drag || p.pointerId !== drag.pointerId) return;
          const dx = p.clientX - drag.startX;
          const dy = p.clientY - drag.startY;
          if (edge === "right" || edge === "corner") drag.newW = clampDim(drag.startW + dx);
          if (edge === "bottom" || edge === "corner") drag.newH = clampDim(drag.startH + dy);
          showOutline(drag.newW, drag.newH);
          view.setCoords(`${drag.newW}, ${drag.newH}`);
        },
        onUp: end,
        onCancel: end,
      });
    }
  }

  // Show a handle only when the pointer comes within HANDLE_NEAR_PX of it —
  // replaces the classic `.paint-handle.is-near` CSS with an inline toggle.
  function wireProximity(): void {
    wrap.onPointerStream({
      onMove(p) {
        if (resizing) return;
        for (const { widget } of handles) {
          const r = widget.rect();
          const dx = p.clientX - (r.left + r.width / 2);
          const dy = p.clientY - (r.top + r.height / 2);
          const near = dx * dx + dy * dy < HANDLE_NEAR_PX * HANDLE_NEAR_PX;
          widget.opacity(near ? 1 : 0).pointerEvents(near ? "auto" : "none");
        }
      },
    });
    wrap.onPointer((event) => {
      if (event.phase !== "leave") return;
      for (const { widget } of handles) widget.opacity(0).pointerEvents("none");
    });
  }

  // ── persistence ───────────────────────────────────────────────────────
  async function loadInto(): Promise<void> {
    let body = "";
    try {
      const rec = await readById(entry.id!);
      body = rec.body || "";
    } catch {
      body = "";
    }
    if (!body) return;
    let img: CanvasImage;
    try {
      img = await decodeImage(body);
    } catch {
      return; // same silence as the classic img.onerror path
    }
    try {
      resizeCanvas(img.width, img.height);
      baseEditor.fill(entry.bg);
      baseEditor.blitImage(img, 0, 0);
    } catch (err) {
      console.error("[brush] draw failed:", err);
    } finally {
      // Release any renderer-owned decode resources.
    }
  }

  function flushSave(): Promise<unknown> | void {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!entry.path || !entry.id) return;
    if (!isWritablePath(entry.path)) return;
    if (entry.share) return;
    // convertToBlob copies the bitmap synchronously at call time (so a
    // resize right after this call can't leak into the saved bytes) and
    // encodes async — the body persisted is the same PNG data URL the
    // classic toDataURL path wrote. Known consequence, called from the
    // `pagehide` flush: the IDB write is now kicked off an encode later
    // instead of inside the lifecycle callback, so a reload landing inside
    // the 600 ms save debounce can drop the last edit. The classic path
    // started the write synchronously but never guaranteed it committed
    // either; closing the gap properly needs a pre-encoded payload kept
    // current on every scheduleSave, which is a save-path restructure, not
    // a patch — left as a disclosed limitation.
    return Promise.resolve(baseEditor.snapshot().src)
      .then((body) => writeById(entry.id!, { type: "image", creator: "brush", body }))
      .catch((err: unknown) => {
        console.error("[brush] save failed:", err);
      });
  }

  function scheduleSave(): void {
    if (entry.share) return;
    markDocumentEdited(entry.win);
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(), SAVE_DEBOUNCE_MS);
  }

  // ── undo ────────────────────────────────────────────────────────────────
  function pushUndo(): void {
    entry.history?.record();
    scheduleSave();
  }
  function clearAll(): void {
    if (entry.readOnly) return;
    pushUndo();
    baseEditor.fill(entry.bg);
    if (entry.share && entry.shareMod) {
      entry.shareMod.broadcastStroke(entry, {
        strokeId: newStrokeId(),
        tool: "clear",
        color: "#ffffff",
        size: 1,
      });
    }
  }
  function clearPreview(): void {
    previewEditor.clear();
  }

  // ── pointer drawing ──────────────────────────────────────────────────────
  function px(p: PointerSample): { x: number; y: number } {
    const r = base.rect();
    return {
      x: Math.floor(((p.clientX - r.left) * baseEditor.width) / r.width),
      y: Math.floor(((p.clientY - r.top) * baseEditor.height) / r.height),
    };
  }
  function activeColor(): string {
    return entry.button === 2 ? entry.bg : entry.fg;
  }
  function startDraft(tool: string, color: string, size: number): BrushDraft | null {
    if (!entry.share) return null;
    return { strokeId: newStrokeId(), tool, color, size };
  }
  function broadcastDraft(draft: BrushDraft): void {
    if (entry.share && entry.shareMod) entry.shareMod.broadcastStroke(entry, draft);
  }

  function onPointerDown(p: PointerSample, capture: () => void): void {
    if (entry.readOnly) return;
    if (p.button !== 0 && p.button !== 2) return;
    capture();
    entry.drawing = true;
    entry.button = p.button;
    const { x, y } = px(p);
    entry.startX = entry.lastX = x;
    entry.startY = entry.lastY = y;
    const color = activeColor();

    if (entry.tool === "picker") {
      const c = baseEditor.pickColor(x, y);
      if (entry.button === 2) setBg(c);
      else setFg(c);
      entry.drawing = false;
      return;
    }
    if (entry.tool === "fill") {
      pushUndo();
      baseEditor.floodFill(x, y, color);
      entry.drawing = false;
      if (entry.share) broadcastDraft({ tool: "fill", color, size: 1, point: { x, y } });
      return;
    }
    pushUndo();
    if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
      const size = entry.tool === "pencil" ? 1 : entry.size;
      const c = entry.tool === "eraser" ? entry.bg : color;
      baseEditor.stampLine(x, y, x, y, c, size);
      if (entry.share) {
        entry.draft = startDraft(entry.tool, entry.tool === "eraser" ? "#ffffff" : color, size);
        entry.draft!.points = [{ x, y }];
      }
      return;
    }
    if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
      if (entry.share) {
        entry.draft = startDraft(entry.tool, color, entry.size);
        entry.draft!.start = { x, y };
        entry.draft!.end = { x, y };
      }
    }
  }

  function onPointerMove(p: PointerSample): void {
    const { x, y } = px(p);
    view.setCoords(`${x}, ${y}`);
    if (entry.share && entry.shareMod) entry.shareMod.broadcastCursor(entry, x, y);
    if (!entry.drawing) return;
    const color = activeColor();

    if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
      const size = entry.tool === "pencil" ? 1 : entry.size;
      const c = entry.tool === "eraser" ? entry.bg : color;
      baseEditor.stampLine(entry.lastX, entry.lastY, x, y, c, size);
      if (entry.draft) entry.draft.points!.push({ x, y });
      entry.lastX = x;
      entry.lastY = y;
      return;
    }
    clearPreview();
    if (entry.tool === "line") {
      previewEditor.stampLine(entry.startX, entry.startY, x, y, color, entry.size);
    } else if (entry.tool === "rect") {
      previewEditor.strokeRect(entry.startX, entry.startY, x, y, color, entry.size);
    } else if (entry.tool === "ellipse") {
      previewEditor.strokeEllipse(entry.startX, entry.startY, x, y, color, entry.size);
    }
    if (entry.draft) entry.draft.end = { x, y };
  }

  function onPointerUp(): void {
    if (!entry.drawing) return;
    entry.drawing = false;
    // (pointer capture is auto-released by the stream on up/cancel)
    if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
      baseEditor.overlayPixels(previewEditor.readPixels());
      clearPreview();
      scheduleSave();
    }
    if (entry.draft) {
      broadcastDraft(entry.draft);
      entry.draft = null;
    }
  }

  // ── tool / color state (display via the view) ────────────────────────────
  function setTool(tool: string): void {
    entry.tool = tool;
    base.cursor(
      tool === "fill"
        ? "cell"
        : tool === "picker"
          ? "copy"
          : tool === "eraser"
            ? "not-allowed"
            : "crosshair",
    );
    view.setActiveTool(tool); // also sets the statusbar to toolLabel(tool)
  }
  function setSize(size: number): void {
    entry.size = size;
    view.setActiveSize(size);
  }
  function setFg(hex: string): void {
    entry.fg = hex;
    view.setFg(hex);
  }
  function setBg(hex: string): void {
    entry.bg = hex;
    view.setBg(hex);
  }
  function swapColors(): void {
    const t = entry.fg;
    setFg(entry.bg);
    setBg(t);
  }

  function onKey(k: KeySample): boolean {
    if (k.inText) return false;
    if (k.meta || k.ctrl) return historyKeydown(entry.history!, k) ? true : false;
    if (k.alt) return false;
    const key = k.key.toLowerCase();
    if (TOOL_KEYS[key]) {
      setTool(TOOL_KEYS[key]);
      return true;
    }
    if (key === "delete" || key === "backspace") {
      clearAll();
      return true;
    }
    return false;
  }

  // ── collab canvas prep (share.ts drives status through these) ────────────
  function snapshot(): Promise<string> {
    return Promise.resolve(baseEditor.snapshot().src);
  }
  function canvasSize(): { width: number; height: number } {
    return { width: baseEditor.width, height: baseEditor.height };
  }

  function prepCanvas(): void {
    flushSave();
    const stash = baseEditor.readPixels();
    resizeCanvas(SHARE_W, SHARE_H);
    baseEditor.fill("#ffffff");
    baseEditor.writePixels(stash);
    clearPreview();
    setBg("#ffffff");
    // Re-assert (and clear) the cursor layer at the board size; its CSS box is
    // already the board's, set by the resizeCanvas above via setCanvasBox.
    cursors.backing(baseEditor.width, baseEditor.height).setHidden(false);
  }

  function onShareStart(mod: BrushShareModule): void {
    mod.startCursorLoop(entry, cursors);
  }
  function onShareStop(mod: BrushShareModule): void {
    mod.stopCursorLoop(entry, cursors);
    entry.shareMod = null;
    entry.readOnly = false;
    cursors.setHidden(true);
    try {
      entry.shareInfo?.close();
    } catch {}
    entry.shareInfo = null;
    view.clearShareStatus();
    if (entry.isPeer) {
      try {
        entry.win.setVisibility(false);
      } catch {}
      import("../../window-actions.ts").then(({ hideWindowGroup }) => hideWindowGroup(entry.win));
    } else {
      scheduleSave();
    }
  }
  function onShareStatus(sv: unknown): void {
    const s = sv as {
      role?: "host" | "peer";
      state?: string;
      memberCount?: number;
      hostName?: string;
      hostDocName?: string;
    };
    const { role, state, memberCount, hostName, hostDocName } = s;
    view.setShareStatus({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    entry.readOnly = state !== "connected";
    if (hostDocName && entry.win) entry.win.title(hostDocName);
  }

  // ── wire pointer + keyboard, seed defaults, build undo, load ─────────────
  base.onPointerStream({
    onDown(p, ctl) {
      activateWindow(entry.win);
      onPointerDown(p, () => ctl.capture());
    },
    onMove: onPointerMove,
    onUp: onPointerUp,
    onCancel: onPointerUp,
    onContextMenu: (p) => p.preventDefault(),
  });
  wireResize();
  wireProximity();
  positionHandles();
  // The semantic Window already owns the active-window key route. Adapt its
  // narrower key value to Brush's shared history sample without crossing back
  // to a native event or an opaque DOM handle.
  entry.win.onKey((k) =>
    onKey({
      kind: "down",
      key: k.key,
      code: "",
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: k.shift,
      alt: k.alt,
      ctrl: k.ctrl,
      meta: k.meta,
      inText: k.inText,
      composing: false,
      preventDefault: k.preventDefault,
      consume: k.preventDefault,
    }),
  );

  const ready = (async () => {
    if (!entry.isPeer) await loadInto();
    entry.history = createHistory({
      snapshot: () => baseEditor.readPixels(),
      restore: (img: CanvasPixels) => {
        baseEditor.writePixels(img);
        clearPreview();
        scheduleSave();
      },
      max: UNDO_LIMIT,
      enabled: () => !entry.readOnly && !entry.share,
    });
    setTool("pencil");
    setSize(1);
    setFg(entry.fg);
    setBg(entry.bg);
    view.setStatus(toolLabel("pencil"));
  })();

  const driver: BrushDriver = {
    ready,
    setTool,
    setSize,
    setFg,
    setBg,
    swapColors,
    clearAll,
    onKey,
    flushSave,
    scheduleSave,
    loadInto,
    pushUndo,
    snapshot,
    canvasSize,
    prepCanvas,
    onShareStart,
    onShareStop,
    onShareStatus,
  };
  return driver;
}
