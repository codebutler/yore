// Canvas widget (#950). Declarative scenes remain closed value data; pixel
// editing goes through a renderer-owned bitmap capability.

import type {
  CanvasClientBox,
  CanvasPrimitive,
  CanvasSurfaceAction,
  CanvasSurfaceState,
  Rect,
  RenderResult,
} from "../../../platform/renderer/types.ts";
import type {
  CanvasImage,
  CanvasPixels,
  CanvasWorkerTransfer,
  CanvasCameraSurface,
  CanvasPixelEditor,
} from "../../../platform/renderer/canvas-values-contract.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { DrawingThread } from "../../../platform/drawing/thread.ts";
import type { WidgetId } from "../../widget-kernel.ts";
import {
  CanvasPainting,
  provideFixedBacking,
  type CanvasPaintEvent,
  type CanvasUpdateEvent,
} from "./canvas-painting.ts";
import { spawnPainterWorker } from "../painter-workers.ts";
import { painterWorkerOf, type PainterWorker } from "./painter-worker.ts";
import { Widget } from "./widget.ts";

export type { CanvasPaintEvent, CanvasUpdateEvent };

export interface CanvasSize {
  readonly w: number;
  readonly h: number;
}

export interface CanvasPointer {
  readonly x: number;
  readonly y: number;
}

export interface CanvasBlitTarget {
  blitPixels(
    data: CanvasPixels,
    x: number,
    y: number,
    dirty?: readonly [number, number, number, number],
    dest?: { readonly width: number; readonly height: number },
  ): void;
  blitImage(image: CanvasImage, x: number, y: number): void;
}

type CanvasMode = "unset" | "scene" | "blit" | "pixel" | "worker" | "mirror";

let paintingOf: (canvas: Canvas) => CanvasPainting;

/** A canvas's painting (internal: a PictureBox draws its pen picture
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
 * import "gui/toolkit" for Canvas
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
 * @wren-control icon=paint-brush size=160x120 min=10x10 event=Paint
 * @wren-category Pictures
 */
export class Canvas extends Widget {
  #width = 300;
  #height = 150;
  #fixed = false;
  #pixelated = false;
  #refocusWithinWindow = false;
  #opaque = false;
  #resolution: "fixed" | "device" = "fixed";
  #primitives: readonly CanvasPrimitive[] = [];
  #mode: CanvasMode = "unset";
  #blit: CanvasBlitTarget | null = null;
  #pointerLocked = false;
  #camera: CanvasCameraSurface | null = null;
  #pixel: CanvasPixelEditor | null = null;
  #painting: CanvasPainting | null = null;

  static {
    paintingOf = (canvas) => canvas.#paintingOf();
    provideFixedBacking((canvas) =>
      canvas.#fixed && canvas.#mode !== "worker"
        ? { width: canvas.#width, height: canvas.#height }
        : null,
    );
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

  /**
   * Asks for a new frame every display frame — an Update, then a Paint — or, given false, only when the picture needs drawing again.
   *
   * @wren-design
   */
  animate(on = true): this {
    this.#paintingOf().animate(on === true);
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

  /**
   * Runs this canvas's Update and Paint in a module worker of the app's:
   * `url` names a module that registers them with `workerCanvas()`
   * (`sdk/gui/drawing-worker.ts`). The surface goes to that worker and its
   * Painter draws there; the page only paces the frames. Send the worker
   * what to draw with the returned `PainterWorker`'s `post`, then
   * `refresh()`. The worker ends with the canvas.
   *
   * @example
   * ```ts
   * import { Canvas } from "../../sdk/gui/toolkit.ts";
   * const face = new Canvas().w(180).h(180);
   * const worker = face.painterWorker(new URL("./face-worker.ts", import.meta.url));
   * worker.post(Math.PI / 2);
   * face.refresh();
   * ```
   */
  painterWorker(url: URL | string): PainterWorker {
    const host = spawnPainterWorker(url);
    this.#paintingOf().remote(host.thread, () => host.terminate());
    return painterWorkerOf(host);
  }

  /** Asks for the picture again (a Paint, with no Update). */
  refresh(): this {
    this.#painting?.refresh();
    return this;
  }

  #paintingOf(): CanvasPainting {
    if (this.#painting) return this.#painting;
    const painting = new CanvasPainting(this);
    this.#painting = painting;
    this.onResize(({ id, width, height }) => {
      if (id === this.id) painting.resized(width, height);
    });
    this.onWorkerFrameDue(() => painting.frameDue());
    this.own(() => painting.dispose());
    return painting;
  }

  backing(width: number, height: number): this {
    this.#width = Math.max(1, Math.floor(width));
    this.#height = Math.max(1, Math.floor(height));
    this.#fixed = true;
    this.#commitSurface();
    if (this.#mode === "scene") this.#commitScene();
    if (this.lifecycle === "mounted" && this.#mode === "blit") {
      this.#write({ type: "set-backing", width: this.#width, height: this.#height });
    }
    if (this.lifecycle === "mounted" && this.#mode === "pixel") {
      this.#write({ type: "pixel-resize", width: this.#width, height: this.#height });
    }
    return this;
  }

  setBacking(width: number, height: number): this {
    return this.backing(width, height);
  }

  override pixelated(value = true): this {
    this.#pixelated = value;
    this.imageRendering(value ? "pixelated" : "auto");
    this.#commitSurface();
    if (this.#mode === "scene") this.#commitScene();
    return this;
  }

  resolution(value: "fixed" | "device"): this {
    this.#resolution = value;
    if (this.#mode === "scene") this.#commitScene();
    return this;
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

  keepFocused(value = true): this {
    this.#refocusWithinWindow = value;
    return this.#commitSurface();
  }

  scene(primitives: readonly CanvasPrimitive[], width = this.#width, height = this.#height): this {
    if (this.#mode === "blit" || this.#mode === "worker") {
      throw new Error("Canvas: a pixel or worker surface cannot become a retained scene");
    }
    this.#mode = "scene";
    this.#primitives = primitives;
    this.#width = Math.max(1, Math.floor(width));
    this.#height = Math.max(1, Math.floor(height));
    return this.#commitScene();
  }

  bindScene(primitives: ReadSignal<readonly CanvasPrimitive[]>): this {
    return this.own(effect(() => this.scene(primitives.get())));
  }

  transferToWorker(width: number, height: number): CanvasWorkerTransfer {
    if (this.#mode !== "unset") throw new Error("Canvas: rendering control was already claimed");
    const result = this.#write({ type: "transfer-to-worker", width, height });
    if (result.type !== "canvas-transfer") throw new Error("renderer returned no canvas transfer");
    this.#mode = "worker";
    this.#fixed = true;
    this.#width = width;
    this.#height = height;
    return result.transfer;
  }

  /** The worker that owns this surface finished drawing a frame. A worker's
   *  draws are invisible to the main thread, so this is the surface's commit:
   *  the one signal that lets a compositing renderer resample the picture. No
   *  polling stands in for it — a worker that draws nothing costs nothing.
   *  A late report from a worker outliving its unmounted canvas is dropped. */
  workerFrameCommitted(): void {
    if (this.#mode !== "worker") throw new Error("Canvas: not a worker surface");
    if (this.lifecycle !== "mounted") return;
    this.#expectNone(this.#write({ type: "worker-frame-committed" }));
  }

  blitTarget(): CanvasBlitTarget {
    if (this.#mode !== "unset" && this.#mode !== "blit") {
      throw new Error("Canvas: rendering control was already claimed");
    }
    this.#mode = "blit";
    return {
      blitPixels: (data, x, y, dirty, dest) => {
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
      blitImage: (image, x, y) => {
        this.#expectNone(this.#write({ type: "blit-image", image, x, y }));
      },
    };
  }

  /** Write a complete semantic pixel frame without exposing a drawing API. */
  blitPixels(
    data: CanvasPixels,
    x: number,
    y: number,
    dirty?: readonly [number, number, number, number],
  ): void {
    (this.#blit ??= this.blitTarget()).blitPixels(data, x, y, dirty);
  }

  /** Claim a renderer-owned pixel editor for semantic brush operations. */
  pixelEditor(): CanvasPixelEditor {
    if (this.#mode !== "unset" && this.#mode !== "pixel")
      throw new Error("Canvas: rendering control was already claimed");
    this.#mode = "pixel";
    const width = () => this.#width;
    const height = () => this.#height;
    this.#pixel ??= {
      get width() {
        return width();
      },
      get height() {
        return height();
      },
      resize: (w, h) => this.backing(w, h),
      clear: () => this.#expectNone(this.#write({ type: "pixel-clear" })),
      fill: (color) => this.#expectNone(this.#write({ type: "pixel-fill", color })),
      stampLine: (x0, y0, x1, y1, color, size) =>
        this.#expectNone(this.#write({ type: "pixel-stamp-line", x0, y0, x1, y1, color, size })),
      strokeRect: (x0, y0, x1, y1, color, size) =>
        this.#expectNone(this.#write({ type: "pixel-stroke-rect", x0, y0, x1, y1, color, size })),
      strokeEllipse: (x0, y0, x1, y1, color, size) =>
        this.#expectNone(
          this.#write({ type: "pixel-stroke-ellipse", x0, y0, x1, y1, color, size }),
        ),
      floodFill: (x, y, color) =>
        this.#expectNone(this.#write({ type: "pixel-flood-fill", x, y, color })),
      pickColor: (x, y) => {
        const result = this.#write({ type: "pixel-pick-color", x, y });
        if (result.type !== "canvas-color") throw new Error("renderer returned no pixel color");
        return result.color;
      },
      readPixels: () => {
        const result = this.#write({ type: "pixel-read" });
        if (result.type !== "canvas-pixels") throw new Error("renderer returned no pixel data");
        return result.pixels;
      },
      writePixels: (pixels) =>
        this.#expectNone(this.#write({ type: "blit-pixels", data: pixels, x: 0, y: 0 })),
      overlayPixels: (pixels) => this.#expectNone(this.#write({ type: "pixel-overlay", pixels })),
      blitImage: (image, x, y) =>
        this.#expectNone(this.#write({ type: "blit-image", image, x, y })),
      snapshot: () => {
        const result = this.#write({ type: "pixel-snapshot" });
        if (result.type !== "canvas-image") throw new Error("renderer returned no pixel image");
        return result.image;
      },
    };
    return this.#pixel;
  }

  cameraSurface(): CanvasCameraSurface {
    if (this.#mode === "worker" || this.#mode === "blit")
      throw new Error("Canvas: rendering control was already claimed");
    const width = () => this.#width;
    const height = () => this.#height;
    this.#camera ??= {
      get width() {
        return width();
      },
      get height() {
        return height();
      },
      resize: (width, height) => {
        this.backing(width, height);
      },
      sample: (frame, width, height) => {
        const result = this.#write({ type: "camera-sample", frame, width, height });
        if (result.type !== "canvas-pixels") throw new Error("renderer returned no camera pixels");
        return result.pixels;
      },
      show: (frame, width, height, mirror = true) => {
        this.#write({ type: "camera-frame", frame, width, height, mirror });
      },
      overlay: (color, composite = "source-over", scanlines) => {
        this.#expectNone(this.#write({ type: "camera-overlay", color, composite, scanlines }));
      },
      writePixels: (pixels) => {
        this.#expectNone(this.#write({ type: "blit-pixels", data: pixels, x: 0, y: 0 }));
      },
      snapshot: () => {
        const result = this.#write({ type: "camera-snapshot" });
        if (result.type !== "canvas-image") throw new Error("renderer returned no camera image");
        return result.image;
      },
      applyMask: (mask) => {
        this.#expectNone(this.#write({ type: "camera-mask", mask }));
      },
      scene: (primitives, width, height) => {
        this.scene(primitives, width, height);
      },
    };
    return this.#camera;
  }

  requestPointerLock(): this {
    this.#expectNone(this.#write({ type: "request-pointer-lock" }));
    return this;
  }

  exitPointerLock(): this {
    this.#expectNone(this.#write({ type: "exit-pointer-lock" }));
    return this;
  }

  isPointerLocked(): boolean {
    return this.#pointerLocked;
  }

  /** Show a live, scaled picture of another window — a taskbar preview. Pass
   *  `window.frameId()`. The renderer keeps that window's picture live while
   *  it is mirrored, minimized or not, and repaints this canvas only when the
   *  window's picture changes. Returns the CSS size the picture took (already
   *  applied), or null when the window cannot be mirrored. */
  mirrorWindow(
    frameId: WidgetId,
    maxWidth: number,
    maxHeight: number,
  ): { width: number; height: number } | null {
    if (this.#mode !== "unset" && this.#mode !== "mirror") {
      throw new Error("Canvas: rendering control was already claimed");
    }
    const result = this.#write({ type: "mirror-window", frameId, maxWidth, maxHeight });
    if (result.type !== "canvas-mirror") throw new Error("renderer returned no canvas mirror");
    this.#mode = "mirror";
    if (!(result.width > 0) || !(result.height > 0)) return null;
    this.w(result.width).h(result.height);
    return { width: result.width, height: result.height };
  }

  /** Release the mirrored window. A minimized one drops out of layout again. */
  stopMirror(): void {
    if (this.#mode !== "mirror" || this.lifecycle !== "mounted") return;
    this.#expectNone(this.#write({ type: "stop-mirror" }));
  }

  /** The frame callback for a worker surface: fires once, at the start of
   *  the display frame that follows a `workerFrameCommitted()`. It is a pacing
   *  signal, not confirmation that the commit reached the screen. Forward it to the worker as its
   *  cue to draw the next frame, so the display paces the worker. A worker on
   *  its own clock commits twice in some display frames and not at all in
   *  others (measured on a busy desktop: 60 commits/s, 43 shown). No callback
   *  arrives while the page is not producing frames, so drawing stops too. */
  onWorkerFrameDue(handler: () => void): this {
    return this.onCanvasWorkerFrameEvent(() => handler());
  }

  onPointerLockChange(handler: (locked: boolean) => void): this {
    return this.onCanvasPointerLockEvent((event) => handler(event.locked));
  }

  dpr(): number {
    return this.clientBox().dpr;
  }

  clientBox(): CanvasClientBox {
    const result = this.#write({ type: "client-box" });
    if (result.type !== "canvas-client-box") throw new Error("renderer returned no canvas box");
    return result.box;
  }

  clientRect(): Rect {
    return this.measure();
  }

  measureText(
    text: string,
    size: number,
    family: "ui" | "mono" | "display" = "ui",
    weight: "normal" | "bold" | number = "normal",
  ): number {
    const result = this.#write({ type: "measure-text", text, size, family, weight });
    if (result.type !== "canvas-text-width") throw new Error("renderer returned no text width");
    return result.width;
  }

  fitBackingToClientBox(): CanvasClientBox {
    this.#fixed = false;
    this.#commitSurface();
    const result = this.#write({ type: "fit-backing" });
    if (result.type !== "canvas-client-box") throw new Error("renderer returned no canvas box");
    return result.box;
  }

  onPointerMove(fn: (point: CanvasPointer) => void): this {
    return this.onPointer((event) => {
      if (event.phase !== "move") return;
      fn({ x: event.clientX - event.bounds.left, y: event.clientY - event.bounds.top });
    });
  }

  onPointerLeave(fn: () => void): this {
    return this.onPointer((event) => {
      if (event.phase === "leave") fn();
    });
  }

  #commitSurface(): this {
    const surface: CanvasSurfaceState = {
      width: this.#fixed ? this.#width : undefined,
      height: this.#fixed ? this.#height : undefined,
      fixed: this.#fixed,
      pixelated: this.#pixelated,
      refocusWithinWindow: this.#refocusWithinWindow,
      opaque: this.#opaque,
    };
    return this.content({ canvasSurface: surface });
  }

  #commitScene(): this {
    return this.content({
      canvasScene: {
        width: this.#width,
        height: this.#height,
        pixelated: this.#pixelated,
        resolution: this.#resolution,
        primitives: this.#primitives,
      },
    });
  }

  #write(action: CanvasSurfaceAction): RenderResult {
    if (this.lifecycle !== "mounted") throw new Error("Canvas: surface is not mounted");
    return this.invokeRenderer({ type: "canvas-surface", id: this.id, action });
  }

  #expectNone(result: RenderResult): void {
    if (result.type !== "none") throw new Error("renderer returned an unexpected canvas value");
  }
}
