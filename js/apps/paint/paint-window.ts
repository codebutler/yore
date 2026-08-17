// paint-window.ts — Paint's canvas driver, DOM-FREE (#627 Phase 5 stage 6).
// The view (view.ts) builds the toolbox/palette/statusbar as toolkit widgets
// and hands out ONE empty host box (the canvas-wrap) via `.hostEl()`; this
// file owns that region through platform seams only: the stacked base/preview/
// cursor canvases ride `sdk/platform/canvas.ts` (`asCanvas` — a genuine
// `OffscreenCanvasRenderingContext2D` per the platform's typing trick), the
// resize handles/outline are `HTMLElement` nodes, pointer drawing is
// `onElementPointerStream` / `PointerSample`, and the window key handler is
// `setOpaqueWindowKeyHandler` / `KeySample` — no DOM type is named anywhere
// (checked by the no-DOM gate via tsconfig.nodom.json). Pure logic lives in
// paint-model.ts; index.ts drives the lifecycle over this driver + the shared
// mutable `entry`, which share.ts also reads (entry.baseCtx/share/win).
//
// Save/snapshot note: an offscreen-transferred canvas has no synchronous
// `toDataURL` — `convertToBlob` snapshots the bitmap at call time and encodes
// async, so `flushSave()`/`snapshot()` resolve the same PNG data-URL body the
// classic path produced, one microtask later.

import {
  setOpaqueWindowKeyHandler,
  type Host,
  type KeySample,
  type PointerSample,
  onElementPointerStream,
} from "../../../sdk/platform/dom.ts";
import { asCanvas, decodeImage } from "../../../sdk/platform/canvas.ts";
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
import { newStrokeId } from "./strokes.ts";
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

// Flush pending debounced saves when the page unloads (reload/tab close) —
// the platform's pagehide seam re-exported under Paint's historical name
// (same shape as text-window.ts).
export { onPageHide as bindPageHide } from "../../../sdk/platform/dom.ts";

// The yore-window handle as Paint uses it — the shared document-window shape
// (js/document-window.ts's DocWin carries dataset/_history/_revert; no local
// redeclaration) plus the members Paint drives that DocWin leaves optional or
// doesn't model (`_instance` has no shared home yet — it moves onto #874 W6's
// window-state accessors when those land).
export interface PaintWin extends DocWin {
  setTitle(label: string): void;
  getAttribute(name: string): string | null;
  classList: { contains(name: string): boolean };
  _instance?: PaintEntry;
}

// Structural slice of the lazily-imported collab module (./share.ts) the
// driver calls through — index.ts stashes the module on entry.shareMod.
export interface PaintShareModule {
  broadcastStroke(entry: PaintEntry, stroke: PaintDraft): void;
  broadcastCursor(entry: PaintEntry, x: number, y: number): void;
  stopSharing(entry: PaintEntry): unknown;
  startCursorLoop(entry: PaintEntry, cursorsCtx: OffscreenCanvasRenderingContext2D): void;
  stopCursorLoop(entry: PaintEntry, cursorsCtx: OffscreenCanvasRenderingContext2D): void;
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

// The shared mutable per-window record. share.ts reads/writes
// .baseCtx/.share/.win off this same object (its own structural slice).
export interface PaintEntry {
  win: PaintWin;
  view: PaintViewHandle;
  driver: PaintDriver | null;
  id: string | null;
  path: string | null;
  /** The base canvas's 2D context — share.ts replays remote strokes onto it.
   *  (The canvases themselves are driver-closure locals now; nothing outside
   *  the driver touches them.) */
  baseCtx: OffscreenCanvasRenderingContext2D | null;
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
  onShareStart(mod: PaintShareModule): void;
  onShareStop(mod: PaintShareModule): void;
  onShareStatus(s: unknown): void;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("failed to read blob"));
    reader.readAsDataURL(blob);
  });
}

// Build the canvas machinery into `host` (the view's canvas-wrap) and return
// the driver. Mirrors the classic wirePaintWindow, minus the chrome (now
// widgets) — display updates go through `entry.view`, not querySelector.
export function createPaintDriver(host: Host, entry: PaintEntry): PaintDriver {
  // A DOM-typed driver unwraps the TYPED host handle through platform's own
  // seam — `host as HTMLElement` no longer compiles, and that is the point:
  // the class's private constructor makes "where DOM ownership begins" a
  // checked boundary rather than a convention (see
  // `.claude/rules/platform-layering.md`).
  const wrap = host.node();
  const view = entry.view;

  const mkCanvas = (extra: Record<string, string>): HTMLElement => {
    const c = document.createElement("canvas");
    // Attributes set BEFORE the offscreen transfer so the placeholder (and
    // the transferred OffscreenCanvas) starts at the classic 480×320.
    c.setAttribute("width", "480");
    c.setAttribute("height", "320");
    // …and the matching CSS box, so the on-screen size never depends on the
    // placeholder's intrinsic size once control is transferred (see
    // setCanvasBox, which owns this invariant from here on).
    c.style.setProperty("width", "480px");
    c.style.setProperty("height", "320px");
    c.style.setProperty("position", "absolute");
    c.style.setProperty("top", "1px");
    c.style.setProperty("left", "1px");
    c.style.setProperty("display", "block");
    // Same fallback pair the classic cssText carried, in the same order.
    c.style.setProperty("image-rendering", "pixelated");
    c.style.setProperty("image-rendering", "crisp-edges");
    for (const [prop, value] of Object.entries(extra)) c.style.setProperty(prop, value);
    return c;
  };
  const baseEl = mkCanvas({ cursor: "var(--cursor-crosshair)", "touch-action": "none" });
  const previewEl = mkCanvas({ "pointer-events": "none" });
  const cursorsEl = mkCanvas({ "pointer-events": "none" });
  cursorsEl.hidden = true;

  const outline = document.createElement("div");
  outline.style.setProperty("position", "absolute");
  outline.style.setProperty("top", "1px");
  outline.style.setProperty("left", "1px");
  outline.style.setProperty("border", "1px dashed rgb(var(--c-accent))");
  outline.style.setProperty("box-sizing", "border-box");
  outline.style.setProperty("pointer-events", "none");
  outline.style.setProperty("z-index", "4");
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
    h.dataset["edge"] = edge;
    h.style.setProperty("position", "absolute");
    h.style.setProperty("width", "7px");
    h.style.setProperty("height", "7px");
    h.style.setProperty("background", "rgb(var(--c-fg) / 0.85)");
    h.style.setProperty("border", "1px solid var(--bg-window)");
    h.style.setProperty("box-sizing", "content-box");
    h.style.setProperty("z-index", "5");
    h.style.setProperty("touch-action", "none");
    h.style.setProperty("opacity", "0");
    h.style.setProperty("pointer-events", "none");
    h.style.setProperty("transition", "opacity 80ms linear");
    h.style.setProperty("cursor", HANDLE_CURSOR[edge]);
    tooltip(h, HANDLE_TIP[edge]);
    return h;
  });

  wrap.append(baseEl);
  wrap.append(previewEl);
  wrap.append(cursorsEl);
  wrap.append(outline);
  for (const h of handles) wrap.append(h);

  const base = asCanvas(baseEl);
  const preview = asCanvas(previewEl);
  const cursors = asCanvas(cursorsEl);
  const baseCtx = base.ctx();
  const previewCtx = preview.ctx();
  const cursorsCtx = cursors.ctx();
  entry.baseCtx = baseCtx;
  baseCtx.imageSmoothingEnabled = false;
  previewCtx.imageSmoothingEnabled = false;

  // White ground so saves/picks see solid pixels; replaced by loadInto if the
  // file already has bytes.
  baseCtx.fillStyle = entry.bg;
  baseCtx.fillRect(0, 0, baseCtx.canvas.width, baseCtx.canvas.height);

  // ── geometry ────────────────────────────────────────────────────────────
  function positionHandles(): void {
    const w = baseCtx.canvas.width;
    const h = baseCtx.canvas.height;
    for (const handle of handles) {
      const edge = handle.dataset["edge"];
      if (edge === "right") {
        handle.style.setProperty("left", CANVAS_INSET + w - HANDLE_HALF + "px");
        handle.style.setProperty("top", CANVAS_INSET + Math.round(h / 2) - HANDLE_HALF + "px");
      } else if (edge === "bottom") {
        handle.style.setProperty("left", CANVAS_INSET + Math.round(w / 2) - HANDLE_HALF + "px");
        handle.style.setProperty("top", CANVAS_INSET + h - HANDLE_HALF + "px");
      } else {
        handle.style.setProperty("left", CANVAS_INSET + w - HANDLE_HALF + "px");
        handle.style.setProperty("top", CANVAS_INSET + h - HANDLE_HALF + "px");
      }
    }
  }

  // Keep the three stacked canvases' ON-SCREEN boxes equal to the artwork's
  // pixel dimensions (1 backing px == 1 CSS px — the classic invariant, where
  // writing the ELEMENT's width/height moved the layout box in the same task).
  // Control here is transferred offscreen, so the placeholder element's
  // intrinsic size only catches up to the OffscreenCanvas at the NEXT frame
  // commit; anything that reads geometry in the meantime (positionHandles, the
  // resize outline, px()'s pointer→pixel mapping) would see a stale box for a
  // frame. Writing the CSS size makes it track synchronously again, and stops
  // the box depending on placeholder-propagation behaviour at all.
  function setCanvasBox(w: number, h: number): void {
    for (const el of [baseEl, previewEl, cursorsEl]) {
      el.style.setProperty("width", w + "px");
      el.style.setProperty("height", h + "px");
    }
  }

  function resizeCanvas(w: number, h: number): void {
    // Guarded per-dimension writes (a canvas dimension write CLEARS the
    // bitmap, so a same-size write must stay a no-op — the classic guards).
    if (baseCtx.canvas.width !== w) baseCtx.canvas.width = w;
    if (baseCtx.canvas.height !== h) baseCtx.canvas.height = h;
    if (previewCtx.canvas.width !== w) previewCtx.canvas.width = w;
    if (previewCtx.canvas.height !== h) previewCtx.canvas.height = h;
    if (cursorsCtx.canvas.width !== w) cursorsCtx.canvas.width = w;
    if (cursorsCtx.canvas.height !== h) cursorsCtx.canvas.height = h;
    setCanvasBox(w, h);
    baseCtx.imageSmoothingEnabled = false;
    previewCtx.imageSmoothingEnabled = false;
    entry.history?.clear();
    positionHandles();
  }

  function preserveResize(w: number, h: number): void {
    if (entry.readOnly) return;
    pushUndo();
    const oldW = baseCtx.canvas.width;
    const oldH = baseCtx.canvas.height;
    const stash = baseCtx.getImageData(0, 0, oldW, oldH);
    resizeCanvas(w, h);
    baseCtx.fillStyle = entry.bg;
    baseCtx.fillRect(0, 0, w, h);
    baseCtx.putImageData(stash, 0, 0);
    scheduleSave();
  }

  function showOutline(w: number, h: number): void {
    outline.hidden = false;
    outline.style.setProperty("width", w + "px");
    outline.style.setProperty("height", h + "px");
  }

  // True while a handle drag is in flight — pauses the proximity toggling
  // (the classic `resizing` flag; reset in the drag's own up/cancel, which
  // pointer capture makes reliable — the classic window-level pointerup
  // listener existed only as belt-and-braces for the same condition).
  let resizing = false;

  function wireResize(): void {
    for (const handle of handles) {
      const edge = handle.dataset["edge"];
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
        outline.hidden = true;
        for (const h of handles) h.style.setProperty("opacity", "0");
        const { startW, startH, newW, newH } = drag;
        drag = null;
        resizing = false;
        if (newW !== startW || newH !== startH) preserveResize(newW, newH);
      };
      onElementPointerStream(handle, {
        onDown(p, ctl) {
          if (drag) return;
          p.preventDefault();
          activateWindow(entry.win);
          ctl.capture();
          resizing = true;
          drag = {
            pointerId: p.pointerId,
            startW: baseCtx.canvas.width,
            startH: baseCtx.canvas.height,
            startX: p.clientX,
            startY: p.clientY,
            newW: baseCtx.canvas.width,
            newH: baseCtx.canvas.height,
          };
          for (const h of handles) h.style.setProperty("opacity", "1");
          showOutline(drag.newW, drag.newH);
        },
        onMove(p) {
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
    onElementPointerStream(wrap, {
      onMove(p) {
        if (resizing) return;
        for (const h of handles) {
          const r = h.getBoundingClientRect();
          const dx = p.clientX - (r.left + r.width / 2);
          const dy = p.clientY - (r.top + r.height / 2);
          const near = dx * dx + dy * dy < HANDLE_NEAR_PX * HANDLE_NEAR_PX;
          h.style.setProperty("opacity", near ? "1" : "0");
          h.style.setProperty("pointer-events", near ? "auto" : "none");
        }
      },
    });
    (() => {
      const controller = new AbortController();
      wrap.addEventListener(
        "pointerleave",
        () => {
          for (const h of handles) {
            h.style.setProperty("opacity", "0");
            h.style.setProperty("pointer-events", "none");
          }
        },
        { signal: controller.signal },
      );
      return () => controller.abort();
    })();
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
    let img: ImageBitmap;
    try {
      img = await decodeImage(body);
    } catch {
      return; // same silence as the classic img.onerror path
    }
    try {
      resizeCanvas(img.width, img.height);
      baseCtx.fillStyle = entry.bg;
      baseCtx.fillRect(0, 0, baseCtx.canvas.width, baseCtx.canvas.height);
      baseCtx.drawImage(img, 0, 0);
    } catch (err) {
      console.error("[paint] draw failed:", err);
    } finally {
      // The decoded bitmap holds its own (potentially large) memory until
      // closed — the machines backends' per-frame precedent.
      img.close();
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
    return baseCtx.canvas
      .convertToBlob({ type: "image/png" })
      .then(blobToDataUrl)
      .then((body) => writeById(entry.id!, { type: "image", creator: "paint", body }))
      .catch((err: unknown) => {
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
    baseCtx.fillRect(0, 0, baseCtx.canvas.width, baseCtx.canvas.height);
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
    previewCtx.clearRect(0, 0, previewCtx.canvas.width, previewCtx.canvas.height);
  }

  // ── pointer drawing ──────────────────────────────────────────────────────
  function px(p: PointerSample): { x: number; y: number } {
    const r = base.clientRect();
    return {
      x: Math.floor(((p.clientX - r.left) * baseCtx.canvas.width) / r.width),
      y: Math.floor(((p.clientY - r.top) * baseCtx.canvas.height) / r.height),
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

  function onPointerMove(p: PointerSample): void {
    const { x, y } = px(p);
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

  function onPointerUp(): void {
    if (!entry.drawing) return;
    entry.drawing = false;
    // (pointer capture is auto-released by the stream on up/cancel)
    if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
      baseCtx.drawImage(previewCtx.canvas, 0, 0);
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
    baseEl.style.setProperty(
      "cursor",
      tool === "fill"
        ? "var(--cursor-cell)"
        : tool === "picker"
          ? "var(--cursor-copy)"
          : tool === "eraser"
            ? "var(--cursor-not-allowed)"
            : "var(--cursor-crosshair)",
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
    return baseCtx.canvas.convertToBlob({ type: "image/png" }).then(blobToDataUrl);
  }
  function canvasSize(): { width: number; height: number } {
    return { width: baseCtx.canvas.width, height: baseCtx.canvas.height };
  }

  function prepCanvas(): void {
    flushSave();
    const stash = new OffscreenCanvas(baseCtx.canvas.width, baseCtx.canvas.height);
    const stashCtx = stash.getContext("2d");
    stashCtx?.drawImage(baseCtx.canvas, 0, 0);
    resizeCanvas(SHARE_W, SHARE_H);
    baseCtx.fillStyle = "#ffffff";
    baseCtx.fillRect(0, 0, baseCtx.canvas.width, baseCtx.canvas.height);
    baseCtx.drawImage(stash, 0, 0);
    clearPreview();
    setBg("#ffffff");
    // Re-assert (and clear) the cursor layer at the board size; its CSS box is
    // already the board's, set by the resizeCanvas above via setCanvasBox.
    cursors.setBacking(baseCtx.canvas.width, baseCtx.canvas.height);
    cursorsEl.hidden = false;
  }

  function onShareStart(mod: PaintShareModule): void {
    mod.startCursorLoop(entry, cursorsCtx);
  }
  function onShareStop(mod: PaintShareModule): void {
    mod.stopCursorLoop(entry, cursorsCtx);
    entry.shareMod = null;
    entry.readOnly = false;
    cursorsEl.hidden = true;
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
  onElementPointerStream(baseEl, {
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
  setOpaqueWindowKeyHandler(entry.win, (k) => onKey(k));

  const ready = (async () => {
    if (!entry.isPeer) await loadInto();
    entry.history = createHistory({
      snapshot: () => baseCtx.getImageData(0, 0, baseCtx.canvas.width, baseCtx.canvas.height),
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
    canvasSize,
    prepCanvas,
    onShareStart,
    onShareStop,
    onShareStatus,
  };
  return driver;
}
