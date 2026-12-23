// Canvas widget (#950). A program paints it (onPaint/Painter, in a worker);
// its other surface modes — pixel blits, persistent Painter artwork,
// a worker transfer, a window mirror — are private here
// and reached through sdk/gui/canvas-surface.ts, TypeScript only.

import { uncaptured } from "../listeners.ts";
import { explicitTrue } from "../coercion.ts";
import type { DrawingTarget, DrawingPicture } from "../../../platform/drawing/thread.ts";
import type {
  CanvasSurfaceAction,
  CanvasWorkerContext,
  CanvasSurfaceProfile,
  CanvasSurfaceState,
  CanvasTextInput,
  CanvasTextInputArea,
  RenderResult,
} from "../../../platform/renderer/types.ts";
import {
  CanvasBackingCommittedError,
  validateCanvasSurfaceAction,
  validateCanvasSurfaceState,
} from "../../../platform/renderer/canvas-surface-contract.ts";
import type {
  CanvasPixels,
  CanvasWorkerTransfer,
} from "../../../platform/renderer/canvas-values-contract.ts";
import type { DrawingThread } from "../../../platform/drawing/thread.ts";
import type { WidgetId, WidgetRoot } from "../../widget-kernel.ts";
import {
  CanvasPainting,
  fixedBacking,
  provideFixedBacking,
  type CanvasPaintEvent,
  type CanvasUpdateEvent,
} from "./canvas-painting.ts";
import { spawnPainterWorker } from "../painter-workers.ts";
import { painterWorkerOf, type PainterWorker } from "./painter-worker.ts";
import { paintSurface, type PaintSurfaceAccess } from "./paint-surface.ts";
import { Widget } from "./widget.ts";

export type { CanvasPaintEvent, CanvasUpdateEvent };

export interface CanvasBlitTarget {
  blitPixels(
    data: CanvasPixels,
    x: number,
    y: number,
    dirty?: readonly [number, number, number, number],
    dest?: { readonly width: number; readonly height: number },
  ): void;
}

type CanvasMode = "unset" | "blit" | "drawing" | "worker" | "mirror";

/** The renderer profile a mode is realized as: claimed lazily, once. */
const PROFILE_OF: Record<CanvasMode, CanvasSurfaceProfile> = {
  unset: "unclaimed",
  blit: "blit",
  drawing: "drawing",
  worker: "worker",
  mirror: "mirror",
};

let paintingOf: (canvas: Canvas) => CanvasPainting;

/** A canvas's surface modes besides painting: pixel blits, the pixel
 *  editor, a worker or painter-worker transfer, and a
 *  window mirror. Internal: programs
 *  reach them through sdk/gui/canvas-surface.ts (TypeScript only — in Wren
 *  every canvas is a Painter canvas). */
export interface CanvasModes {
  beginDrawing(width: number, height: number): DrawingTarget;
  drawingPicture(value: DrawingPicture): void;
  painterWorker(url: URL | string): PainterWorker;
  transferToWorker(
    width: number,
    height: number,
    context: CanvasWorkerContext,
  ): CanvasWorkerTransfer;
  workerFrameCommitted(): void;
  onWorkerFrameDue(handler: () => void): Canvas;
  blitTarget(): CanvasBlitTarget;
  blitPixels(
    data: CanvasPixels,
    x: number,
    y: number,
    dirty?: readonly [number, number, number, number],
  ): void;
  claimDrawing(): Canvas;
  drawingAction(action: CanvasSurfaceAction): RenderResult;
  size(): { width: number; height: number };
  whenReady(): Promise<void>;
  mirrorWindow(
    frameId: WidgetId,
    maxWidth: number,
    maxHeight: number,
  ): { width: number; height: number } | null;
  stopMirror(): void;
  /** Draw the canvas's painted picture in software from its next attach: no
   *  WebGL context of its own (DrawingSurfaceOptions.software). For content
   *  that is only for paper, which may hold many canvases at once and must
   *  not take the browser's few contexts from the canvases on screen. */
  drawInSoftware(): void;
  /** Whether `drawInSoftware` was asked for. */
  drawsInSoftware(): boolean;
  /** Updates the OS/host IME anchor rect and editable/composing state for this canvas. */
  setTextInputArea(area: CanvasTextInputArea | null): void;
}

let modesOf: (canvas: Canvas) => CanvasModes;

/** A canvas's surface modes (internal; see `CanvasModes`). */
export function canvasModes(canvas: Canvas): CanvasModes {
  return modesOf(canvas);
}

/** A canvas's painting (internal: a Shape draws its retained picture
 *  through it). */
export function canvasPainting(canvas: Canvas): CanvasPainting {
  return paintingOf(canvas);
}

/**
 * A surface a program draws on, one frame at a time.
 *
 * Give it a Paint handler and draw the whole picture there with the event's
 * `painter` (see `gui/drawing`). Paint comes when the canvas is first shown,
 * when it changes size, when the desktop's theme or accent changes, and on
 * `refresh()`. Set `animate` and it comes every display frame too, each one
 * after an Update event: change your state in Update (`e.elapsed` says how
 * long since the last one) and only draw it in Paint, so a Paint the desktop
 * asks for again never moves anything.
 *
 * @example
 * ```wren
 * import "gui/pictures" for Canvas
 * import "gui/drawing" for Paint
 * import "std/color" for Color
 * var angle = 0
 * var hand = Paint.new().stroke(3).color(Color.accent)
 * var clock = Canvas.new()
 * clock.onUpdate {|e| angle = angle + e.elapsed * 90 }
 * clock.onPaint {|e|
 *   var p = e.painter
 *   p.clear(Color.window)
 *   p.save()
 *   p.translate(p.width / 2, p.height / 2)
 *   p.rotate(angle)
 *   p.drawLine(0, 0, 0, -p.height / 3, hand)
 *   p.restore()
 * }
 * clock.animate = true
 * ```
 *
 * @wren-control icon=paint-brush size=160x120 min=10x10 event=Paint order=10
 * @wren-category Pictures
 * @wren-paint-surface event=Paint painter=painter update=Update
 */
export class Canvas extends Widget {
  #width = 300;
  #height = 150;
  #fixed = false;
  #pixelated = false;
  #refocusWithinWindow = false;
  #opaque = false;
  #mode: CanvasMode = "unset";
  #blit: CanvasBlitTarget | null = null;
  #pointerLocked = false;
  #workerTransfer: "available" | "transferring" | "transferred" | "terminal-failure" = "available";
  /** The root a painting canvas was taken out of, and its batches so far. */
  #left: { readonly root: WidgetRoot | null; readonly batches: number } | null = null;
  #painting: CanvasPainting | null = null;
  #software = false;

  [paintSurface](): PaintSurfaceAccess {
    return {
      picture: () => this.#paintingOf().shownPicture(),
      backing: () => fixedBacking(this),
      resized: (width, height) => {
        this.#paintingOf().resized(width, height);
      },
      previewColorScheme: (mode) => {
        this.#paintingOf().previewColorScheme(mode);
      },
      refresh: () => this.refresh(),
    };
  }

  static {
    paintingOf = (canvas) => canvas.#paintingOf();
    provideFixedBacking((canvas) =>
      canvas.#fixed && canvas.#mode !== "worker"
        ? { width: canvas.#width, height: canvas.#height }
        : null,
    );
    modesOf = (canvas) => ({
      painterWorker: (url) => canvas.#painterWorker(url),
      beginDrawing: (width, height) => canvas.#beginDrawing(width, height),
      drawingPicture: (value) => {
        if (canvas.lifecycle === "mounted")
          canvas.#expectNone(canvas.#write({ type: "drawing-picture", value }));
      },
      transferToWorker: (width, height, context) =>
        canvas.#transferToWorker(width, height, context),
      workerFrameCommitted: () => {
        canvas.#workerFrameCommitted();
      },
      onWorkerFrameDue: (handler) => canvas.#onWorkerFrameDue(handler),
      blitTarget: () => canvas.#blitTarget(),
      blitPixels: (data, x, y, dirty) => {
        canvas.#blitPixels(data, x, y, dirty);
      },
      claimDrawing: () => canvas.#claim("drawing"),
      drawingAction: (action) => canvas.#write(action),
      size: () => ({ width: canvas.#width, height: canvas.#height }),
      drawInSoftware: () => void (canvas.#software = true),
      drawsInSoftware: () => canvas.#software,
      whenReady: () => canvas.whenReady(),
      mirrorWindow: (frameId, maxWidth, maxHeight) =>
        canvas.#mirrorWindow(frameId, maxWidth, maxHeight),
      stopMirror: () => {
        canvas.#stopMirror();
      },
      setTextInputArea: (area) => {
        canvas.#setTextInputArea(area);
      },
    });
  }

  /** Makes an empty canvas. */
  constructor() {
    super("canvas");
    this.#commitSurface();
    this.imageRendering("auto");
    this.onCanvasPointerLockEvent((event) => {
      this.#pointerLocked = event.locked;
    });
  }

  /** Text committed by an input method, or its provisional composition, while
   * this canvas owns keyboard focus. Physical keys arrive through onKeyStroke. */
  onTextInput(handler: (input: CanvasTextInput) => void): this {
    return this.onTextInputEvent((event) => {
      handler(event.input);
    });
  }

  /**
   * Asks for a new frame every display frame — an Update, then a Paint — or, given false, only when the picture needs drawing again.
   *
   * @wren-design
   */
  animate(on = true): this {
    this.#paintingOf().animate(explicitTrue(on));
    return this;
  }

  /** Whether the canvas asks for a frame every display frame. */
  getAnimate(): boolean {
    return this.#painting?.animating ?? false;
  }

  /**
   * The canvas needs its picture: draw all of it with `e.painter`.
   *
   * @wren-design
   * @wren-coalesce
   * @wren-borrowed
   */
  onPaint(handler: (e: CanvasPaintEvent) => void, drawing?: DrawingThread): this {
    this.#paintingOf().onPaint(handler, drawing);
    return this;
  }

  /**
   * A new frame is starting while the canvas animates: move things on by `e.elapsed` seconds (Paint follows).
   *
   * @wren-design
   */
  onUpdate(handler: (e: CanvasUpdateEvent) => void): this {
    this.#paintingOf().onUpdate(handler);
    return this;
  }

  #painterWorker(url: URL | string): PainterWorker {
    const host = spawnPainterWorker(url);
    this.#paintingOf().remote(host.thread, () => {
      host.terminate();
    });
    return painterWorkerOf(host);
  }

  /** Asks for the picture again (a Paint, with no Update). */
  refresh(): this {
    this.#painting?.refresh();
    return this;
  }

  /**
   * Resolves once the canvas is shown and has drawn the picture last asked for: every `refresh` (and resize) so far has been answered by a finished Paint, and that frame is on screen.
   *
   * A painter worker's message is not an ask: post, then `refresh()`. A
   * canvas with no Paint handler resolves at once. A painting canvas that is
   * never shown never resolves (until it is disposed), so do not wait on
   * one you have not put in a shown window. One taken out of its window
   * before its Paint is done resolves then: that Paint will not be shown.
   * Printing waits on it, so pictures drawn in a worker reach the paper.
   *
   * @example
   * ```wren
   * import "gui/pictures" for Canvas
   * import "std/color" for Color
   * var level = 0
   * var gauge = Canvas.new()
   * gauge.onPaint {|e| e.painter.clear(level > 50 ? Color.warning : Color.success) }
   * // In a shown window: change what it shows, wait for it, then print it.
   * var update = Fn.new {|value|
   *   level = value
   *   gauge.refresh()
   *   gauge.whenPainted()
   *   gauge.print()
   * }
   * System.print(update.arity) //> 1
   * ```
   *
   * @example
   * ```ts
   * import { Canvas } from "../../sdk/gui/toolkit.ts";
   * declare const canvas: Canvas;
   * canvas.refresh();
   * await canvas.whenPainted(); // on screen now
   * canvas.print();
   * ```
   */
  whenPainted(): Promise<void> {
    return this.#painting?.whenPainted() ?? Promise.resolve();
  }

  #paintingOf(): CanvasPainting {
    if (this.#painting) return this.#painting;
    const painting = new CanvasPainting(this);
    this.#painting = painting;
    // The canvas's own relays, installed on first use: never part of the
    // caller's `onPaint`/`onUpdate` subscription.
    uncaptured(() => {
      this.onResize(({ id, width, height }) => {
        if (id === this.id) painting.resized(width, height);
      });
      this.#onWorkerFrameDue(() => {
        painting.frameDue();
      });
    });
    this.own(() => {
      painting.dispose();
    });
    return painting;
  }

  /** @internal A renderer keeps a canvas's surface while the canvas is in its
   *  tree or only moves (reparented, or taken out and put back before the next
   *  batch), and drops it with the batch that leaves the canvas out, or with
   *  the whole tree. Painting then lets its own end go, and takes a new
   *  surface when the canvas is mounted again. */
  override _publishLifecycle(): void {
    super._publishLifecycle();
    const painting = this.#painting;
    if (!painting || this.lifecycle === "disposed") return;
    if (this.lifecycle === "detached") {
      if (this.#left) return;
      const root = this._detachedRoot;
      const left = { root, batches: root?.batches ?? 0 };
      this.#left = left;
      if (!root) {
        this.#releaseDrawing(painting);
        return;
      }
      queueMicrotask(() => {
        if (this.#left !== left || this.lifecycle !== "detached") return;
        // The batch without the canvas goes first, so the canvas cannot come
        // back to a surface the renderer still holds.
        try {
          root.flush();
        } finally {
          if (this.#left === left) this.#releaseDrawing(painting);
        }
      });
      return;
    }
    const left = this.#left;
    if (!left) return;
    this.#left = null;
    if (left.root && left.root.batches !== left.batches) this.#releaseDrawing(painting);
    this.afterMount(() => {
      painting.remounted();
    });
  }

  /** The drawing's surface is gone: `beginDrawing` may take another. */
  #releaseDrawing(painting: CanvasPainting): void {
    painting.release();
    if (this.#mode !== "worker") return;
    this.#mode = "unset";
    this.#workerTransfer = "available";
    // Skia holds an unmounted tree's surfaces a moment for a root that takes
    // their canvases; not one that says it is unclaimed. (Back in a tree, the
    // renderer has not been given this canvas yet, and takes no patch for it.)
    if (this.lifecycle === "detached") this.#commitSurface();
  }

  /**
   * Draws at a fixed `width`×`height` pixels, scaled to the canvas's laid-out
   * size (pixel art: pair it with `pixelated`). Without it the picture is as
   * big as the canvas, at the screen's resolution.
   */
  backing(width: number, height: number): this {
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (this.#mode === "worker" && this.#workerTransfer !== "available")
      throw new Error("Canvas: transferred worker backing is owned by the worker");
    if (this.#fixed && this.#width === nextWidth && this.#height === nextHeight) return this;

    const previous = { width: this.#width, height: this.#height, fixed: this.#fixed };
    const resizeType = this.#mode === "blit" || this.#mode === "drawing" ? "set-backing" : null;
    const resize =
      this.lifecycle !== "mounted" || !resizeType
        ? null
        : ({ type: resizeType, width: nextWidth, height: nextHeight } as const);

    // Renderer allocation commits first. A rejected candidate therefore cannot
    // leave the toolkit's dimensions describing pixels the renderer never took.
    // Old-generation cleanup is later and may fail after that commit; retain
    // that exact outcome so toolkit state still describes the live generation.
    let committedCleanupFailure: CanvasBackingCommittedError | null = null;
    if (resize) {
      try {
        this.#expectNone(this.#write(resize));
      } catch (error) {
        if (
          !(error instanceof CanvasBackingCommittedError) ||
          error.width !== nextWidth ||
          error.height !== nextHeight
        )
          throw error;
        committedCleanupFailure = error;
      }
    }
    try {
      this.#width = nextWidth;
      this.#height = nextHeight;
      this.#fixed = true;
      this.#commitSurface();
      if (committedCleanupFailure) throw committedCleanupFailure;
      return this;
    } catch (error) {
      if (error === committedCleanupFailure) throw error;
      this.#width = previous.width;
      this.#height = previous.height;
      this.#fixed = previous.fixed;
      if (!resize) throw error;
      const failures: unknown[] = [error];
      try {
        this.#expectNone(
          this.#write({ type: resize.type, width: previous.width, height: previous.height }),
        );
      } catch (rollback) {
        failures.push(rollback);
      }
      throw failures.length === 1
        ? error
        : new AggregateError(failures, "Canvas backing rollback failed", { cause: error });
    }
  }

  /** Scales a fixed backing up in sharp pixels instead of smoothing it. */
  override pixelated(value = true): this {
    this.#pixelated = value;
    this.imageRendering(value ? "pixelated" : "auto");
    this.#commitSurface();
    return this;
  }

  /** Whether a fixed backing scales up in sharp pixels (`pixelated`). */
  isPixelated(): boolean {
    return this.#pixelated;
  }

  /** Promise that every pixel this canvas presents is fully opaque — a WebGL
   *  context created with `alpha: false`, an emulator framebuffer. By default a
   *  canvas is assumed to have transparent pixels, so a window containing one
   *  never counts as covering the windows behind it. Only declare what is
   *  true: a false claim freezes windows that are still visible. */
  opaque(value = true): this {
    this.#opaque = value;
    return this.#commitSurface();
  }

  /** Whether the canvas promised that every pixel it presents is fully opaque (`opaque`). */
  isOpaque(): boolean {
    return this.#opaque;
  }

  /** Keeps the keyboard on the canvas when its window's frame is clicked (a game's). */
  keepFocused(value = true): this {
    this.#refocusWithinWindow = value;
    return this.#commitSurface();
  }

  /** Whether the canvas keeps the keyboard when its window's frame is clicked (`keepFocused`). */
  isKeepFocused(): boolean {
    return this.#refocusWithinWindow;
  }

  #beginDrawing(width: number, height: number): DrawingTarget {
    if (this.#mode !== "unset") throw new Error("Canvas: rendering control was already claimed");
    if (this.lifecycle !== "mounted") throw new Error("Canvas: surface is not mounted");
    this.#claim("worker");
    // Not a fixed backing: a drawing is as big as the canvas, at the display's
    // density, and follows it (the painter resizes its target). Recorded as
    // the canvas's backing it became the canvas's intrinsic size, so on a 2x
    // display a canvas without a fixed size laid out twice as big as its
    // place and its picture drew zoomed in (Disk Usage's chart on iPad).
    this.#workerTransfer = "transferring";
    try {
      const result = this.#write({ type: "begin-drawing", width, height });
      if (result.type !== "canvas-drawing") throw new Error("renderer returned no drawing target");
      this.#workerTransfer = "transferred";
      return result.target;
    } catch (error) {
      this.#workerTransfer = "terminal-failure";
      throw error;
    }
  }

  #transferToWorker(
    width: number,
    height: number,
    context: CanvasWorkerContext,
  ): CanvasWorkerTransfer {
    if (this.#mode !== "unset") throw new Error("Canvas: rendering control was already claimed");
    if (this.lifecycle !== "mounted") throw new Error("Canvas: surface is not mounted");
    this.#claim("worker");
    this.backing(width, height);
    this.#workerTransfer = "transferring";
    try {
      const result = this.#write({
        type: "transfer-to-worker",
        width: this.#width,
        height: this.#height,
        context,
      });
      if (result.type !== "canvas-transfer")
        throw new Error("renderer returned no canvas transfer");
      this.#workerTransfer = "transferred";
      return result.transfer;
    } catch (error) {
      // transferControlToOffscreen is irreversible. Once dispatch begins the
      // renderer may already have transferred ownership even if a later step
      // throws, so this surface fails closed and is never offered for reuse.
      this.#workerTransfer = "terminal-failure";
      throw error;
    }
  }

  /** The worker that owns this surface finished drawing a frame. A worker's
   *  draws are invisible to the main thread, so this is the surface's commit:
   *  the one signal that lets a compositing renderer resample the picture. No
   *  polling stands in for it — a worker that draws nothing costs nothing.
   *  A late report from a worker outliving its unmounted canvas is dropped. */
  #workerFrameCommitted(): void {
    if (this.#mode !== "worker") throw new Error("Canvas: not a worker surface");
    if (this.#workerTransfer !== "transferred")
      throw new Error("Canvas: worker surface has not transferred ownership");
    if (this.lifecycle !== "mounted") return;
    this.#expectNone(this.#write({ type: "worker-frame-committed" }));
  }

  #blitTarget(): CanvasBlitTarget {
    this.#claim("blit");
    return (this.#blit ??= {
      blitPixels: (data, x, y, dirty, dest) => {
        // Guest frame producers can outlive a closing window by one queued
        // message. The renderer has already released this surface by then.
        if (this.lifecycle !== "mounted") return;
        this.#expectNone(
          this.#write({
            type: "blit-pixels",
            data,
            x,
            y,
            ...(dirty ? { dirty } : {}),
            ...(dest ? { destWidth: dest.width, destHeight: dest.height } : {}),
          }),
        );
      },
    });
  }

  /** Write a complete semantic pixel frame without exposing a drawing API. */
  #blitPixels(
    data: CanvasPixels,
    x: number,
    y: number,
    dirty?: readonly [number, number, number, number],
  ): void {
    if (this.lifecycle === "disposed") return;
    (this.#blit ??= this.#blitTarget()).blitPixels(data, x, y, dirty);
  }

  /** Captures the pointer: it disappears and moves report how far it moved (a game's mouselook). Escape gives it back. */
  requestPointerLock(): this {
    this.#expectNone(this.#write({ type: "request-pointer-lock" }));
    return this;
  }

  /** Gives a captured pointer back. */
  exitPointerLock(): this {
    this.#expectNone(this.#write({ type: "exit-pointer-lock" }));
    return this;
  }

  /** Whether the canvas has captured the pointer. */
  isPointerLocked(): boolean {
    return this.#pointerLocked;
  }

  /** Show a live, scaled picture of another window — a taskbar preview. Pass
   *  `window.frameId()`. The renderer keeps that window's picture live while
   *  it is mirrored, minimized or not, and repaints this canvas only when the
   *  window's picture changes. Returns the CSS size the picture took (already
   *  applied), or null when the window cannot be mirrored. */
  #mirrorWindow(
    frameId: WidgetId,
    maxWidth: number,
    maxHeight: number,
  ): { width: number; height: number } | null {
    this.#claim("mirror");
    const result = this.#write({ type: "mirror-window", frameId, maxWidth, maxHeight });
    if (result.type !== "canvas-mirror") throw new Error("renderer returned no canvas mirror");
    if (!(result.width > 0) || !(result.height > 0)) return null;
    this.w(result.width).h(result.height);
    return { width: result.width, height: result.height };
  }

  /** Release the mirrored window. A minimized one drops out of layout again. */
  #stopMirror(): void {
    if (this.#mode !== "mirror" || this.lifecycle !== "mounted") return;
    this.#expectNone(this.#write({ type: "stop-mirror" }));
  }

  #setTextInputArea(area: CanvasTextInputArea | null): void {
    if (this.lifecycle !== "mounted") return;
    this.#expectNone(this.#write({ type: "set-text-input-area", area }));
  }

  /** The frame callback for a worker surface: fires once, at the start of
   *  the display frame that follows a `workerFrameCommitted()`. It is a pacing
   *  signal, not confirmation that the commit reached the screen. Forward it to the worker as its
   *  cue to draw the next frame, so the display paces the worker. A worker on
   *  its own clock commits twice in some display frames and not at all in
   *  others (measured on a busy desktop: 60 commits/s, 43 shown). No callback
   *  arrives while the page is not producing frames, so drawing stops too. */
  #onWorkerFrameDue(handler: () => void): this {
    return this.onCanvasWorkerFrameEvent(() => {
      handler();
    });
  }

  /** The canvas captured the pointer, or gave it back. */
  onPointerLockChange(handler: (locked: boolean) => void): this {
    return this.onCanvasPointerLockEvent((event) => {
      handler(event.locked);
    });
  }

  /** Claims the canvas's rendering for `mode`: once, from unset (the same
   *  mode again is a no-op). The renderer realizes the matching profile from
   *  the surface state committed here, before any action of the mode runs. */
  #claim(mode: Exclude<CanvasMode, "unset">): this {
    if (this.#mode === mode) return this;
    if (this.#mode !== "unset")
      throw new Error(`Canvas: rendering control was already claimed (${this.#mode}, not ${mode})`);
    this.#mode = mode;
    try {
      return this.#commitSurface();
    } catch (error) {
      this.#mode = "unset";
      throw error;
    }
  }

  #commitSurface(): this {
    const surface: CanvasSurfaceState = {
      profile: PROFILE_OF[this.#mode],
      width: this.#fixed ? this.#width : undefined,
      height: this.#fixed ? this.#height : undefined,
      fixed: this.#fixed,
      pixelated: this.#pixelated,
      refocusWithinWindow: this.#refocusWithinWindow,
      opaque: this.#opaque,
    };
    validateCanvasSurfaceState(surface);
    return this.content({ canvasSurface: surface });
  }

  #write(action: CanvasSurfaceAction): RenderResult {
    validateCanvasSurfaceAction(PROFILE_OF[this.#mode], action);
    if (this.lifecycle !== "mounted") throw new Error("Canvas: surface is not mounted");
    return this.invokeRenderer({ type: "canvas-surface", id: this.id, action });
  }

  #expectNone(result: RenderResult): void {
    if (result.type !== "none") throw new Error("renderer returned an unexpected canvas value");
  }
}
