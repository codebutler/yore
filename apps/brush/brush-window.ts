// brush-window.ts — Brush's canvas driver. The stacked artwork, preview, and
// cursor canvases plus resize affordances are regular toolkit widgets composed
// into the view's canvas Box. Artwork uses Painter and copied pixel values.

import { documentSaveFailed } from "../../sdk/system/documents.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import type { PointerSample } from "../../sdk/gui/toolkit.ts";
import {
  Artboard,
  Box,
  Canvas,
  VectorCanvas,
  type Window,
  signal,
  type ArtboardResize,
  type CanvasPixels,
} from "../../sdk/gui/toolkit.ts";
import {
  canvasDrawing,
  canvasSurfaceReady,
  claimCanvasDrawing,
  type CanvasDrawing,
} from "../../sdk/gui/canvas-surface.ts";
import { createHistory, type HistoryLabel } from "../../sdk/lib/history.ts";
import {
  documentSaves,
  documentUnreadable,
  isUndecidedSave,
} from "../../sdk/system/documents/saves.ts";
import type { AppVfs } from "../../sdk/system/files.ts";
import {
  createWindowInstanceKey,
  type WindowRevertOptions,
} from "../../sdk/system/windows/state.ts";
import {
  applyStroke,
  clearBrushSurface,
  decodeBrushImage,
  bytesFromImageSource,
  encodeBrushSurface,
  fillBrushSurface,
  fillPicture,
  newStrokeId,
  pickBrushColor,
  readBrushPixels,
  sharedPart,
  writeBrushPixels,
  type BoardSize,
  type StrokeEnvelope,
} from "./strokes.ts";
import { createSharedBoard, type SharedBoard } from "./shared-board.ts";
import type { BrushViewHandle } from "./view.ts";
import type { BrushShareState } from "./share.ts";
import {
  toolLabel,
  toolStepLabel,
  SAVE_DEBOUNCE_MS,
  UNDO_LIMIT,
  SHARE_W,
  SHARE_H,
  MIN_CANVAS_DIM,
  MAX_CANVAS_DIM,
} from "./brush-model.ts";
import type { ShareInfo } from "../../sdk/net/yorelink/share.ts";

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
  startCursorLoop(entry: BrushEntry, cursors: VectorCanvas): void;
  stopCursorLoop(entry: BrushEntry, cursors: VectorCanvas): void;
}
export type BrushShareInfo = Pick<ShareInfo, "open" | "toggle" | "update" | "close">;
export interface BrushDraft {
  strokeId?: string;
  tool: string;
  color: string;
  size: number;
  points?: Array<{ x: number; y: number }>;
  start?: { x: number; y: number };
  end?: { x: number; y: number };
  point?: { x: number; y: number };
  /** `tool: "image"` — full-board baseline blit (data URL), collab-only;
   *  `end` is the board's size. */
  dataURL?: string;
}

// The shared mutable per-window record. share.ts reads/writes
// .baseSurface/.share/.win off this same object (its own structural slice).
export interface BrushEntry {
  win: BrushWin;
  view: BrushViewHandle;
  driver: BrushDriver | null;
  id: string | null | undefined;
  path: string | null | undefined;
  /** App lifecycle callback; keeps this graphics driver free of document-host imports. */
  markEdited(): void;
  /** Persistent artwork used for local and remote replay. */
  baseSurface: CanvasDrawing | null;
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
  ready?: Promise<unknown>;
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
  fitToViewport(): void;
  flushSave(): Promise<void>;
  scheduleSave(): void;
  /** Somebody else drew on the shared board: the host's file gets it too. */
  remoteDrawn(): void;
  loadInto(options?: WindowRevertOptions): Promise<void>;
  pushUndo(label?: HistoryLabel): void;
  /** PNG data URL of the current base canvas (exports). */
  snapshot(): Promise<string>;
  /** Encoded PNG bytes for document export. */
  snapshotPng(): Uint8Array;
  /** The base canvas's backing-store size in pixels (PDF export page size). */
  canvasSize(): { width: number; height: number };
  /** Collab: a guest's window becomes the board. The host's picture stays as
   *  it is, and its file is kept as a version first. */
  prepCanvas(): Promise<void>;
  /** Collab: the part of the host's picture that is shared, and its size. */
  boardSnapshot(): Pick<BrushDraft, "dataURL" | "end">;
  /** Collab: the shared board of this window, drawn from this list. */
  shareBoard(strokes: () => readonly StrokeEnvelope[]): SharedBoard;
  onShareStart(mod: BrushShareModule): void;
  onShareStop(mod: BrushShareModule): void;
  onShareStatus(s: unknown): void;
}

interface BrushSaveClock {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

type BrushSaveEncoder = (surface: CanvasDrawing) => Uint8Array | string;

class BrushResizeRejectedError extends Error {
  constructor(cause: unknown) {
    super("Brush canvas resize was rejected", { cause });
    this.name = "BrushResizeRejectedError";
  }
}

function isSameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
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
  clearTimeout: (timer) => {
    clearTimeout(timer);
  },
};

// Detached callbacks retain original failures through Brush's diagnostic route.
function observeDetachedStroke(
  completion: Promise<void>,
  label = "[brush] stroke publish failed:",
): void {
  void completion.then(undefined, async (error: unknown) => {
    const logger: { error(...args: unknown[]): unknown } = console;
    try {
      await logger.error(label, error);
    } catch {
      // Diagnostic failure cannot create another detached rejection.
    }
  });
}

// Build the canvas widgets into the view's canvas-wrap and return the driver.
export function createBrushDriver(
  wrap: Artboard,
  entry: BrushEntry,
  vfs: AppVfs,
  saveClock: BrushSaveClock = browserSaveClock,
  encodeSave: BrushSaveEncoder = (surface) => surface.encodePng(),
): BrushDriver {
  const view = entry.view;

  const mobile = isMobile();
  const initialW = mobile ? 360 : 480;
  const initialH = 320;

  // The artwork and the stroke preview each claim persistent drawing storage;
  // the claim is made before mount so the renderer creates it with the canvas.
  const mkCanvas = (): Canvas =>
    claimCanvasDrawing(
      new Canvas()
        .backing(initialW, initialH)
        .w(initialW)
        .h(initialH)
        .absolute()
        .top(0)
        .left(0)
        .pixelated(),
    );
  const base = mkCanvas().cursor("crosshair").ownsTouch();
  const preview = mkCanvas().pointerEvents("none");
  // Peer cursors: shapes + name tags, not pixels — a VectorCanvas, not a
  // bitmap one, so share.ts never needs a drawing thread to paint them.
  const cursors = new VectorCanvas({ width: initialW, height: initialH, content: [], overlay: [] })
    .w(initialW)
    .h(initialH)
    .absolute()
    .top(0)
    .left(0)
    .pointerEvents("none")
    .setHidden(true);
  const clearCursors = (w: number, h: number) =>
    cursors.scene({ width: w, height: h, content: [], overlay: [] });
  let baseSurface: CanvasDrawing | null = null;
  let previewSurface: CanvasDrawing | null = null;
  let backingWidth = initialW;
  let backingHeight = initialH;

  function currentBase(): CanvasDrawing {
    if (!baseSurface) throw new Error("Brush base surface is not ready");
    return baseSurface;
  }

  function currentPreview(): CanvasDrawing {
    if (!previewSurface) throw new Error("Brush preview surface is not ready");
    return previewSurface;
  }

  // The artwork's size, in pixels (1 backing px == 1 CSS px). The artboard
  // positions its handles from it; a handle drag proposes a new one, applied
  // by preserveResize on commit.
  const artSize = signal({ width: initialW, height: initialH });
  const artwork = new Box().children([base, preview]);
  wrap
    .surface(artwork)
    .bindSurfaceSize(artSize)
    .resizable({
      min: { width: MIN_CANVAS_DIM, height: MIN_CANVAS_DIM },
      max: { width: MAX_CANVAS_DIM, height: MAX_CANVAS_DIM },
    })
    .onSurfaceResize((change: ArtboardResize) => {
      // Preview shows the proposed size. Cancel carries the size the drag
      // started from — the canvas never moved — so the status bar has to
      // follow it or it keeps the abandoned proposal.
      if (change.phase === "preview" || change.phase === "cancel")
        view.setCoords(`${String(change.width)}, ${String(change.height)}`);
      else if (change.width !== backingWidth || change.height !== backingHeight)
        try {
          preserveResize(change.width, change.height);
        } catch (error) {
          if (!(error instanceof BrushResizeRejectedError)) throw error;
          view.setStatus("Resize unavailable — canvas unchanged");
        }
    });

  entry.baseSurface = null;

  // ── geometry ────────────────────────────────────────────────────────────
  // Keep the three stacked canvases' ON-SCREEN boxes equal to the artwork's
  // pixel dimensions (1 backing px == 1 CSS px — the classic invariant, where
  // writing the ELEMENT's width/height moved the layout box in the same task).
  // Control here is transferred offscreen, so the placeholder element's
  // intrinsic size only catches up to the renderer-owned bitmap at the NEXT frame
  // commit; anything that reads geometry in the meantime (px()'s pointer→pixel
  // mapping) would see a stale box for a
  // frame. Writing the CSS size makes it track synchronously again, and stops
  // the box depending on placeholder-propagation behaviour at all.
  function setCanvasBox(w: number, h: number): void {
    for (const canvas of [base, preview, cursors]) canvas.w(w).h(h);
  }

  let fittedToView = false;
  function fitToViewport(): void {
    const r = wrap.rect();
    const availW = Math.max(120, Math.floor(r.width) - 20);
    const availH = Math.max(120, Math.floor(r.height) - 20);
    if (fittedToView) {
      fittedToView = false;
      setCanvasBox(backingWidth, backingHeight);
      artSize.set({ width: backingWidth, height: backingHeight });
      view.setStatus("Zoom: 100%");
      return;
    }
    const scale = Math.min(1, availW / backingWidth, availH / backingHeight);
    const dw = Math.max(1, Math.round(backingWidth * scale));
    const dh = Math.max(1, Math.round(backingHeight * scale));
    fittedToView = scale < 1;
    setCanvasBox(dw, dh);
    artSize.set({ width: dw, height: dh });
    view.setStatus(`Zoom: ${String(Math.round(scale * 100))}%`);
  }

  function resizeCanvas(w: number, h: number, reason: HistoryLabel = "Resize canvas"): void {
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
      baseSurface = canvasDrawing(base);
      phase = "preview";
      preview.backing(w, h);
      previewChanged = true;
      previewSurface = canvasDrawing(preview);
      phase = "cursor";
      clearCursors(w, h);
      cursorChanged = true;
    } catch (error) {
      const rollbackFailures: unknown[] = [];
      if (phase !== "cursor") {
        try {
          const attempted = canvasDrawing(phase === "base" ? base : preview);
          const committed = attempted.width === w && attempted.height === h;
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
      ): CanvasDrawing => {
        if (changed) {
          try {
            canvas.backing(oldWidth, oldHeight);
          } catch (rollback) {
            rollbackFailures.push(rollback);
          }
        }
        let receipt: CanvasDrawing;
        try {
          receipt = canvasDrawing(canvas);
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
          clearCursors(oldWidth, oldHeight);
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
    entry.history?.clear(reason);
    artSize.set({ width: w, height: h });
  }

  function preserveResize(w: number, h: number): void {
    if (entry.readOnly) return;
    pushUndo("Resize canvas");
    const stash = readBrushPixels(currentBase());
    resizeCanvas(w, h);
    fillBrushSurface(currentBase(), entry.bg);
    writeBrushPixels(currentBase(), stash);
    scheduleSave();
  }

  // ── persistence ───────────────────────────────────────────────────────
  /** The file as this window last read or wrote it. */
  const saves = documentSaves(
    entry.win,
    async (bytes: Uint8Array, to) => {
      if (!entry.id) throw new TypeError("Brush document has no file id");
      const blob = new Blob([bytes.slice().buffer], { type: "image/png" });
      const file = await vfs.writeById(
        entry.id,
        { type: "image", creator: "brush", blob, mime: "image/png", size: blob.size },
        to,
      );
      inFile = bytes;
      return file;
    },
    {
      file: entry.id,
      isBusy: () => entry.drawing || drawingPointer !== null,
      holds: () => (unreadable || entry.win.isClosed() ? undefined : encodeBoard()),
    },
  );
  /** The file holds something Brush cannot show: it is left as it is. */
  let unreadable = false;
  /** The picture's bytes as this window last read or wrote them. */
  let inFile: Uint8Array | null = null;

  function encodeBoard(): Uint8Array {
    const encoded = encodeSave(currentBase());
    return typeof encoded === "string" ? bytesFromImageSource(encoded) : encoded;
  }

  function setUnreadable(on: boolean, error?: unknown): void {
    if (unreadable === on) return;
    unreadable = on;
    entry.readOnly = on;
    view.setReadOnly(on);
    if (!on) return;
    const name = entry.path?.split("/").pop() ?? "The file";
    documentUnreadable(
      entry.win,
      `“${name}” is not a picture Brush can open. The file was not changed.`,
      error,
    );
  }

  async function loadInto({ ifUnedited, replacing }: WindowRevertOptions = {}): Promise<void> {
    let body = "";
    let bytes: Uint8Array | null = null;
    if (entry.id == null) return;
    const revision = saveRevision;
    let take = () => {};
    try {
      const rec = await vfs.readById(entry.id);
      take = () => {
        // What was still due is of the picture that goes.
        if (entry.saveTimer) saveClock.clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
        acceptedSaveRevision = saveRevision;
        saves.loaded(rec);
      };
      if (!ifUnedited) take();
      body = rec.body || "";
      let blob = rec.blob instanceof Blob ? rec.blob : null;
      // A file on a real disk says what it is, not what is in it.
      if (!body && !blob && entry.path) blob = await vfs.readBlob(entry.path);
      if (blob) bytes = new Uint8Array(await blob.arrayBuffer());
    } catch (error) {
      if (ifUnedited) throw error;
      setUnreadable(true, error);
      return;
    }
    // A new picture has nothing in it yet.
    if (!body && !bytes?.length) {
      if (ifUnedited) return;
      setUnreadable(false);
      return;
    }
    // Written again as it was, or only touched: nothing to show, and no step.
    const isUnmoved = ifUnedited && !unreadable && saveRevision === revision;
    if (isUnmoved && bytes && inFile && isSameBytes(bytes, inFile)) {
      take();
      return;
    }
    const target = currentBase();
    let image;
    try {
      // Validate the image before publishing any dimension or pixel changes.
      image = bytes ? target.decodeImage(bytes) : decodeBrushImage(target, body);
    } catch (error) {
      if (ifUnedited) throw error;
      setUnreadable(true, error);
      return;
    }
    // (What was drawn is saved in a moment, and that asks whose picture stays.)
    if (ifUnedited && saveRevision !== revision) return;
    if (replacing?.() === false) return;
    if (ifUnedited) take();
    try {
      const width = image.width;
      const height = image.height;
      resizeCanvas(width, height);
      const resized = currentBase();
      fillBrushSurface(resized, entry.bg);
      resized.paint((painter) => {
        painter.drawImage(image, 0, 0);
      });
    } catch (error) {
      // What the window shows is not the picture.
      setUnreadable(true, error);
      return;
    }
    inFile = bytes;
    setUnreadable(false);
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
    if (!entry.path || !entry.id || !vfs.isWritablePath(entry.path)) return saveTail;
    // The window does not show what is in the file.
    if (unreadable) return saveTail;
    let bytes: Uint8Array;
    try {
      // Snapshot and PNG encoding complete synchronously before the
      // window can release its host-owned surface. The immutable body is then
      // serialized behind every previously accepted write.
      bytes = encodeBoard();
    } catch (error) {
      // Capturing a newer immutable snapshot failed, but every older accepted
      // write still owns the VFS until it settles. Chain the exact capture
      // failure after that tail instead of replacing it; an older write's
      // eventual rejection cannot overwrite this newer revision's failure.
      recordSaveFailure(revision, error);
      // Told after the older write, whose success must not take it back.
      const fail = () => {
        documentSaveFailed(entry.win, error);
        throw error;
      };
      const failed = saveTail.then(fail, fail);
      void failed.catch(() => {});
      saveTail = failed;
      return failed;
    }
    const accepted = saves.save(bytes).then(
      () => {
        if (saveFailure && saveFailure.revision <= revision) saveFailure = null;
      },
      (error: unknown) => {
        // The next save asks again whose version stays: it is still due.
        if (isUndecidedSave(error))
          acceptedSaveRevision = Math.min(acceptedSaveRevision, revision - 1);
        else recordSaveFailure(revision, error);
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
    entry.share?.board.finish();
    if (entry.saveTimer) {
      saveClock.clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    await acceptPendingSave();
    if (saveFailure) throw saveFailure.error;
  }

  function scheduleSave(): void {
    // The board a guest draws on is its host's.
    if (entry.share && entry.isPeer) return;
    entry.markEdited();
    queueSave();
  }

  function queueSave(): void {
    saveRevision++;
    if (entry.saveTimer) saveClock.clearTimeout(entry.saveTimer);
    entry.saveTimer = saveClock.setTimeout(() => {
      entry.saveTimer = null;
      void acceptPendingSave();
    }, SAVE_DEBOUNCE_MS);
  }

  // ── undo ────────────────────────────────────────────────────────────────
  function pushUndo(label?: HistoryLabel): void {
    entry.history?.record(label);
    scheduleSave();
  }
  function clearAll(): void {
    if (entry.readOnly) return;
    const owner = mountedEnvironmentOf(entry.win);
    pushUndo("Clear image");
    fillBrushSurface(currentBase(), entry.bg);
    if (entry.share && entry.shareMod) {
      const published = entry.shareMod.broadcastStroke(entry, {
        strokeId: newStrokeId(),
        tool: "clear",
        color: entry.bg,
        size: 1,
      });
      if (owner) owner.retirement.own(published);
      else observeDetachedStroke(published);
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
  function startDraft(tool: string, color: string, size: number): BrushDraft {
    // Both callers admit sharing before creating the gesture's draft.
    return { strokeId: newStrokeId(), tool, color, size };
  }
  function broadcastDraft(draft: BrushDraft): void {
    const owner = mountedEnvironmentOf(entry.win);
    if (entry.share && entry.shareMod) {
      const published = entry.shareMod.broadcastStroke(entry, draft);
      if (owner) owner.retirement.own(published);
      else observeDetachedStroke(published);
    }
  }

  /** Where a freehand stroke is drawn until it is let go: while the board is
   *  shared, on top of the picture, in which others draw meanwhile. */
  function underWay(): CanvasDrawing {
    return entry.draft ? currentPreview() : currentBase();
  }

  /** The stroke is let go: it gets its place among those of the others. */
  function endDraft(): void {
    const { draft } = entry;
    if (!draft) return;
    entry.draft = null;
    if (draft.points) {
      clearPreview();
      applyStroke(draft, currentBase());
      scheduleSave();
    }
    broadcastDraft(draft);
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
      pushUndo(toolStepLabel("fill"));
      const [point, ...points] = fillPicture(currentBase(), x, y, color, board);
      entry.drawing = false;
      drawingPointer = null;
      if (point) broadcastDraft({ tool: "fill", color, size: 1, point, points });
      return;
    }
    if (entry.tool === "pencil" || entry.tool === "brush" || entry.tool === "eraser") {
      pushUndo();
      const size = entry.tool === "pencil" ? 1 : entry.size;
      const c = entry.tool === "eraser" ? entry.bg : color;
      if (entry.share) {
        entry.draft = startDraft(entry.tool, c, size);
        entry.draft.points = [{ x, y }];
      }
      applyStroke(
        {
          tool: entry.tool === "eraser" ? "brush" : entry.tool,
          color: c,
          size,
          points: [{ x, y }],
        },
        underWay(),
      );
      scheduleSave();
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

  function onPointerMove(p: PointerSample): void {
    const { x, y } = px(p);
    view.setCoords(`${String(x)}, ${String(y)}`);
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
        underWay(),
      );
      scheduleSave();
      const draft = entry.draft;
      if (draft) {
        const points = draft.points;
        if (!points) throw new TypeError("A freehand Brush draft requires its point list");
        points.push({ x, y });
      }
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
    // (pointer capture is released with the pointer on up/cancel)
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
    endDraft();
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
    endDraft();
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

  // ── collab canvas prep (share.ts drives status through these) ────────────
  function snapshot(): Promise<string> {
    return Promise.resolve(encodeBrushSurface(currentBase()));
  }
  function snapshotPng(): Uint8Array {
    return currentBase().encodePng();
  }
  function canvasSize(): { width: number; height: number } {
    return { width: backingWidth, height: backingHeight };
  }

  /** The upper-left part of the picture that a session shares. */
  let board: BoardSize = { width: SHARE_W, height: SHARE_H };

  function boardOfPicture(): BoardSize {
    return { width: Math.min(backingWidth, SHARE_W), height: Math.min(backingHeight, SHARE_H) };
  }

  async function prepCanvas(): Promise<void> {
    await flushSave();
    if (entry.isPeer) {
      blankBoard({ width: SHARE_W, height: SHARE_H });
    } else {
      await keepVersion();
      board = boardOfPicture();
      // Undoing an earlier step would also take back what the others drew.
      entry.history?.clear("Start YoreLink");
    }
    clearPreview();
    setBg("#ffffff");
    clearCursors(backingWidth, backingHeight).setHidden(false);
  }

  /** Keeps the file as it is before others draw in the picture. */
  async function keepVersion(): Promise<void> {
    if (!entry.id || !entry.path || !vfs.isWritablePath(entry.path)) return;
    try {
      await vfs.checkpointById(entry.id, { label: "Before sharing" });
    } catch (error) {
      console.warn("[brush] no version was kept before sharing:", error);
    }
  }

  /** A guest's window: an empty board of this size. */
  function blankBoard(size: BoardSize): void {
    resizeCanvas(size.width, size.height);
    board = size;
    fillBrushSurface(currentBase(), "#ffffff");
  }

  function boardSnapshot(): Pick<BrushDraft, "dataURL" | "end"> {
    board = boardOfPicture();
    return {
      dataURL: encodeBrushSurface(currentBase(), board),
      end: { x: board.width, y: board.height },
    };
  }

  /** The board of a guest gets the size of the host's picture, which may be
   *  smaller than the largest board. True when it had another. */
  function takeBoardSize(image: StrokeEnvelope): boolean {
    if (!entry.isPeer || !image.end) return false;
    const side = (value: number, most: number) =>
      Number.isInteger(value) && value > 0 ? Math.min(value, most) : most;
    const size = { width: side(image.end.x, SHARE_W), height: side(image.end.y, SHARE_H) };
    if (size.width === board.width && size.height === board.height) return false;
    blankBoard(size);
    return true;
  }

  function shareBoard(strokes: () => readonly StrokeEnvelope[]): SharedBoard {
    return createSharedBoard({
      strokes,
      board: () => sharedPart(currentBase(), board),
      resize: takeBoardSize,
      // Under the host's picture is nothing, or it would not be the same again.
      empty: (part) => {
        if (entry.isPeer) fillBrushSurface(part, "#ffffff");
        else clearBrushSurface(part);
      },
      onWhole: remoteDrawn,
    });
  }

  function remoteDrawn(): void {
    if (!entry.isPeer) queueSave();
  }

  function onShareStart(mod: BrushShareModule): void {
    view.setSharing(true);
    clearCursors(backingWidth, backingHeight);
    if (cursors.parent !== artwork) artwork.child(cursors);
    mod.startCursorLoop(entry, cursors);
  }
  function onShareStop(mod: BrushShareModule): void {
    const owner = mountedEnvironmentOf(entry.win);
    mod.stopCursorLoop(entry, cursors);
    entry.shareMod = null;
    entry.readOnly = unreadable;
    view.setReadOnly(unreadable);
    view.setSharing(false);
    cursors.setHidden(true);
    try {
      entry.shareInfo?.close();
    } catch {}
    entry.shareInfo = null;
    view.clearShareStatus();
    if (entry.isPeer) {
      try {
        entry.win.visible(false);
      } catch {}
      const hiding = import("../../sdk/system/windows.ts").then(({ hideWindowGroup }) => {
        hideWindowGroup(entry.win);
      });
      if (owner) owner.retirement.own(hiding);
      else observeDetachedStroke(hiding, "[brush] hiding peer window failed:");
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
    view.setReadOnly(entry.readOnly);
    if (hostDocName) entry.win.title(hostDocName);
  }

  // ── wire pointer + keyboard, seed defaults, build undo, load ─────────────
  base.onPointer((p) => {
    if (p.phase === "down") {
      entry.win.activate();
      onPointerDown(p, () => base.capturePointer(p.pointerId));
    } else if (p.phase === "move") onPointerMove(p);
    else if (p.phase === "up") onPointerUp(p);
    else if (p.phase === "cancel") onPointerCancel(p);
  });
  base.onRightClick(() => ({ type: "prevent-default" }));
  const ready = (async () => {
    // Mount completion makes both drawing surfaces ready.
    // CanvasDrawing resolves the current mounted backing on every operation,
    // so these objects remain valid across successful resizes.
    await Promise.all([canvasSurfaceReady(base), canvasSurfaceReady(preview)]);
    baseSurface = canvasDrawing(base);
    previewSurface = canvasDrawing(preview);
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
    fitToViewport,
    flushSave,
    scheduleSave,
    loadInto,
    pushUndo,
    snapshot,
    snapshotPng,
    canvasSize,
    prepCanvas,
    boardSnapshot,
    shareBoard,
    onShareStart,
    onShareStop,
    onShareStatus,
    remoteDrawn,
  };
  return driver;
}
