// Canvas widget (#950). Declarative scenes remain closed value data; pixel
// editing goes through a renderer-owned bitmap capability.

import type {
  CanvasClientBox,
  CanvasPrimitive,
  CanvasSurfaceAction,
  CanvasSurfaceProfile,
  CanvasSurfaceState,
  Rect,
  RenderResult,
} from "../../../platform/renderer/types.ts";
import {
  CanvasBackingCommittedError,
  validateCanvasSceneState,
  validateCanvasSurfaceAction,
  validateCanvasSurfaceState,
} from "../../../platform/renderer/canvas-surface-contract.ts";
import type {
  CanvasImage,
  CanvasKitSurfaceReceipt,
  CanvasPixels,
  CanvasWorkerTransfer,
  CanvasCameraSurface,
} from "../../../platform/renderer/canvas-values-contract.ts";
import { effect, type ReadSignal } from "../../reactive.ts";
import type { WidgetId } from "../../widget-kernel.ts";
import { Widget } from "./widget.ts";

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

export class Canvas extends Widget {
  #width = 300;
  #height = 150;
  #fixed = false;
  #pixelated = false;
  #refocusWithinWindow = false;
  #opaque = false;
  #resolution: "fixed" | "device" = "fixed";
  #primitives: readonly CanvasPrimitive[] = [];
  readonly #profile: CanvasSurfaceProfile;
  #blit: CanvasBlitTarget | null = null;
  #pointerLocked = false;
  #camera: CanvasCameraSurface | null = null;
  #workerTransfer: "available" | "transferring" | "transferred" | "terminal-failure" = "available";

  constructor(profile: CanvasSurfaceProfile) {
    super("canvas");
    this.#profile = profile;
    this.#commitSurface();
    this.imageRendering("auto");
    this.onCanvasPointerLockEvent((event) => {
      this.#pointerLocked = event.locked;
    });
  }

  backing(width: number, height: number): this {
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (this.#profile === "worker" && this.#workerTransfer !== "available")
      throw new Error("Canvas: transferred worker backing is owned by the worker");
    if (this.#fixed && this.#width === nextWidth && this.#height === nextHeight) return this;

    const previous = { width: this.#width, height: this.#height, fixed: this.#fixed };
    const resize =
      this.lifecycle !== "mounted" || (this.#profile !== "skia" && this.#profile !== "blit")
        ? null
        : ({ type: "set-backing", width: nextWidth, height: nextHeight } as const);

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
      if (this.#profile === "scene") this.#commitScene();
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
          this.#write({
            type: resize.type,
            width: previous.width,
            height: previous.height,
          }),
        );
      } catch (rollback) {
        failures.push(rollback);
      }
      throw failures.length === 1
        ? error
        : new AggregateError(failures, "Canvas backing rollback failed", { cause: error });
    }
  }

  setBacking(width: number, height: number): this {
    return this.backing(width, height);
  }

  override pixelated(value = true): this {
    this.#pixelated = value;
    this.imageRendering(value ? "pixelated" : "auto");
    this.#commitSurface();
    if (this.#profile === "scene") this.#commitScene();
    return this;
  }

  resolution(value: "fixed" | "device"): this {
    this.#resolution = value;
    if (this.#profile === "scene") this.#commitScene();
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
    this.#expectProfile("scene");
    const previous = { primitives: this.#primitives, width: this.#width, height: this.#height };
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    try {
      this.#primitives = primitives;
      this.#width = nextWidth;
      this.#height = nextHeight;
      this.#commitSurface();
      return this.#commitScene();
    } catch (error) {
      this.#primitives = previous.primitives;
      this.#width = previous.width;
      this.#height = previous.height;
      throw error;
    }
  }

  bindScene(primitives: ReadSignal<readonly CanvasPrimitive[]>): this {
    return this.own(effect(() => this.scene(primitives.get())));
  }

  transferToWorker(width: number, height: number): CanvasWorkerTransfer {
    this.#expectProfile("worker");
    if (this.#workerTransfer !== "available")
      throw new Error("Canvas: worker transfer ownership is terminal");
    this.backing(width, height);
    this.#workerTransfer = "transferring";
    try {
      const result = this.#write({
        type: "transfer-to-worker",
        width: this.#width,
        height: this.#height,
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
  workerFrameCommitted(): void {
    this.#expectProfile("worker");
    if (this.#workerTransfer !== "transferred")
      throw new Error("Canvas: worker surface has not transferred ownership");
    if (this.lifecycle !== "mounted") return;
    this.#expectNone(this.#write({ type: "worker-frame-committed" }));
  }

  blitTarget(): CanvasBlitTarget {
    this.#expectProfile("blit");
    return (this.#blit ??= {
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
    });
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

  /**
   * Borrow the host-owned real CanvasKit surface for this mounted generation.
   * The host retains surface ownership; the caller must delete its own native
   * Paint/Image/Path values and reacquire after every successful resize.
   */
  skiaSurface(): CanvasKitSurfaceReceipt {
    this.#expectProfile("skia");
    const result = this.#write({ type: "borrow-skia-surface" });
    if (result.type !== "canvas-skia-surface")
      throw new Error("renderer returned no CanvasKit surface");
    return result.receipt;
  }

  cameraSurface(): CanvasCameraSurface {
    this.#expectProfile("camera");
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
        this.#expectProfile("camera");
        const previous = { primitives: this.#primitives, width: this.#width, height: this.#height };
        try {
          this.#primitives = primitives;
          this.#width = Math.max(1, Math.floor(width));
          this.#height = Math.max(1, Math.floor(height));
          this.#commitSurface();
          this.#commitScene();
        } catch (error) {
          this.#primitives = previous.primitives;
          this.#width = previous.width;
          this.#height = previous.height;
          try {
            this.#commitSurface();
          } catch (rollback) {
            throw new AggregateError([error, rollback], "Canvas camera scene rollback failed", {
              cause: error,
            });
          }
          throw error;
        }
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
    this.#expectProfile("mirror");
    const result = this.#write({ type: "mirror-window", frameId, maxWidth, maxHeight });
    if (result.type !== "canvas-mirror") throw new Error("renderer returned no canvas mirror");
    if (!(result.width > 0) || !(result.height > 0)) return null;
    this.w(result.width).h(result.height);
    return { width: result.width, height: result.height };
  }

  /** Release the mirrored window. A minimized one drops out of layout again. */
  stopMirror(): void {
    this.#expectProfile("mirror");
    if (this.lifecycle !== "mounted") return;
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
    this.#expectProfile("worker");
    return this.onCanvasWorkerFrameEvent(() => handler());
  }

  onPointerLockChange(handler: (locked: boolean) => void): this {
    return this.onCanvasPointerLockEvent((event) => handler(event.locked));
  }

  onFocusChange(handler: (focused: boolean) => void): this {
    return this.onFocusEvent((event) => handler(event.focused));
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
      profile: this.#profile,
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

  #expectProfile(expected: CanvasSurfaceProfile): void {
    if (this.#profile !== expected)
      throw new Error(`Canvas: ${this.#profile} surface cannot be used as ${expected}`);
  }

  #commitScene(): this {
    const scene = {
      width: this.#width,
      height: this.#height,
      pixelated: this.#pixelated,
      resolution: this.#resolution,
      primitives: this.#primitives,
    } as const;
    validateCanvasSceneState(this.#profile, scene);
    return this.content({ canvasScene: scene });
  }

  #write(action: CanvasSurfaceAction): RenderResult {
    validateCanvasSurfaceAction(this.#profile, action);
    if (this.lifecycle !== "mounted") throw new Error("Canvas: surface is not mounted");
    return this.invokeRenderer({ type: "canvas-surface", id: this.id, action });
  }

  #expectNone(result: RenderResult): void {
    if (result.type !== "none") throw new Error("renderer returned an unexpected canvas value");
  }
}
