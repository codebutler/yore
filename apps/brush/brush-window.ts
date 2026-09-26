// brush-window.ts — Brush's canvas driver. The stacked artwork, preview, and
// cursor canvases plus resize affordances are regular toolkit widgets composed
// into the view's canvas Box. Artwork uses the host-owned real CanvasKit
// Surface; Brush owns and disposes only the Paint/Image values it creates.

import type { KeySample, PointerSample } from "../../sdk/platform/input.ts";
import {
  Box,
  Canvas,
  type Window,
  accentColor as accent,
  windowColor as bgWindow,
  foregroundColor as fg,
} from "../../sdk/gui/toolkit.ts";
import type {
  CanvasKitSurfaceReceipt,
  CanvasPixels,
} from "../../sdk/platform/renderer/canvas-values-contract.ts";
import { createHistory, historyKeydown } from "../../sdk/lib/history.ts";
import type { AppVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { createWindowInstanceKey } from "../../sdk/system/windows/internal/window-instance.ts";
import {
  applyStroke,
  clearBrushSurface,
  decodeBrushImage,
  encodeBrushSurface,
  fillBrushSurface,
  floodBrushSurface,
  newStrokeId,
  pickBrushColor,
  readBrushPixels,
  writeBrushPixels,
} from "./strokes.ts";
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

// The semantic window handle as Brush uses it. Document policy state is
// supplied by the app/runtime rather than redeclared here; Brush's per-window
// application record lives in the handle-keyed window instance registry.
export type BrushWin = Window;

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
// .baseSurface/.share/.win off this same object (its own structural slice).
export interface BrushEntry {
  win: BrushWin;
  view: BrushViewHandle;
  driver: BrushDriver | null;
  id: string | null;
  path: string | null;
  /** App lifecycle callback; keeps this graphics driver free of document-host imports. */
  markEdited(): void;
  /** Host-owned CanvasKit surface receipt used for local and remote replay. */
  baseSurface: CanvasKitSurfaceReceipt | null;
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
  flushSave(): Promise<void>;
  scheduleSave(): void;
  loadInto(): Promise<void>;
  pushUndo(): void;
  /** PNG data URL of the current base canvas (collab baseline + exports). */
  snapshot(): Promise<string>;
  /** The base canvas's backing-store size in pixels (PDF export page size). */
  canvasSize(): { width: number; height: number };
  /** Collab: normalize to the shared board size, keep the artist's pixels. */
  prepCanvas(): Promise<void>;
  onShareStart(mod: BrushShareModule): void;
  onShareStop(mod: BrushShareModule): void;
  onShareStatus(s: unknown): void;
}

interface BrushSaveClock {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

type BrushSaveEncoder = (surface: CanvasKitSurfaceReceipt) => string;

class BrushResizeRejectedError extends Error {
  constructor(cause: unknown) {
    super("Brush canvas resize was rejected", { cause });
    this.name = "BrushResizeRejectedError";
  }
}

function isExpectedCanvasAllocationRejection(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === "CanvasKit surface allocation failed" ||
      error.message === "Unable to create canvas presentation surface")
  );
}

const browserSaveClock: BrushSaveClock = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timer) => clearTimeout(timer),
};

// Build the canvas widgets into the view's canvas-wrap and return the driver.
export function createBrushDriver(
  wrap: Box,
  entry: BrushEntry,
  vfs: AppVfs,
  saveClock: BrushSaveClock = browserSaveClock,
  encodeSave: BrushSaveEncoder = encodeBrushSurface,
): BrushDriver {
  const view = entry.view;

  const mkCanvas = (profile: "skia" | "scene"): Canvas =>
    new Canvas(profile).backing(480, 320).w(480).h(320).absolute().top(1).left(1).pixelated();
  const base = mkCanvas("skia").cursor("crosshair").touchAction("none");
  const preview = mkCanvas("skia").pointerEvents("none");
  const cursors = mkCanvas("scene").pointerEvents("none").setHidden(true);
  let baseSurface: CanvasKitSurfaceReceipt | null = null;
  let previewSurface: CanvasKitSurfaceReceipt | null = null;
  let backingWidth = 480;
  let backingHeight = 320;

  function currentBase(): CanvasKitSurfaceReceipt {
    if (!baseSurface?.current()) throw new Error("Brush base surface is not ready");
    return baseSurface;
  }

  function currentPreview(): CanvasKitSurfaceReceipt {
    if (!previewSurface?.current()) throw new Error("Brush preview surface is not ready");
    return previewSurface;
  }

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

  wrap.children([base, preview, outline, ...handles.map(({ widget }) => widget)]);
  entry.baseSurface = null;

  // ── geometry ────────────────────────────────────────────────────────────
  function positionHandles(): void {
    const w = backingWidth;
    const h = backingHeight;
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
    if (w === backingWidth && h === backingHeight) return;
    // A multi-surface resize is one Brush transaction even though each host
    // surface allocates independently. Snapshot the two current generations,
    // then restore every generation that committed if a later surface fails.
    const oldWidth = backingWidth;
    const oldHeight = backingHeight;
    const oldBase = readBrushPixels(currentBase());
    const oldPreview = readBrushPixels(currentPreview());
    let previewChanged = false;
    let baseChanged = false;
    let cursorChanged = false;
    let phase: "base" | "preview" | "cursor" = "base";
    try {
      base.backing(w, h);
      baseChanged = true;
      baseSurface = base.skiaSurface();
      phase = "preview";
      preview.backing(w, h);
      previewChanged = true;
      previewSurface = preview.skiaSurface();
      phase = "cursor";
      cursors.setBacking(w, h);
      cursorChanged = true;
    } catch (error) {
      const rollbackFailures: unknown[] = [];
      if (phase !== "cursor") {
        try {
          const attempted = (phase === "base" ? base : preview).skiaSurface();
          const committed = attempted.surface.width() === w && attempted.surface.height() === h;
          if (phase === "base") baseChanged = committed;
          else previewChanged = committed;
        } catch (ownershipReadFailure) {
          rollbackFailures.push(ownershipReadFailure);
        }
      }
      const restore = (
        canvas: Canvas,
        changed: boolean,
        pixels: CanvasPixels | null,
      ): CanvasKitSurfaceReceipt => {
        if (changed) {
          try {
            canvas.backing(oldWidth, oldHeight);
          } catch (rollback) {
            rollbackFailures.push(rollback);
          }
        }
        let receipt: CanvasKitSurfaceReceipt;
        try {
          receipt = canvas.skiaSurface();
        } catch (rollback) {
          rollbackFailures.push(rollback);
          throw rollback;
        }
        if (pixels) {
          try {
            writeBrushPixels(receipt, pixels);
          } catch (rollback) {
            rollbackFailures.push(rollback);
          }
        }
        return receipt;
      };
      try {
        baseSurface = restore(base, baseChanged, baseChanged ? oldBase : null);
      } catch {}
      try {
        previewSurface = restore(preview, previewChanged, previewChanged ? oldPreview : null);
      } catch {}
      if (cursorChanged) {
        try {
          cursors.setBacking(oldWidth, oldHeight);
        } catch (rollback) {
          rollbackFailures.push(rollback);
        }
      }
      entry.baseSurface = baseSurface;
      if (rollbackFailures.length)
        throw new AggregateError(
          [error, ...rollbackFailures],
          "Brush canvas resize rollback failed",
          { cause: error },
        );
      if (isExpectedCanvasAllocationRejection(error)) throw new BrushResizeRejectedError(error);
      throw error;
    }
    entry.baseSurface = baseSurface;
    backingWidth = w;
    backingHeight = h;
    setCanvasBox(w, h);
    entry.history?.clear();
    positionHandles();
  }

  function preserveResize(w: number, h: number): void {
    if (entry.readOnly) return;
    pushUndo();
    const stash = readBrushPixels(currentBase());
    resizeCanvas(w, h);
    fillBrushSurface(currentBase(), entry.bg);
    writeBrushPixels(currentBase(), stash);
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
        button: number;
        startW: number;
        startH: number;
        startX: number;
        startY: number;
        newW: number;
        newH: number;
      } | null = null;
      const end = (ev: PointerSample): void => {
        if (!drag || ev.pointerId !== drag.pointerId || ev.button !== drag.button) return;
        outline.setHidden(true);
        for (const handle of handles) handle.widget.opacity(0);
        const { startW, startH, newW, newH } = drag;
        drag = null;
        resizing = false;
        if (newW !== startW || newH !== startH)
          try {
            preserveResize(newW, newH);
          } catch (error) {
            if (!(error instanceof BrushResizeRejectedError)) throw error;
            view.setStatus("Resize unavailable — canvas unchanged");
          }
      };
      const cancel = (ev: PointerSample): void => {
        if (!drag || ev.pointerId !== drag.pointerId) return;
        outline.setHidden(true);
        for (const handle of handles) handle.widget.opacity(0);
        drag = null;
        resizing = false;
      };
      widget.onPointerStream({
        capture: true,
        onDown(p: PointerSample) {
          if (drag) return;
          p.preventDefault();
          entry.win.activate();
          resizing = true;
          drag = {
            pointerId: p.pointerId,
            button: p.button,
            startW: backingWidth,
            startH: backingHeight,
            startX: p.clientX,
            startY: p.clientY,
            newW: backingWidth,
            newH: backingHeight,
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
        onCancel: cancel,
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
      const rec = await vfs.readById(entry.id!);
      body = rec.body || "";
    } catch {
      body = "";
    }
    if (!body) return;
    const target = currentBase();
    let image;
    try {
      // CanvasKit performs the actual decode before any published canvas
      // dimension or pixel changes. There is intentionally no browser Image
      // fallback with different validation semantics.
      image = decodeBrushImage(target.kit, body);
    } catch {
      return; // same silence as the classic img.onerror path
    }
    try {
      const width = image.width();
      const height = image.height();
      resizeCanvas(width, height);
      const resized = currentBase();
      fillBrushSurface(resized, entry.bg);
      resized.surface.getCanvas().drawImage(image, 0, 0);
      resized.present();
    } catch (err) {
      console.error("[brush] draw failed:", err);
    } finally {
      image.delete();
    }
  }

  let saveRevision = 0;
  let acceptedSaveRevision = 0;
  let saveTail: Promise<void> = Promise.resolve();
  let saveFailure: { revision: number; error: unknown } | null = null;

  function recordSaveFailure(revision: number, error: unknown): void {
    if (!saveFailure || saveFailure.revision <= revision) saveFailure = { revision, error };
  }

  function acceptPendingSave(): Promise<void> {
    if (acceptedSaveRevision >= saveRevision) return saveTail;
    const revision = saveRevision;
    acceptedSaveRevision = revision;
    if (!entry.path || !entry.id || !vfs.isWritablePath(entry.path) || entry.share) return saveTail;
    const id = entry.id;
    let body: string;
    try {
      // Snapshot and CanvasKit PNG encoding complete synchronously before the
      // window can release its host-owned surface. The immutable body is then
      // serialized behind every previously accepted write.
      body = encodeSave(currentBase());
    } catch (error) {
      // Capturing a newer immutable snapshot failed, but every older accepted
      // write still owns the VFS until it settles. Chain the exact capture
      // failure after that tail instead of replacing it; an older write's
      // eventual rejection cannot overwrite this newer revision's failure.
      recordSaveFailure(revision, error);
      const failed = saveTail.then(
        () => {
          throw error;
        },
        () => {
          throw error;
        },
      );
      void failed.catch(() => {});
      saveTail = failed;
      return failed;
    }
    const previous = saveTail.catch(() => {});
    const accepted = previous
      .then(async () => {
        await vfs.writeById(id, { type: "image", creator: "brush", body });
      })
      .then(
        () => {
          if (saveFailure && saveFailure.revision <= revision) saveFailure = null;
        },
        (error: unknown) => {
          recordSaveFailure(revision, error);
          throw error;
        },
      );
    // Debounce callbacks cannot return their promise to the timer host. Keep
    // the exact rejection on saveTail for close/quit while observing it here
    // so it never becomes an ambient unhandled rejection.
    void accepted.catch(() => {});
    saveTail = accepted;
    return accepted;
  }

  async function flushSave(): Promise<void> {
    if (entry.saveTimer) {
      saveClock.clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    await acceptPendingSave();
    if (saveFailure) throw saveFailure.error;
  }

  function scheduleSave(): void {
    if (entry.share) return;
    entry.markEdited();
    saveRevision++;
    if (entry.saveTimer) saveClock.clearTimeout(entry.saveTimer);
    entry.saveTimer = saveClock.setTimeout(() => {
      entry.saveTimer = null;
      void acceptPendingSave();
    }, SAVE_DEBOUNCE_MS);
  }

  // ── undo ────────────────────────────────────────────────────────────────
  function pushUndo(): void {
    entry.history?.record();
    scheduleSave();
  }
  function clearAll(): void {
    if (entry.readOnly) return;
    pushUndo();
    fillBrushSurface(currentBase(), entry.bg);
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
    clearBrushSurface(currentPreview());
  }

  // ── pointer drawing ──────────────────────────────────────────────────────
  function px(p: PointerSample): { x: number; y: number } {
    const r = base.rect();
    return {
      x: Math.floor(((p.clientX - r.left) * backingWidth) / r.width),
      y: Math.floor(((p.clientY - r.top) * backingHeight) / r.height),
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

  let drawingPointer: { pointerId: number; button: number } | null = null;

  function onPointerDown(p: PointerSample, capture: () => void): void {
    if (entry.readOnly) return;
    if (p.button !== 0 && p.button !== 2) return;
    if (entry.drawing || drawingPointer) return;
    capture();
    entry.drawing = true;
    drawingPointer = { pointerId: p.pointerId, button: p.button };
    entry.button = p.button;
    const { x, y } = px(p);
    entry.startX = entry.lastX = x;
    entry.startY = entry.lastY = y;
    const color = activeColor();

    if (entry.tool === "picker") {
      const c = pickBrushColor(currentBase(), x, y);
      if (entry.button === 2) setBg(c);
      else setFg(c);
      entry.drawing = false;
      drawingPointer = null;
      return;
    }
    if (entry.tool === "fill") {
      pushUndo();
      floodBrushSurface(currentBase(), x, y, color);
      entry.drawing = false;
      drawingPointer = null;
      if (entry.share) broadcastDraft({ tool: "fill", color, size: 1, point: { x, y } });
      return;
    }
    if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
      pushUndo();
      const size = entry.tool === "pencil" ? 1 : entry.size;
      const c = entry.tool === "eraser" ? entry.bg : color;
      applyStroke(
        {
          tool: entry.tool === "eraser" ? "brush" : entry.tool,
          color: c,
          size,
          points: [{ x, y }],
        },
        currentBase(),
      );
      scheduleSave();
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
    if (!drawingPointer || p.pointerId !== drawingPointer.pointerId) return;
    const color = activeColor();

    if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
      const size = entry.tool === "pencil" ? 1 : entry.size;
      const c = entry.tool === "eraser" ? entry.bg : color;
      applyStroke(
        {
          tool: entry.tool === "eraser" ? "brush" : entry.tool,
          color: c,
          size,
          points: [
            { x: entry.lastX, y: entry.lastY },
            { x, y },
          ],
        },
        currentBase(),
      );
      scheduleSave();
      if (entry.draft) entry.draft.points!.push({ x, y });
      entry.lastX = x;
      entry.lastY = y;
      return;
    }
    clearPreview();
    if (entry.tool === "line") {
      applyStroke(
        {
          tool: "line",
          color,
          size: entry.size,
          start: { x: entry.startX, y: entry.startY },
          end: { x, y },
        },
        currentPreview(),
      );
    } else if (entry.tool === "rect") {
      applyStroke(
        {
          tool: "rect",
          color,
          size: entry.size,
          start: { x: entry.startX, y: entry.startY },
          end: { x, y },
        },
        currentPreview(),
      );
    } else if (entry.tool === "ellipse") {
      applyStroke(
        {
          tool: "ellipse",
          color,
          size: entry.size,
          start: { x: entry.startX, y: entry.startY },
          end: { x, y },
        },
        currentPreview(),
      );
    }
    entry.lastX = x;
    entry.lastY = y;
    if (entry.draft) entry.draft.end = { x, y };
  }

  function onPointerUp(p: PointerSample): void {
    if (
      !entry.drawing ||
      !drawingPointer ||
      p.pointerId !== drawingPointer.pointerId ||
      p.button !== drawingPointer.button
    )
      return;
    drawingPointer = null;
    entry.drawing = false;
    // (pointer capture is auto-released by the stream on up/cancel)
    if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
      pushUndo();
      applyStroke(
        {
          tool: entry.tool,
          color: activeColor(),
          size: entry.size,
          start: { x: entry.startX, y: entry.startY },
          end: { x: entry.lastX, y: entry.lastY },
        },
        currentBase(),
      );
      clearPreview();
      scheduleSave();
    }
    if (entry.draft) {
      broadcastDraft(entry.draft);
      entry.draft = null;
    }
  }

  function onPointerCancel(p: PointerSample): void {
    if (!entry.drawing || !drawingPointer || p.pointerId !== drawingPointer.pointerId) return;
    drawingPointer = null;
    entry.drawing = false;
    if (entry.tool === "line" || entry.tool === "rect" || entry.tool === "ellipse") {
      clearPreview();
      entry.draft = null;
      return;
    }
    // Freehand pixels are committed as they are drawn. Preserve them and make
    // this exact terminal state visible to the serialized save queue.
    scheduleSave();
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
    return Promise.resolve(encodeBrushSurface(currentBase()));
  }
  function canvasSize(): { width: number; height: number } {
    return { width: backingWidth, height: backingHeight };
  }

  async function prepCanvas(): Promise<void> {
    await flushSave();
    const stash = readBrushPixels(currentBase());
    resizeCanvas(SHARE_W, SHARE_H);
    fillBrushSurface(currentBase(), "#ffffff");
    writeBrushPixels(currentBase(), stash);
    clearPreview();
    setBg("#ffffff");
    // Re-assert (and clear) the cursor layer at the board size; its CSS box is
    // already the board's, set by the resizeCanvas above via setCanvasBox.
    cursors.backing(backingWidth, backingHeight).setHidden(false);
  }

  function onShareStart(mod: BrushShareModule): void {
    cursors.scene([]);
    if (cursors.parent !== wrap) wrap.child(cursors);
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
      import("../../sdk/system/windows.ts").then(({ hideWindowGroup }) => hideWindowGroup(entry.win));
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
      entry.win.activate();
      onPointerDown(p, () => ctl.capture());
    },
    onMove: onPointerMove,
    onUp: onPointerUp,
    onCancel: onPointerCancel,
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
    // Mount completion makes both host-owned CanvasKit surfaces borrowable.
    // Every resize below invalidates the prior receipt, so the driver always
    // reacquires before drawing again.
    await Promise.all([base.whenReady(), preview.whenReady()]);
    baseSurface = base.skiaSurface();
    previewSurface = preview.skiaSurface();
    entry.baseSurface = baseSurface;
    fillBrushSurface(baseSurface, entry.bg);
    clearBrushSurface(previewSurface);
    if (!entry.isPeer) await loadInto();
    entry.history = createHistory({
      snapshot: () => readBrushPixels(currentBase()),
      restore: (img: CanvasPixels) => {
        writeBrushPixels(currentBase(), img);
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
