// paint-window.ts — Paint's DOM driver. The view (view.ts) builds the toolbox/
// palette/statusbar as toolkit widgets and hands out ONE empty host box (the
// canvas-wrap) via `.hostEl()`; this file owns that element and everything
// genuinely DOM about a paint window: the stacked base/preview/cursor canvases,
// the resize handles, pointer drawing, the undo history, file load/save, and
// the collab canvas prep. DOM-typed driver: checked with the real `dom` lib
// by tsconfig.drivers.json (whose `files` list also exempts it from the no-DOM
// gate), zero `any` — `.hostEl()` elements are cast once at entry. Pure logic
// lives in paint-model.ts; index.ts drives the lifecycle over this driver + the
// shared mutable `entry`, which share.js also reads (entry.base/baseCtx/cursors/
// share) — so share.js stays untouched.

import {
  stampLine,
  strokeRect,
  strokeEllipse,
  floodFill as floodFillCtx,
  pickColorAt as pickColorAtCtx,
} from "../../pixel-draw.ts";
import { createHistory, historyKeydown } from "../../undo-history.ts";
import { markDocumentEdited, type DocWin } from "../../document-window.ts";
import { readById, writeById, isWritablePath } from "../../vfs/index.ts";
import { activateWindow } from "../../windows.ts";
import { tooltip } from "../../tooltip.ts";
import { isTextInput } from "../../keyboard.ts";
import { newStrokeId } from "./strokes.ts";
import { elOfHost, type HostEl } from "../../../sdk/platform/dom.ts";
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

// Flush pending debounced saves when the page unloads (reload/tab close). The
// one genuine `window` global Paint needs, parked here behind a callback (same
// as text-window.ts) so index.ts stays free of it.
export function bindPageHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}

// The yore-window handle as Paint uses it (setTitle/setKeyHandler/_history/
// _revert are stamped by app-mount / index.ts; the shared optional
// declarations live in js/types/globals.d.ts).
export interface PaintWin extends HTMLElement {
  setTitle(label: string): void;
  // Declared explicitly (not just inherited) so the DOM-free index.ts — which
  // the no-DOM gate compiles WITHOUT the dom lib, where the HTMLElement base
  // fails to resolve — still sees the members it drives on the opaque handle.
  dataset: Record<string, string | undefined>;
  _history?: DocWin["_history"];
  _revert?: DocWin["_revert"];
}

// Structural slices of the .js seams (share.js / share-dialogs.js /
// undo-history.js are checkJs:false).
export interface PaintShareModule {
  broadcastStroke(entry: PaintEntry, stroke: PaintDraft): void;
  broadcastCursor(entry: PaintEntry, x: number, y: number): void;
  stopSharing(entry: PaintEntry): unknown;
  startCursorLoop(entry: PaintEntry, cursors: HTMLCanvasElement): void;
  stopCursorLoop(entry: PaintEntry, cursors: HTMLCanvasElement): void;
}
export interface PaintShareInfo {
  open(): void;
  toggle(): void;
  update(s: unknown): void;
  close(): void;
}
export interface PaintDraft {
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

// The shared mutable per-window record. share.js reads/writes
// .base/.baseCtx/.cursors/.share/.win off this same object.
export interface PaintEntry {
  win: PaintWin;
  view: PaintViewHandle;
  driver: PaintDriver | null;
  id: string | null;
  path: string | null;
  base: HTMLCanvasElement | null;
  baseCtx: CanvasRenderingContext2D | null;
  preview: HTMLCanvasElement | null;
  previewCtx: CanvasRenderingContext2D | null;
  cursors: HTMLCanvasElement | null;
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
  draft: PaintDraft | null;
  history: ReturnType<typeof createHistory> | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  share: unknown;
  shareMod: PaintShareModule | null;
  isPeer: boolean;
  readOnly: boolean;
  shareInfo: PaintShareInfo | null;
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
  onKey(e: KeyboardEvent): boolean;
  flushSave(): Promise<unknown> | void;
  scheduleSave(): void;
  loadInto(): Promise<void>;
  pushUndo(): void;
  /** PNG data URL of the current base canvas (collab baseline + revert). */
  snapshot(): string;
  /** Collab: normalize to the shared board size, keep the artist's pixels. */
  prepCanvas(): void;
  onShareStart(mod: PaintShareModule): void;
  onShareStop(mod: PaintShareModule): void;
  onShareStatus(s: unknown): void;
}

// Build the canvas machinery into `host` (the view's canvas-wrap) and return
// the driver. Mirrors the classic wirePaintWindow, minus the chrome (now
// widgets) — display updates go through `entry.view`, not querySelector.
export function createPaintDriver(host: HostEl, entry: PaintEntry): PaintDriver {
  // A DOM-typed driver unwraps the TYPED host handle through platform's own
  // seam — `host as HTMLElement` no longer compiles, and that is the point:
  // the brand makes "where DOM ownership begins" a checked boundary rather
  // than a convention (see `.claude/rules/platform-layering.md`).
  const wrap = elOfHost(host).raw;
  const view = entry.view;

  const mkCanvas = (extra: string): HTMLCanvasElement => {
    const c = document.createElement("canvas");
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

  const outline = document.createElement("div");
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
  const handles: HTMLElement[] = ["right", "bottom", "corner"].map((edge) => {
    const h = document.createElement("div");
    h.dataset.edge = edge;
    h.style.cssText =
      "position:absolute;width:7px;height:7px;background:rgb(var(--c-fg) / 0.85);border:1px solid var(--bg-window);" +
      "box-sizing:content-box;z-index:5;touch-action:none;opacity:0;pointer-events:none;transition:opacity 80ms linear;cursor:" +
      HANDLE_CURSOR[edge];
    tooltip(h, HANDLE_TIP[edge]);
    return h;
  });

  wrap.append(base, preview, cursors, outline, ...handles);

  const baseCtx = base.getContext("2d")!;
  const previewCtx = preview.getContext("2d")!;
  entry.base = base;
  entry.baseCtx = baseCtx;
  entry.preview = preview;
  entry.previewCtx = previewCtx;
  entry.cursors = cursors;
  baseCtx.imageSmoothingEnabled = false;
  previewCtx.imageSmoothingEnabled = false;

  // White ground so saves/picks see solid pixels; replaced by loadInto if the
  // file already has bytes.
  baseCtx.fillStyle = entry.bg;
  baseCtx.fillRect(0, 0, base.width, base.height);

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
    baseCtx.imageSmoothingEnabled = false;
    previewCtx.imageSmoothingEnabled = false;
    entry.history?.clear();
    positionHandles();
  }

  function preserveResize(w: number, h: number): void {
    if (entry.readOnly) return;
    pushUndo();
    const oldW = base.width;
    const oldH = base.height;
    const stash = baseCtx.getImageData(0, 0, oldW, oldH);
    resizeCanvas(w, h);
    baseCtx.fillStyle = entry.bg;
    baseCtx.fillRect(0, 0, w, h);
    baseCtx.putImageData(stash, 0, 0);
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
      handle.addEventListener("pointerdown", (e: PointerEvent) => {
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
        const onMove = (ev: PointerEvent) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (edge === "right" || edge === "corner") newW = clampDim(startW + dx);
          if (edge === "bottom" || edge === "corner") newH = clampDim(startH + dy);
          showOutline(newW, newH);
          view.setCoords(`${newW}, ${newH}`);
        };
        const onUp = (ev: PointerEvent) => {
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
    wrap.addEventListener("pointermove", (e: PointerEvent) => {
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
      window.addEventListener("pointerup", () => (resizing = false));
    }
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
    await new Promise<void>((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          resizeCanvas(img.naturalWidth, img.naturalHeight);
          baseCtx.fillStyle = entry.bg;
          baseCtx.fillRect(0, 0, base.width, base.height);
          baseCtx.drawImage(img, 0, 0);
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
    if (!entry.base || !entry.path || !entry.id) return;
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
    baseCtx.fillStyle = entry.bg;
    baseCtx.fillRect(0, 0, base.width, base.height);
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
    previewCtx.clearRect(0, 0, preview.width, preview.height);
  }

  // ── pointer drawing ──────────────────────────────────────────────────────
  function px(e: PointerEvent): { x: number; y: number } {
    const r = base.getBoundingClientRect();
    return {
      x: Math.floor(((e.clientX - r.left) * base.width) / r.width),
      y: Math.floor(((e.clientY - r.top) * base.height) / r.height),
    };
  }
  function activeColor(): string {
    return entry.button === 2 ? entry.bg : entry.fg;
  }
  function startDraft(tool: string, color: string, size: number): PaintDraft | null {
    if (!entry.share) return null;
    return { strokeId: newStrokeId(), tool, color, size };
  }
  function broadcastDraft(draft: PaintDraft): void {
    if (entry.share && entry.shareMod) entry.shareMod.broadcastStroke(entry, draft);
  }

  function onPointerDown(e: PointerEvent): void {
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
      const c = pickColorAtCtx(baseCtx, x, y);
      if (entry.button === 2) setBg(c);
      else setFg(c);
      entry.drawing = false;
      return;
    }
    if (entry.tool === "fill") {
      pushUndo();
      floodFillCtx(baseCtx, x, y, color);
      entry.drawing = false;
      if (entry.share) broadcastDraft({ tool: "fill", color, size: 1, point: { x, y } });
      return;
    }
    pushUndo();
    if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
      const size = entry.tool === "pencil" ? 1 : entry.size;
      const c = entry.tool === "eraser" ? entry.bg : color;
      stampLine(baseCtx, x, y, x, y, c, size);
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

  function onPointerMove(e: PointerEvent): void {
    const { x, y } = px(e);
    view.setCoords(`${x}, ${y}`);
    if (entry.share && entry.shareMod) entry.shareMod.broadcastCursor(entry, x, y);
    if (!entry.drawing) return;
    const color = activeColor();

    if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
      const size = entry.tool === "pencil" ? 1 : entry.size;
      const c = entry.tool === "eraser" ? entry.bg : color;
      stampLine(baseCtx, entry.lastX, entry.lastY, x, y, c, size);
      if (entry.draft) entry.draft.points!.push({ x, y });
      entry.lastX = x;
      entry.lastY = y;
      return;
    }
    clearPreview();
    if (entry.tool === "line") {
      stampLine(previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
    } else if (entry.tool === "rect") {
      strokeRect(previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
    } else if (entry.tool === "ellipse") {
      strokeEllipse(previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
    }
    if (entry.draft) entry.draft.end = { x, y };
  }

  function onPointerUp(e: PointerEvent): void {
    if (!entry.drawing) return;
    entry.drawing = false;
    base.releasePointerCapture?.(e.pointerId);
    if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
      baseCtx.drawImage(preview, 0, 0);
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

  function onKey(e: KeyboardEvent): boolean {
    if (isTextInput(e)) return false;
    if (e.metaKey || e.ctrlKey) return historyKeydown(entry.history!, e) ? true : false;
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
    const stash = document.createElement("canvas");
    stash.width = base.width;
    stash.height = base.height;
    stash.getContext("2d")!.drawImage(base, 0, 0);
    resizeCanvas(SHARE_W, SHARE_H);
    baseCtx.fillStyle = "#ffffff";
    baseCtx.fillRect(0, 0, base.width, base.height);
    baseCtx.drawImage(stash, 0, 0);
    clearPreview();
    setBg("#ffffff");
    cursors.width = base.width;
    cursors.height = base.height;
    cursors.style.width = base.width + "px";
    cursors.style.height = base.height + "px";
    cursors.hidden = false;
  }

  function onShareStart(mod: PaintShareModule): void {
    mod.startCursorLoop(entry, cursors);
  }
  function onShareStop(mod: PaintShareModule): void {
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
    if (hostDocName && entry.win) entry.win.setTitle(hostDocName);
  }

  // ── wire pointer + keyboard, seed defaults, build undo, load ─────────────
  base.addEventListener("pointerdown", (e: PointerEvent) => {
    activateWindow(entry.win);
    onPointerDown(e);
  });
  base.addEventListener("pointermove", (e: PointerEvent) => onPointerMove(e));
  base.addEventListener("pointerup", (e: PointerEvent) => onPointerUp(e));
  base.addEventListener("pointercancel", (e: PointerEvent) => onPointerUp(e));
  base.addEventListener("contextmenu", (e: MouseEvent) => e.preventDefault());
  wireResize();
  wireProximity();
  positionHandles();
  entry.win.setKeyHandler!((e: KeyboardEvent) => onKey(e));

  const ready = (async () => {
    if (!entry.isPeer) await loadInto();
    entry.history = createHistory({
      snapshot: () => baseCtx.getImageData(0, 0, base.width, base.height),
      restore: (img: ImageData) => {
        baseCtx.putImageData(img, 0, 0);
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
