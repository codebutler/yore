// Renderer-private realization of the Canvas pixel and worker capabilities.
// Native canvas objects never cross this boundary.

import type { CanvasWorkerTransfer } from "../canvas-values-contract.ts";
import type { CanvasSurfaceAction, CanvasSurfaceState, RenderResult } from "../types.ts";
import {
  onRemoteDesktopControlChange,
  remoteDesktopControlActive,
  remoteDesktopPointerLockDelegate,
} from "../../desktop-remote-input.ts";
import { createCanvasPresentation, type CanvasKitLoader } from "./canvas-presentation.ts";
import {
  CanvasBackingCommittedError,
  validateCanvasSurfaceAction,
  validateCanvasSurfaceState,
} from "../canvas-surface-contract.ts";
import {
  registerBrowserWorkerSurface,
  registerCanvasWorkerTransfer,
} from "../../browser-canvas-worker-transfer.ts";
import { computedRgba } from "./computed-color.ts";
import {
  HOST_PRESENTED_EVENT,
  hostsEnabled,
  setCanvasDeclaredOpaque,
  invalidateHostedDescendant,
  hostedDescendantPresentation,
  onWindowHostPainted,
  retainWindowLive,
  windowHostBitmap,
  windowHostSize,
} from "./compositor.ts";
import { executeCanvasDrawing } from "../canvas-drawing.ts";

/** Minimum spacing of frame callbacks for a surface only a thumbnail shows:
 *  just under two 60 Hz frames, so it lands on every other one (~30/s). */
const LIVE_ONLY_FRAME_MS = 30;

/** A frame message owns the finished pixels. Damage the host only after the
 * bitmap has become the synchronous drawImage source for its next paint. */
export function receivePainterBitmaps(
  element: HTMLCanvasElement,
  output: ImageBitmapRenderingContext,
  port: MessagePort,
  invalidate: (element: HTMLCanvasElement) => void,
): void {
  port.onmessage = ({ data }: MessageEvent<{ bitmap: ImageBitmap }>) => {
    const bitmap = data.bitmap;
    try {
      if (element.width !== bitmap.width) element.width = bitmap.width;
      if (element.height !== bitmap.height) element.height = bitmap.height;
      output.transferFromImageBitmap(bitmap);
      invalidate(element);
    } finally {
      bitmap.close();
      port.postMessage({ type: "ack" });
    }
  };
}

/** A missing bitmaprenderer leaves the HTML canvas unclaimed, so it can
 * still use its transferred placeholder, as raw worker surfaces do. */
export function createDomWorkerSurface(
  element: HTMLCanvasElement,
  transfer: CanvasWorkerTransfer,
  painter: boolean,
  presented?: () => boolean,
): { offscreen: OffscreenCanvas | null; port: MessagePort | null } {
  const { width, height } = transfer;
  const output = painter && transfer.displayPaced ? element.getContext("bitmaprenderer") : null;
  if (output) {
    element.width = width;
    element.height = height;
    const channel = new MessageChannel();
    receivePainterBitmaps(element, output, channel.port1, invalidateHostedDescendant);
    registerBrowserWorkerSurface(
      transfer,
      new OffscreenCanvas(width, height),
      channel.port2,
      presented,
    );
    return { offscreen: null, port: channel.port1 };
  }
  const canvas = element.transferControlToOffscreen();
  canvas.width = width;
  canvas.height = height;
  registerCanvasWorkerTransfer(transfer, canvas, presented);
  return { offscreen: canvas, port: null };
}

export class DomCanvasSurface {
  readonly #element: HTMLCanvasElement;
  #offscreen: OffscreenCanvas | null = null;
  #workerOwned = false;
  #painterPort: MessagePort | null = null;
  #refocusDispose: (() => void) | null = null;
  #refocusPending = false;
  #refocusEnabled = false;
  #nativeContext: CanvasRenderingContext2D | null = null;
  readonly #pointerLockChange: () => void;
  readonly #onPointerLockChange: (locked: boolean) => void;
  #remotePointerLocked = false;
  #stopRemoteControl: () => void = () => {};
  readonly #workerFrameDue: () => void;
  readonly #resolveWindow: (frameId: number) => HTMLElement | null;
  /** The realization family. A surface mounted "unclaimed" takes its profile
   *  once, on the first update that names one (the toolkit Canvas claims its
   *  mode lazily: a worker transfer or a window mirror can only be claimed
   *  after mount); after that it never changes. */
  #profile: CanvasSurfaceState["profile"];
  readonly #loadCanvasKit: CanvasKitLoader | undefined;
  #disposed = false;
  #skiaGeneration = 0;
  #skia: {
    readonly generation: number;
    readonly kit: Awaited<ReturnType<CanvasKitLoader>>;
    readonly presentation: ReturnType<typeof createCanvasPresentation>;
  } | null = null;
  #skiaReady: Promise<void> | null = null;
  #frameCallbackRaf = 0;
  #lastFrameDue = 0;
  #trailingResampleRaf = 0;
  /** A commit arrived while nobody was showing this surface. The callback is
   *  withheld — so the worker draws nothing — and delivered when the window
   *  is presented again (restore, or a live preview opening). */
  #frameOwed = false;
  readonly #onPresented = () => {
    if (!this.#frameOwed) return;
    this.#frameOwed = false;
    this.#scheduleFrameCallback();
  };
  #stopMirror: (() => void) | null = null;

  constructor(
    element: HTMLCanvasElement,
    state: CanvasSurfaceState,
    onPointerLockChange: (locked: boolean) => void = () => {},
    onWorkerFrameDue: () => void = () => {},
    resolveWindow: (frameId: number) => HTMLElement | null = () => null,
    loadCanvasKit?: CanvasKitLoader,
  ) {
    validateCanvasSurfaceState(state);
    if (state.profile === "drawing" && !loadCanvasKit)
      throw new Error("Skia Canvas requires an explicit CanvasKit loader");
    this.#element = element;
    this.#profile = state.profile;
    this.#loadCanvasKit = loadCanvasKit;
    this.#workerFrameDue = onWorkerFrameDue;
    this.#resolveWindow = resolveWindow;
    element.addEventListener(HOST_PRESENTED_EVENT, this.#onPresented);
    this.#onPointerLockChange = onPointerLockChange;
    this.#pointerLockChange = () => {
      if (!this.#remotePointerLocked) onPointerLockChange(this.#isPointerLocked());
    };
    element.ownerDocument.addEventListener("pointerlockchange", this.#pointerLockChange);
    this.update(state);
    this.#stopRemoteControl = onRemoteDesktopControlChange((active) => {
      if (active && this.#isPointerLocked()) this.#exitPointerLock();
      if (!active && this.#remotePointerLocked) {
        this.#remotePointerLocked = false;
        this.#onPointerLockChange(false);
      }
    });
    if (this.profile === "drawing") this.#startSkia();
  }

  get profile(): CanvasSurfaceState["profile"] {
    return this.#profile;
  }

  #startSkia(): void {
    const load = this.#loadCanvasKit;
    if (!load) throw new Error("Skia Canvas requires an explicit CanvasKit loader");
    this.#skiaReady = this.#initializeSkia(load);
    this.#skiaReady.catch(() => {});
  }

  whenReady(): Promise<void> {
    return this.#skiaReady ?? Promise.resolve();
  }

  update(state: CanvasSurfaceState): void {
    validateCanvasSurfaceState(state);
    if (state.profile !== this.#profile) {
      if (this.#profile !== "unclaimed")
        throw new Error("Canvas: mounted surface profile cannot change");
      if (state.profile === "drawing" && !this.#loadCanvasKit)
        throw new Error("Skia Canvas requires an explicit CanvasKit loader");
      this.#profile = state.profile;
      if (state.profile === "drawing") this.#startSkia();
    }
    setCanvasDeclaredOpaque(this.#element, state.opaque === true);
    this.#element.style.display = "block";
    this.#element.style.imageRendering = state.pixelated ? "pixelated" : "auto";
    this.#syncRefocus(state.refocusWithinWindow === true);
    if (!state.fixed || state.width === undefined || state.height === undefined) return;
    this.#setBacking(state.width, state.height);
  }

  /** One per display frame however many commits landed in it, and none while
   *  the page produces no frames. */
  #scheduleFrameCallback(): void {
    this.#frameCallbackRaf ||= requestAnimationFrame((now) => {
      this.#frameCallbackRaf = 0;
      // The compositor picks the rate, as a Wayland compositor does. A surface
      // shown only in a taskbar thumbnail (a couple of hundred pixels wide)
      // gets every other display frame; the desktop gets them all.
      const kind = hostedDescendantPresentation(this.#element);
      if (kind === "none") {
        this.#frameOwed = true;
        return;
      }
      if (kind === "live" && now - this.#lastFrameDue < LIVE_ONLY_FRAME_MS) {
        this.#scheduleFrameCallback();
        return;
      }
      this.#lastFrameDue = now;
      this.#workerFrameDue();
    });
  }

  /** Copy another window's host bitmap, scaled, every time that host paints.
   *  Damage-driven: a still window costs one copy, a ticking clock a few a
   *  second. No snapshot encode — the old one-shot preview went through
   *  `toDataURL`, which cannot run per frame. */
  #mirrorWindow(frameId: number, maxWidth: number, maxHeight: number): RenderResult {
    this.#stopMirror?.();
    this.#stopMirror = null;
    const none = { type: "canvas-mirror", width: 0, height: 0 } as const;
    const win = this.#resolveWindow(frameId);
    const size = win && windowHostSize(win);
    if (!win || !size || !(size.width > 0) || !(size.height > 0)) return none;
    const scale = Math.min(maxWidth / size.width, maxHeight / size.height, 1);
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    const dpr = window.devicePixelRatio || 1;
    this.#setBacking(Math.round(width * dpr), Math.round(height * dpr));
    const context = this.#ensureNativeContext();
    const draw = () => {
      const bitmap = windowHostBitmap(win);
      if (!bitmap) return;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.clearRect(0, 0, this.#element.width, this.#element.height);
      context.drawImage(bitmap, 0, 0, this.#element.width, this.#element.height);
    };
    draw(); // the warm bitmap: a minimized window shows its last picture at once
    const unsubscribe = onWindowHostPainted(win, draw);
    const release = retainWindowLive(win);
    this.#stopMirror = () => {
      unsubscribe();
      release();
    };
    return { type: "canvas-mirror", width, height };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#skiaGeneration++;
    if (this.#painterPort) this.#painterPort.onmessage = null;
    this.#painterPort?.postMessage({ type: "stop" });
    this.#painterPort?.close();
    this.#painterPort = null;
    if (this.#frameCallbackRaf) cancelAnimationFrame(this.#frameCallbackRaf);
    this.#frameCallbackRaf = 0;
    if (this.#trailingResampleRaf) cancelAnimationFrame(this.#trailingResampleRaf);
    this.#trailingResampleRaf = 0;
    this.#element.removeEventListener(HOST_PRESENTED_EVENT, this.#onPresented);
    this.#stopMirror?.();
    this.#stopMirror = null;
    this.#refocusEnabled = false;
    this.#refocusDispose?.();
    this.#refocusDispose = null;
    this.#refocusPending = false;
    this.#element.ownerDocument.removeEventListener("pointerlockchange", this.#pointerLockChange);
    this.#stopRemoteControl();
    if (this.#remotePointerLocked) {
      this.#remotePointerLocked = false;
      remoteDesktopPointerLockDelegate()?.exit();
    }
    this.#skia?.presentation.dispose();
    this.#skia = null;
  }

  command(action: CanvasSurfaceAction): RenderResult {
    validateCanvasSurfaceAction(this.profile, action);
    switch (action.type) {
      case "drawing-picture":
        throw new Error("Canvas: this surface draws in its transferred worker");
      case "set-backing":
        this.#setBacking(action.width, action.height);
        return { type: "none" };
      case "draw":
      case "read-pixels":
      case "write-pixels":
      case "encode-png":
      case "decode-image": {
        const record = this.#skia;
        if (this.#disposed || !record) throw new Error("Canvas drawing storage is not ready");
        return executeCanvasDrawing(
          record.kit,
          record.presentation.surface,
          action,
          () => {
            record.presentation.surface.flush();
            record.presentation.present();
            invalidateHostedDescendant(this.#element);
          },
          (value) => computedRgba(this.#element, value),
        );
      }
      case "begin-drawing":
      case "transfer-to-worker": {
        if (this.#offscreen || this.#nativeContext || this.#workerOwned) {
          throw new Error("Canvas: rendering control was already claimed");
        }
        const width = Math.max(1, Math.floor(action.width));
        const height = Math.max(1, Math.floor(action.height));
        const transfer = {
          type: "canvas-worker-transfer" as const,
          width,
          height,
          displayPaced: hostsEnabled(),
        };
        const binding = createDomWorkerSurface(
          this.#element,
          transfer,
          action.type === "begin-drawing",
          transfer.displayPaced
            ? () => hostedDescendantPresentation(this.#element) !== "none"
            : undefined,
        );
        this.#painterPort = binding.port;
        this.#offscreen = binding.offscreen;
        this.#workerOwned = true;
        return action.type === "begin-drawing"
          ? { type: "canvas-drawing", target: transfer }
          : { type: "canvas-transfer", transfer };
      }
      case "worker-frame-committed":
        // The worker's draws never touch the main thread, so under permanent
        // hosts nothing else asks the window host to resample this canvas
        // (measured on Teapot: 60 frames/s drawn, 0.2 frames/s shown).
        // Without hosts the browser presents the worker's frames itself and
        // the surface is not display-paced: a stray commit must not start a
        // second, main-thread-driven draw loop beside the worker's own.
        if (!this.#workerOwned || !hostsEnabled()) return { type: "none" };
        if (!this.#painterPort) {
          invalidateHostedDescendant(this.#element);
          // Sample once more a frame later. The commit message can beat the
          // frame itself to the main thread; a continuous renderer hides that,
          // but a push-driven engine's LAST frame (the cursor's final position)
          // would stay one frame stale forever.
          this.#trailingResampleRaf ||= requestAnimationFrame(() => {
            this.#trailingResampleRaf = 0;
            invalidateHostedDescendant(this.#element);
          });
        }
        // The frame callback follows presentation, Wayland-style: a surface
        // nobody shows (minimized, no live preview) hears nothing, so its
        // worker parks instead of drawing frames that are never seen.
        if (hostedDescendantPresentation(this.#element) === "none") this.#frameOwed = true;
        else this.#scheduleFrameCallback();
        return { type: "none" };
      case "mirror-window":
        return this.#mirrorWindow(action.frameId, action.maxWidth, action.maxHeight);
      case "stop-mirror":
        this.#stopMirror?.();
        this.#stopMirror = null;
        return { type: "none" };
      case "blit-pixels":
        const data = action.data;
        const imageData = new ImageData(new Uint8ClampedArray(data.data), data.width, data.height);
        const context = this.#ensureNativeContext();
        const destWidth = action.destWidth ?? data.width;
        const destHeight = action.destHeight ?? data.height;
        if (
          !action.dirty &&
          (destWidth !== data.width || destHeight !== data.height) &&
          destWidth > 0 &&
          destHeight > 0
        ) {
          const source = new OffscreenCanvas(data.width, data.height);
          const sourceContext = source.getContext("2d", { alpha: true });
          if (!sourceContext) throw new Error("Canvas: 2d context unavailable");
          sourceContext.putImageData(imageData, 0, 0);
          context.save();
          context.imageSmoothingEnabled = this.#element.style.imageRendering !== "pixelated";
          context.clearRect(action.x, action.y, destWidth, destHeight);
          context.drawImage(source, action.x, action.y, destWidth, destHeight);
          context.restore();
          invalidateHostedDescendant(this.#element);
          return { type: "none" };
        }
        if (action.dirty) {
          const [dirtyX, dirtyY, dirtyWidth, dirtyHeight] = action.dirty;
          context.putImageData(
            imageData,
            action.x,
            action.y,
            dirtyX,
            dirtyY,
            dirtyWidth,
            dirtyHeight,
          );
        } else {
          context.putImageData(imageData, action.x, action.y);
        }
        invalidateHostedDescendant(this.#element);
        return { type: "none" };
      case "request-pointer-lock":
        if (remoteDesktopControlActive()) {
          if (this.#isPointerLocked()) this.#exitPointerLock();
          const delegate = remoteDesktopPointerLockDelegate();
          if (delegate) {
            delegate.request((locked) => {
              if (this.#disposed) return;
              if (this.#remotePointerLocked === locked) return;
              this.#remotePointerLocked = locked;
              this.#onPointerLockChange(locked);
            });
          }
          return { type: "none" };
        }
        if (!this.#isPointerLocked()) this.#requestPointerLock();
        return { type: "none" };
      case "exit-pointer-lock":
        if (this.#remotePointerLocked) {
          this.#remotePointerLocked = false;
          remoteDesktopPointerLockDelegate()?.exit();
          this.#onPointerLockChange(false);
        }
        if (this.#isPointerLocked()) this.#exitPointerLock();
        return { type: "none" };
      case "set-text-input-area":
        return { type: "none" };
    }
  }

  #ensureNativeContext(): CanvasRenderingContext2D {
    if (this.profile === "drawing") throw new Error("Drawing Canvas uses Painter commands");
    if (this.#offscreen || this.#workerOwned) {
      throw new Error("Canvas: rendering control was already claimed");
    }
    if (!this.#nativeContext) {
      this.#nativeContext = this.#element.getContext("2d");
      if (!this.#nativeContext) throw new Error("Canvas: 2d context unavailable");
    }
    return this.#nativeContext;
  }

  #isPointerLocked(): boolean {
    const root = this.#element.getRootNode() as Document | ShadowRoot;
    return (
      (root.pointerLockElement ?? this.#element.ownerDocument.pointerLockElement) === this.#element
    );
  }

  #setBacking(width: number, height: number): void {
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (this.profile === "drawing" && this.#skia) {
      if (
        this.#skia.presentation.surface.width() === nextWidth &&
        this.#skia.presentation.surface.height() === nextHeight
      )
        return;
      const candidate = createCanvasPresentation(
        this.#element,
        this.#skia.kit,
        "software",
        { lost: () => {}, restored: () => {} },
        { width: nextWidth, height: nextHeight },
      );
      const previous = this.#skia;
      this.#element.width = nextWidth;
      this.#element.height = nextHeight;
      this.#skia = {
        generation: ++this.#skiaGeneration,
        kit: previous.kit,
        presentation: candidate,
      };
      try {
        previous.presentation.dispose();
      } catch (error) {
        throw new CanvasBackingCommittedError(nextWidth, nextHeight, error);
      }
      return;
    }
    if (this.#offscreen) {
      if (this.#offscreen.width !== nextWidth) this.#offscreen.width = nextWidth;
      if (this.#offscreen.height !== nextHeight) this.#offscreen.height = nextHeight;
      return;
    }
    if (this.#element.width !== nextWidth) this.#element.width = nextWidth;
    if (this.#element.height !== nextHeight) this.#element.height = nextHeight;
  }

  #exitPointerLock(): void {
    const document: Partial<Document> = this.#element.ownerDocument;
    document.exitPointerLock?.();
  }

  #requestPointerLock(): void {
    const element: Partial<HTMLCanvasElement> = this.#element;
    const requested = element.requestPointerLock?.();
    // Denial is expected just after Escape; retain the command's immediate
    // result and observe the browser rejection, as EngineHost's guard does.
    if (requested !== undefined) void requested.catch(() => {});
  }

  async #initializeSkia(load: CanvasKitLoader): Promise<void> {
    const kit = await load();
    if (this.#disposed) throw new Error("Skia Canvas was disposed during initialization");
    const presentation = createCanvasPresentation(
      this.#element,
      kit,
      "software",
      { lost: () => {}, restored: () => {} },
      { width: this.#element.width, height: this.#element.height },
    );
    // Presentation creation can reenter disposal or initialization. Read live state.
    const disposed = () => this.#disposed;
    const initialized = () => this.#skia !== null;
    if (disposed() || initialized()) {
      presentation.dispose();
      if (disposed()) throw new Error("Skia Canvas was disposed during initialization");
      throw new Error("Skia Canvas surface was initialized twice");
    }
    this.#skia = {
      generation: ++this.#skiaGeneration,
      kit,
      presentation,
    };
  }

  #syncRefocus(enabled: boolean): void {
    this.#refocusEnabled = enabled;
    if (!enabled) {
      this.#refocusDispose?.();
      this.#refocusDispose = null;
      this.#refocusPending = false;
      return;
    }
    if (this.#refocusDispose || this.#refocusPending) return;
    this.#refocusPending = true;
    queueMicrotask(() => {
      this.#refocusPending = false;
      if (!this.#refocusEnabled || this.#refocusDispose || !this.#element.isConnected) return;
      const root = this.#element.getRootNode();
      const rootHost = root instanceof ShadowRoot ? root.host : null;
      const owner = (rootHost ?? this.#element).closest(".yore-window");
      if (!owner) return;
      const refocus = (event: Event): void => {
        // The canvas keeps the keyboard against the window's chrome, not
        // against a text field the user chose to type in (Surf's address).
        if (isTextEntry(event.composedPath()[0])) return;
        if (
          this.#element.isConnected &&
          root instanceof ShadowRoot &&
          root.activeElement !== this.#element
        ) {
          this.#element.focus();
        }
      };
      owner.addEventListener("pointerdown", refocus, true);
      owner.addEventListener("mousedown", refocus, true);
      owner.addEventListener("focusin", refocus, true);
      this.#refocusDispose = () => {
        owner.removeEventListener("pointerdown", refocus, true);
        owner.removeEventListener("mousedown", refocus, true);
        owner.removeEventListener("focusin", refocus, true);
      };
    });
  }
}

const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** Whether focus or a press on `target` means typing into it. */
function isTextEntry(target: EventTarget | undefined): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(target.type);
  return target.isContentEditable;
}
