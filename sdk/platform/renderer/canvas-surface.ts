// Renderer-private realization of the Canvas pixel and worker capabilities.
// Native canvas objects never cross this boundary.

import type { CanvasSurfaceAction, CanvasSurfaceState, RenderResult, ThemeColor } from "./types.ts";
import type { CanvasImage, CanvasKitSurfaceReceipt } from "./canvas-values-contract.ts";
import { createCanvasPresentation, type CanvasKitLoader } from "./canvas-presentation.ts";
import {
  CanvasBackingCommittedError,
  validateCanvasSurfaceAction,
  validateCanvasSurfaceState,
} from "./canvas-surface-contract.ts";
import { registerCanvasWorkerTransfer } from "../canvas.ts";
import { coreFontStackNames, MONO_FONT_STACK } from "../font-assets.ts";
import { schemeAt } from "./computed-color.ts";
import { themeChannelVar } from "./theme-channel.ts";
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
} from "../compositor.ts";
import { drawableFrameSource } from "../camera-frame.ts";
import { floodFill, pickColor, stampLine, strokeEllipse, strokeRect } from "./pixel-editor.ts";

function resolveCanvasColor(element: HTMLCanvasElement, value: ThemeColor): string {
  if ("rgb" in value)
    return `rgb(${value.rgb[0]} ${value.rgb[1]} ${value.rgb[2]} / ${value.opacity})`;
  if ("mix" in value)
    return `color-mix(in srgb, ${resolveCanvasColor(element, value.mix[0])} ${value.ratio * 100}%, ${resolveCanvasColor(element, value.mix[1])})`;
  // A 2D context has no colour scheme of its own, so pick the half here.
  if ("light" in value)
    return resolveCanvasColor(element, schemeAt(element) === "dark" ? value.dark : value.light);
  const styles = getComputedStyle(element);
  if ("opacity" in value && "token" in value) {
    const channels = styles.getPropertyValue(themeChannelVar(value.token)).trim();
    return channels ? `rgb(${channels} / ${value.opacity})` : "transparent";
  }
  if (value.token === "inherit") return styles.color;
  return styles.getPropertyValue(`--bg-${value.token}`).trim() || "transparent";
}

/** Minimum spacing of frame callbacks for a surface only a thumbnail shows:
 *  just under two 60 Hz frames, so it lands on every other one (~30/s). */
const LIVE_ONLY_FRAME_MS = 30;

export class DomCanvasSurface {
  readonly #element: HTMLCanvasElement;
  #offscreen: OffscreenCanvas | null = null;
  #workerOwned = false;
  #refocusDispose: (() => void) | null = null;
  #refocusPending = false;
  #refocusEnabled = false;
  #nativeContext: CanvasRenderingContext2D | null = null;
  readonly #pointerLockChange: () => void;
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
    if (state.profile === "skia" && !loadCanvasKit)
      throw new Error("Skia Canvas requires an explicit CanvasKit loader");
    this.#element = element;
    this.#profile = state.profile;
    this.#loadCanvasKit = loadCanvasKit;
    this.#workerFrameDue = onWorkerFrameDue;
    this.#resolveWindow = resolveWindow;
    element.addEventListener(HOST_PRESENTED_EVENT, this.#onPresented);
    this.#pointerLockChange = () => onPointerLockChange(this.#isPointerLocked());
    element.ownerDocument.addEventListener("pointerlockchange", this.#pointerLockChange);
    this.update(state);
    if (this.profile === "skia") this.#startSkia();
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
      if (state.profile === "skia" && !this.#loadCanvasKit)
        throw new Error("Skia Canvas requires an explicit CanvasKit loader");
      this.#profile = state.profile;
      if (state.profile === "skia") this.#startSkia();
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
    this.#skia?.presentation.dispose();
    this.#skia = null;
  }

  command(action: CanvasSurfaceAction): RenderResult {
    validateCanvasSurfaceAction(this.profile, action);
    switch (action.type) {
      case "set-backing":
        this.#setBacking(action.width, action.height);
        return { type: "none" };
      case "borrow-skia-surface":
        return { type: "canvas-skia-surface", receipt: this.#borrowSkiaSurface() };
      case "fit-backing": {
        const box = this.#clientBox();
        if (box.width > 0 && box.height > 0) {
          this.#setBacking(Math.round(box.width * box.dpr), Math.round(box.height * box.dpr));
        }
        return { type: "canvas-client-box", box };
      }
      case "client-box":
        return { type: "canvas-client-box", box: this.#clientBox() };
      case "measure-text": {
        const context = this.#ensureNativeContext();
        const family = coreFontStackNames(action.family ?? "ui");
        context.font = `${action.weight ?? "normal"} ${action.size}px ${family}`;
        return { type: "canvas-text-width", width: context.measureText(action.text).width };
      }
      case "transfer-to-worker": {
        if (this.#offscreen || this.#nativeContext || this.#workerOwned) {
          throw new Error("Canvas: rendering control was already claimed");
        }
        const canvas = this.#element.transferControlToOffscreen();
        canvas.width = Math.max(1, Math.floor(action.width));
        canvas.height = Math.max(1, Math.floor(action.height));
        this.#offscreen = canvas;
        this.#workerOwned = true;
        const transfer = {
          type: "canvas-worker-transfer" as const,
          width: canvas.width,
          height: canvas.height,
          displayPaced: hostsEnabled(),
        };
        registerCanvasWorkerTransfer(transfer, canvas);
        return { type: "canvas-transfer", transfer };
      }
      case "worker-frame-committed":
        // The worker's draws never touch the main thread, so under permanent
        // hosts nothing else asks the window host to resample this canvas
        // (measured on Teapot: 60 frames/s drawn, 0.2 frames/s shown).
        // Without hosts the browser presents the worker's frames itself and
        // the surface is not display-paced: a stray commit must not start a
        // second, main-thread-driven draw loop beside the worker's own.
        if (!this.#workerOwned || !hostsEnabled()) return { type: "none" };
        invalidateHostedDescendant(this.#element);
        // Sample once more a frame later. The commit message can beat the
        // frame itself to the main thread; a continuous renderer hides that,
        // but a push-driven engine's LAST frame (the cursor's final position)
        // would stay one frame stale forever.
        this.#trailingResampleRaf ||= requestAnimationFrame(() => {
          this.#trailingResampleRaf = 0;
          invalidateHostedDescendant(this.#element);
        });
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
      case "blit-image":
        this.#ensureNativeContext().drawImage(materializeImage(action.image), action.x, action.y);
        invalidateHostedDescendant(this.#element);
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
      case "pixel-resize":
        this.#setBacking(action.width, action.height);
        return { type: "none" };
      case "pixel-fill": {
        const context = this.#ensureNativeContext();
        context.fillStyle = action.color;
        context.fillRect(0, 0, this.#element.width, this.#element.height);
        return { type: "none" };
      }
      case "pixel-clear":
        this.#ensureNativeContext().clearRect(0, 0, this.#element.width, this.#element.height);
        return { type: "none" };
      case "pixel-stamp-line":
        stampLine(
          this.#ensureNativeContext(),
          action.x0,
          action.y0,
          action.x1,
          action.y1,
          action.color,
          action.size,
        );
        return { type: "none" };
      case "pixel-stroke-rect":
        strokeRect(
          this.#ensureNativeContext(),
          action.x0,
          action.y0,
          action.x1,
          action.y1,
          action.color,
          action.size,
        );
        return { type: "none" };
      case "pixel-stroke-ellipse":
        strokeEllipse(
          this.#ensureNativeContext(),
          action.x0,
          action.y0,
          action.x1,
          action.y1,
          action.color,
          action.size,
        );
        return { type: "none" };
      case "pixel-flood-fill":
        floodFill(this.#ensureNativeContext(), action.x, action.y, action.color);
        return { type: "none" };
      case "pixel-pick-color":
        return {
          type: "canvas-color",
          color: pickColor(this.#ensureNativeContext(), action.x, action.y),
        };
      case "pixel-read": {
        const context = this.#ensureNativeContext();
        const image = context.getImageData(0, 0, this.#element.width, this.#element.height);
        return {
          type: "canvas-pixels",
          pixels: {
            width: this.#element.width,
            height: this.#element.height,
            data: new Uint8ClampedArray(image.data),
          },
        };
      }
      case "pixel-overlay": {
        const context = this.#ensureNativeContext();
        const overlay = this.#element.ownerDocument.createElement("canvas");
        overlay.width = action.pixels.width;
        overlay.height = action.pixels.height;
        const overlayContext = overlay.getContext("2d");
        if (!overlayContext) throw new Error("Canvas: pixel overlay unavailable");
        overlayContext.putImageData(
          new ImageData(
            new Uint8ClampedArray(action.pixels.data),
            action.pixels.width,
            action.pixels.height,
          ),
          0,
          0,
        );
        context.drawImage(overlay, 0, 0);
        return { type: "none" };
      }
      case "pixel-snapshot": {
        const src = this.#element.toDataURL("image/png");
        return {
          type: "canvas-image",
          image: { type: "image", src, width: this.#element.width, height: this.#element.height },
        };
      }
      case "camera-sample": {
        const width = Math.max(1, Math.floor(action.width));
        const height = Math.max(1, Math.floor(action.height));
        this.#setBacking(width, height);
        const context = this.#ensureNativeContext();
        context.save();
        context.translate(width, 0);
        context.scale(-1, 1);
        context.drawImage(drawableFrameSource(action.frame), 0, 0, width, height);
        context.restore();
        const image = context.getImageData(0, 0, width, height);
        return {
          type: "canvas-pixels",
          pixels: { width, height, data: new Uint8ClampedArray(image.data) },
        };
      }
      case "camera-frame": {
        const width = Math.max(1, Math.floor(action.width));
        const height = Math.max(1, Math.floor(action.height));
        this.#setBacking(width, height);
        const context = this.#ensureNativeContext();
        context.save();
        if (action.mirror) {
          context.translate(width, 0);
          context.scale(-1, 1);
        }
        context.drawImage(drawableFrameSource(action.frame), 0, 0, width, height);
        context.restore();
        return { type: "none" };
      }
      case "camera-overlay": {
        const context = this.#ensureNativeContext();
        context.save();
        context.globalCompositeOperation = action.composite ?? "source-over";
        context.fillStyle = resolveCanvasColor(this.#element, action.color);
        if (action.scanlines) {
          for (let y = 0; y < this.#element.height; y += action.scanlines.step)
            context.fillRect(0, y, this.#element.width, action.scanlines.height);
        } else {
          context.fillRect(0, 0, this.#element.width, this.#element.height);
        }
        context.restore();
        return { type: "none" };
      }
      case "camera-text": {
        const { lines, cellWidth, cellHeight, size, color, background } = action.grid;
        const columns = lines.reduce((n, line) => Math.max(n, line.length), 0);
        const width = Math.max(1, Math.ceil(columns * cellWidth));
        const height = Math.max(1, Math.ceil(lines.length * cellHeight));
        this.#setBacking(width, height);
        const context = this.#ensureNativeContext();
        context.save();
        context.fillStyle = resolveCanvasColor(this.#element, background);
        context.fillRect(0, 0, width, height);
        context.font = `${size}px ${MONO_FONT_STACK}`;
        context.textBaseline = "top";
        context.fillStyle = resolveCanvasColor(this.#element, color);
        lines.forEach((line, row) => context.fillText(line, 0, row * cellHeight));
        context.restore();
        return { type: "none" };
      }
      case "camera-snapshot": {
        const src = this.#element.toDataURL("image/jpeg", 0.9);
        return {
          type: "canvas-image",
          image: { type: "image", src, width: this.#element.width, height: this.#element.height },
        };
      }
      case "camera-mask": {
        const context = this.#ensureNativeContext();
        const width = this.#element.width;
        context.save();
        context.globalCompositeOperation = "destination-in";
        context.translate(width, 0);
        context.scale(-1, 1);
        context.drawImage(drawableFrameSource(action.mask), 0, 0, width, this.#element.height);
        context.restore();
        context.globalCompositeOperation = "destination-over";
        context.fillStyle = "#00b140";
        context.fillRect(0, 0, width, this.#element.height);
        context.globalCompositeOperation = "source-over";
        return { type: "none" };
      }
      case "request-pointer-lock":
        if (!this.#isPointerLocked()) this.#element.requestPointerLock?.();
        return { type: "none" };
      case "exit-pointer-lock":
        if (this.#isPointerLocked()) document.exitPointerLock?.();
        return { type: "none" };
    }
  }

  #ensureNativeContext(): CanvasRenderingContext2D {
    if (this.profile === "skia")
      throw new Error("Skia Canvas drawing requires its CanvasKit surface receipt");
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
    return (root.pointerLockElement ?? document.pointerLockElement) === this.#element;
  }

  #setBacking(width: number, height: number): void {
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (this.profile === "skia" && this.#skia) {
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
    if (this.#disposed || this.#skia) {
      presentation.dispose();
      if (this.#disposed) throw new Error("Skia Canvas was disposed during initialization");
      throw new Error("Skia Canvas surface was initialized twice");
    }
    this.#skia = {
      generation: ++this.#skiaGeneration,
      kit,
      presentation,
    };
  }

  #borrowSkiaSurface(): CanvasKitSurfaceReceipt {
    if (this.profile !== "skia") throw new Error("Canvas is not a Skia surface");
    const record = this.#skia;
    if (!record) throw new Error("Skia Canvas surface is not ready");
    const current = () => !this.#disposed && this.#skia === record;
    return Object.freeze({
      type: "canvaskit-surface" as const,
      kit: record.kit,
      surface: record.presentation.surface,
      current,
      present: () => {
        if (!current()) throw new Error("CanvasKit surface receipt is stale");
        record.presentation.surface.flush();
        if (!current())
          throw new Error("CanvasKit surface receipt became stale during presentation");
        record.presentation.present();
        invalidateHostedDescendant(this.#element);
      },
    });
  }

  #clientBox(): { width: number; height: number; dpr: number } {
    return {
      width: this.#element.clientWidth,
      height: this.#element.clientHeight,
      dpr: Math.max(1, globalThis.devicePixelRatio || 1),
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
      const refocus = (): void => {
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
function materializeImage(image: CanvasImage): CanvasImageSource {
  const native = new Image();
  native.src = image.src;
  return native;
}
