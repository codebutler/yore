// paint-window.ts — Paint's DOM driver. The view (view.ts) builds the toolbox/
// palette/statusbar as toolkit widgets and hands out ONE empty host box (the
// canvas-wrap) via `.hostEl()`; this file owns that element and everything
// genuinely DOM about a paint window: the stacked base/preview/cursor canvases,
// the resize handles, pointer drawing, the undo history, file load/save, and
// the collab canvas prep. It is DOM-free-*typed* (in the no-DOM gate) the same
// way stickies/cam are — every DOM global comes off `const g: any = globalThis`
// and every element/context is `any`, so no DOM type is ever named. Pure logic
// lives in paint-model.ts; index.ts drives the lifecycle over this driver + the
// shared mutable `entry`, which share.js also reads (entry.base/baseCtx/cursors/
// share) — so share.js stays untouched.

import {
  stampLine,
  strokeRect,
  strokeEllipse,
  floodFill as floodFillCtx,
  pickColorAt as pickColorAtCtx,
} from "../../pixel-draw.js";
import { createHistory, historyKeydown } from "../../undo-history.js";
import { markDocumentEdited } from "../../document-window.js";
import { readById, writeById, isWritablePath } from "../../vfs/index.js";
import { activateWindow } from "../../windows.js";
import { tooltip } from "../../tooltip.js";
import { isTextInput } from "../../keyboard.js";
import { newStrokeId } from "./strokes.js";
import type { PaintViewHandle } from "./view.ts";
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
} from "./paint-model.ts";

const g: any = globalThis;

// Flush pending debounced saves when the page unloads (reload/tab close). The
// one genuine `window` global Paint needs, parked here behind a callback (same
// as text-window.ts) so index.ts stays free of it.
export function bindPageHide(fn: () => void): () => void {
  g.addEventListener("pagehide", fn);
  return () => g.removeEventListener("pagehide", fn);
}

// The shared mutable per-window record. DOM-bearing fields are `any` (the
// no-DOM gate forbids naming HTMLCanvasElement etc). share.js reads/writes
// .base/.baseCtx/.cursors/.share/.win off this same object.
export interface PaintEntry {
  win: any;
  view: PaintViewHandle;
  driver: PaintDriver | null;
  id: string | null;
  path: string | null;
  base: any;
  baseCtx: any;
  preview: any;
  previewCtx: any;
  cursors: any;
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
  draft: any;
  history: any;
  saveTimer: ReturnType<typeof setTimeout> | null;
  share: any;
  shareMod: any;
  isPeer: boolean;
  readOnly: boolean;
  shareInfo: any;
  unfollow: (() => void) | null;
  ready?: Promise<void>;
}

export interface PaintDriver {
  ready: Promise<void>;
  setTool(tool: string): void;
  setSize(size: number): void;
  setFg(hex: string): void;
  setBg(hex: string): void;
  swapColors(): void;
  clearAll(): void;
  onKey(e: any): boolean;
  flushSave(): Promise<unknown> | void;
  scheduleSave(): void;
  loadInto(): Promise<void>;
  pushUndo(): void;
  /** PNG data URL of the current base canvas (collab baseline + revert). */
  snapshot(): string;
  /** Collab: normalize to the shared board size, keep the artist's pixels. */
  prepCanvas(): void;
  onShareStart(mod: any): void;
  onShareStop(mod: any): void;
  onShareStatus(s: any): void;
}

// Build the canvas machinery into `host` (the view's canvas-wrap) and return
// the driver. Mirrors the classic wirePaintWindow, minus the chrome (now
// widgets) — display updates go through `entry.view`, not querySelector.
export function createPaintDriver(host: unknown, entry: PaintEntry): PaintDriver {
  const wrap: any = host;
  const view = entry.view;

  const mkCanvas = (extra: string): any => {
    const c = g.document.createElement("canvas");
    c.width = 480;
    c.height = 320;
    c.style.cssText =
      "position:absolute;top:1px;left:1px;display:block;image-rendering:pixelated;image-rendering:crisp-edges;" +
      extra;
    return c;
  };
  const base = mkCanvas("cursor:var(--cursor-crosshair);touch-action:none;");
  const preview = mkCanvas("pointer-events:none;");
  const cursors = mkCanvas("pointer-events:none;");
  cursors.hidden = true;

  const outline = g.document.createElement("div");
  outline.style.cssText =
    "position:absolute;top:1px;left:1px;border:1px dashed rgb(var(--c-accent));box-sizing:border-box;pointer-events:none;z-index:4;";
  outline.hidden = true;

  const HANDLE_CURSOR: Record<string, string> = {
    right: "var(--cursor-ew-resize)",
    bottom: "var(--cursor-ns-resize)",
    corner: "var(--cursor-nwse-resize)",
  };
  const HANDLE_TIP: Record<string, string> = {
    right: "Resize width",
    bottom: "Resize height",
    corner: "Resize canvas",
  };
  const handles: any[] = ["right", "bottom", "corner"].map((edge) => {
    const h = g.document.createElement("div");
    h.dataset.edge = edge;
    h.style.cssText =
      "position:absolute;width:7px;height:7px;background:rgb(var(--c-fg) / 0.85);border:1px solid var(--bg-window);" +
      "box-sizing:content-box;z-index:5;touch-action:none;opacity:0;pointer-events:none;transition:opacity 80ms linear;cursor:" +
      HANDLE_CURSOR[edge];
    tooltip(h, HANDLE_TIP[edge]);
    return h;
  });

  wrap.append(base, preview, cursors, outline, ...handles);

  entry.base = base;
  entry.baseCtx = base.getContext("2d");
  entry.preview = preview;
  entry.previewCtx = preview.getContext("2d");
  entry.cursors = cursors;
  entry.baseCtx.imageSmoothingEnabled = false;
  entry.previewCtx.imageSmoothingEnabled = false;

  // White ground so saves/picks see solid pixels; replaced by loadInto if the
  // file already has bytes.
  entry.baseCtx.fillStyle = entry.bg;
  entry.baseCtx.fillRect(0, 0, base.width, base.height);

  // ── geometry ────────────────────────────────────────────────────────────
  function positionHandles(): void {
    const w = base.width;
    const h = base.height;
    for (const handle of handles) {
      const edge = handle.dataset.edge;
      if (edge === "right") {
        handle.style.left = CANVAS_INSET + w - HANDLE_HALF + "px";
        handle.style.top = CANVAS_INSET + Math.round(h / 2) - HANDLE_HALF + "px";
      } else if (edge === "bottom") {
        handle.style.left = CANVAS_INSET + Math.round(w / 2) - HANDLE_HALF + "px";
        handle.style.top = CANVAS_INSET + h - HANDLE_HALF + "px";
      } else {
        handle.style.left = CANVAS_INSET + w - HANDLE_HALF + "px";
        handle.style.top = CANVAS_INSET + h - HANDLE_HALF + "px";
      }
    }
  }

  function resizeCanvas(w: number, h: number): void {
    if (base.width !== w) base.width = w;
    if (base.height !== h) base.height = h;
    if (preview.width !== w) preview.width = w;
    if (preview.height !== h) preview.height = h;
    if (cursors.width !== w) cursors.width = w;
    if (cursors.height !== h) cursors.height = h;
    cursors.style.width = w + "px";
    cursors.style.height = h + "px";
    entry.baseCtx.imageSmoothingEnabled = false;
    entry.previewCtx.imageSmoothingEnabled = false;
    entry.history?.clear();
    positionHandles();
  }

  function preserveResize(w: number, h: number): void {
    if (entry.readOnly) return;
    pushUndo();
    const oldW = base.width;
    const oldH = base.height;
    const stash = entry.baseCtx.getImageData(0, 0, oldW, oldH);
    resizeCanvas(w, h);
    entry.baseCtx.fillStyle = entry.bg;
    entry.baseCtx.fillRect(0, 0, w, h);
    entry.baseCtx.putImageData(stash, 0, 0);
    scheduleSave();
  }

  function showOutline(w: number, h: number): void {
    outline.hidden = false;
    outline.style.width = w + "px";
    outline.style.height = h + "px";
  }

  function wireResize(): void {
    for (const handle of handles) {
      const edge = handle.dataset.edge;
      handle.addEventListener("pointerdown", (e: any) => {
        e.preventDefault();
        activateWindow(entry.win);
        handle.setPointerCapture(e.pointerId);
        const startW = base.width;
        const startH = base.height;
        const startX = e.clientX;
        const startY = e.clientY;
        let newW = startW;
        let newH = startH;
        for (const h of handles) h.style.opacity = "1";
        showOutline(newW, newH);
        const onMove = (ev: any) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (edge === "right" || edge === "corner") newW = clampDim(startW + dx);
          if (edge === "bottom" || edge === "corner") newH = clampDim(startH + dy);
          showOutline(newW, newH);
          view.setCoords(`${newW}, ${newH}`);
        };
        const onUp = (ev: any) => {
          handle.removeEventListener("pointermove", onMove);
          handle.removeEventListener("pointerup", onUp);
          handle.removeEventListener("pointercancel", onUp);
          handle.releasePointerCapture?.(ev.pointerId);
          outline.hidden = true;
          for (const h of handles) h.style.opacity = "0";
          if (newW !== startW || newH !== startH) preserveResize(newW, newH);
        };
        handle.addEventListener("pointermove", onMove);
        handle.addEventListener("pointerup", onUp);
        handle.addEventListener("pointercancel", onUp);
      });
    }
  }

  // Show a handle only when the pointer comes within HANDLE_NEAR_PX of it —
  // replaces the classic `.paint-handle.is-near` CSS with an inline toggle.
  function wireProximity(): void {
    let resizing = false;
    wrap.addEventListener("pointermove", (e: any) => {
      if (resizing) return;
      for (const h of handles) {
        const r = h.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height / 2);
        const near = dx * dx + dy * dy < HANDLE_NEAR_PX * HANDLE_NEAR_PX;
        h.style.opacity = near ? "1" : "0";
        h.style.pointerEvents = near ? "auto" : "none";
      }
    });
    wrap.addEventListener("pointerleave", () => {
      for (const h of handles) {
        h.style.opacity = "0";
        h.style.pointerEvents = "none";
      }
    });
    // Keep handles interactive while resizing (the resize handler sets a
    // capture, so proximity toggling is paused for that drag).
    for (const h of handles) {
      h.addEventListener("pointerdown", () => (resizing = true));
      g.addEventListener("pointerup", () => (resizing = false));
    }
  }

  // ── persistence ───────────────────────────────────────────────────────
  async function loadInto(): Promise<void> {
    let body = "";
    try {
      const rec = await readById(entry.id);
      body = rec.body || "";
    } catch {
      body = "";
    }
    if (!body) return;
    await new Promise<void>((resolve) => {
      const img = new g.Image();
      img.onload = () => {
        try {
          resizeCanvas(img.naturalWidth, img.naturalHeight);
          entry.baseCtx.fillStyle = entry.bg;
          entry.baseCtx.fillRect(0, 0, base.width, base.height);
          entry.baseCtx.drawImage(img, 0, 0);
        } catch (err) {
          console.error("[paint] draw failed:", err);
        }
        resolve();
      };
      img.onerror = () => resolve();
      img.src = body;
    });
  }

  function flushSave(): Promise<unknown> | void {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!entry.base || !entry.path) return;
    if (!isWritablePath(entry.path)) return;
    if (entry.share) return;
    const body = base.toDataURL("image/png");
    return writeById(entry.id, { type: "image", creator: "paint", body }).catch((err: unknown) => {
      console.error("[paint] save failed:", err);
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
    entry.baseCtx.fillStyle = entry.bg;
    entry.baseCtx.fillRect(0, 0, base.width, base.height);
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
    entry.previewCtx.clearRect(0, 0, preview.width, preview.height);
  }

  // ── pointer drawing ──────────────────────────────────────────────────────
  function px(e: any): { x: number; y: number } {
    const r = base.getBoundingClientRect();
    return {
      x: Math.floor(((e.clientX - r.left) * base.width) / r.width),
      y: Math.floor(((e.clientY - r.top) * base.height) / r.height),
    };
  }
  function activeColor(): string {
    return entry.button === 2 ? entry.bg : entry.fg;
  }
  function startDraft(tool: string, color: string, size: number): any {
    if (!entry.share) return null;
    return { strokeId: newStrokeId(), tool, color, size };
  }
  function broadcastDraft(draft: any): void {
    if (entry.share && entry.shareMod) entry.shareMod.broadcastStroke(entry, draft);
  }

  function onPointerDown(e: any): void {
    if (entry.readOnly) return;
    if (e.button !== 0 && e.button !== 2) return;
    base.setPointerCapture(e.pointerId);
    entry.drawing = true;
    entry.button = e.button;
    const { x, y } = px(e);
    entry.startX = entry.lastX = x;
    entry.startY = entry.lastY = y;
    const color = activeColor();

    if (entry.tool === "picker") {
      const c = pickColorAtCtx(entry.baseCtx, x, y);
      if (entry.button === 2) setBg(c);
      else setFg(c);
      entry.drawing = false;
      return;
    }
    if (entry.tool === "fill") {
      pushUndo();
      floodFillCtx(entry.baseCtx, x, y, color);
      entry.drawing = false;
      if (entry.share) broadcastDraft({ tool: "fill", color, size: 1, point: { x, y } });
      return;
    }
    pushUndo();
    if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
      const size = entry.tool === "pencil" ? 1 : entry.size;
      const c = entry.tool === "eraser" ? entry.bg : color;
      stampLine(entry.baseCtx, x, y, x, y, c, size);
      if (entry.share) {
        entry.draft = startDraft(entry.tool, entry.tool === "eraser" ? "#ffffff" : color, size);
        entry.draft.points = [{ x, y }];
      }
      return;
    }
    if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
      if (entry.share) {
        entry.draft = startDraft(entry.tool, color, entry.size);
        entry.draft.start = { x, y };
        entry.draft.end = { x, y };
      }
    }
  }

  function onPointerMove(e: any): void {
    const { x, y } = px(e);
    view.setCoords(`${x}, ${y}`);
    if (entry.share && entry.shareMod) entry.shareMod.broadcastCursor(entry, x, y);
    if (!entry.drawing) return;
    const color = activeColor();

    if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
      const size = entry.tool === "pencil" ? 1 : entry.size;
      const c = entry.tool === "eraser" ? entry.bg : color;
      stampLine(entry.baseCtx, entry.lastX, entry.lastY, x, y, c, size);
      if (entry.draft) entry.draft.points.push({ x, y });
      entry.lastX = x;
      entry.lastY = y;
      return;
    }
    clearPreview();
    if (entry.tool === "line") {
      stampLine(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
    } else if (entry.tool === "rect") {
      strokeRect(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
    } else if (entry.tool === "ellipse") {
      strokeEllipse(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
    }
    if (entry.draft) entry.draft.end = { x, y };
  }

  function onPointerUp(e: any): void {
    if (!entry.drawing) return;
    entry.drawing = false;
    base.releasePointerCapture?.(e.pointerId);
    if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
      entry.baseCtx.drawImage(preview, 0, 0);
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
    base.style.cursor =
      tool === "fill"
        ? "var(--cursor-cell)"
        : tool === "picker"
          ? "var(--cursor-copy)"
          : tool === "eraser"
            ? "var(--cursor-not-allowed)"
            : "var(--cursor-crosshair)";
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

  function onKey(e: any): boolean {
    if (isTextInput(e)) return false;
    if (e.metaKey || e.ctrlKey) return historyKeydown(entry.history, e) ? true : false;
    if (e.altKey) return false;
    const k = e.key.toLowerCase();
    if (TOOL_KEYS[k]) {
      setTool(TOOL_KEYS[k]);
      return true;
    }
    if (k === "delete" || k === "backspace") {
      clearAll();
      return true;
    }
    return false;
  }

  // ── collab canvas prep (share.js drives status through these) ────────────
  function snapshot(): string {
    return base.toDataURL("image/png");
  }

  function prepCanvas(): void {
    flushSave();
    const stash = g.document.createElement("canvas");
    stash.width = base.width;
    stash.height = base.height;
    stash.getContext("2d").drawImage(base, 0, 0);
    resizeCanvas(SHARE_W, SHARE_H);
    entry.baseCtx.fillStyle = "#ffffff";
    entry.baseCtx.fillRect(0, 0, base.width, base.height);
    entry.baseCtx.drawImage(stash, 0, 0);
    clearPreview();
    setBg("#ffffff");
    cursors.width = base.width;
    cursors.height = base.height;
    cursors.style.width = base.width + "px";
    cursors.style.height = base.height + "px";
    cursors.hidden = false;
  }

  function onShareStart(mod: any): void {
    mod.startCursorLoop(entry, cursors);
  }
  function onShareStop(mod: any): void {
    mod.stopCursorLoop(entry, cursors);
    entry.shareMod = null;
    entry.readOnly = false;
    cursors.hidden = true;
    try {
      entry.shareInfo?.close();
    } catch {}
    entry.shareInfo = null;
    view.clearShareStatus();
    if (entry.isPeer) {
      try {
        entry.win.dataset.closed = "1";
      } catch {}
      import("../../window-actions.js").then(({ hideWindowGroup }) => hideWindowGroup(entry.win));
    } else {
      scheduleSave();
    }
  }
  function onShareStatus(s: any): void {
    const { role, state, memberCount, hostName, hostDocName } = s;
    view.setShareStatus({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    entry.readOnly = state !== "connected";
    if (hostDocName && entry.win) entry.win.setTitle(hostDocName);
  }

  // ── wire pointer + keyboard, seed defaults, build undo, load ─────────────
  base.addEventListener("pointerdown", (e: any) => {
    activateWindow(entry.win);
    onPointerDown(e);
  });
  base.addEventListener("pointermove", (e: any) => onPointerMove(e));
  base.addEventListener("pointerup", (e: any) => onPointerUp(e));
  base.addEventListener("pointercancel", (e: any) => onPointerUp(e));
  base.addEventListener("contextmenu", (e: any) => e.preventDefault());
  wireResize();
  wireProximity();
  positionHandles();
  entry.win.setKeyHandler((e: any) => onKey(e));

  const ready = (async () => {
    if (!entry.isPeer) await loadInto();
    entry.history = createHistory({
      snapshot: () => entry.baseCtx.getImageData(0, 0, base.width, base.height),
      restore: (img: any) => {
        entry.baseCtx.putImageData(img, 0, 0);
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

  const driver: PaintDriver = {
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
    prepCanvas,
    onShareStart,
    onShareStop,
    onShareStatus,
  };
  return driver;
}
