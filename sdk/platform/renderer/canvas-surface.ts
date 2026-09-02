// Renderer-private imperative canvas capability. GUI code sees only the
// OffscreenCanvas drawing surface; the native canvas element never crosses
// this boundary.

import type { CanvasSurfaceAction, CanvasSurfaceState, RenderResult } from "./types.ts";

export class DomCanvasSurface {
  readonly #element: HTMLCanvasElement;
  #offscreen: OffscreenCanvas | null = null;
  #context: OffscreenCanvasRenderingContext2D | null = null;
  #workerOwned = false;
  #refocusDispose: (() => void) | null = null;
  #refocusPending = false;
  #refocusEnabled = false;
  #nativeContext: CanvasRenderingContext2D | null = null;
  readonly #pointerLockChange: () => void;

  constructor(
    element: HTMLCanvasElement,
    state: CanvasSurfaceState,
    onPointerLockChange: (locked: boolean) => void = () => {},
  ) {
    this.#element = element;
    this.#pointerLockChange = () => onPointerLockChange(this.#isPointerLocked());
    document.addEventListener("pointerlockchange", this.#pointerLockChange);
    this.update(state);
  }

  update(state: CanvasSurfaceState): void {
    this.#element.style.display = "block";
    this.#element.style.imageRendering = state.pixelated ? "pixelated" : "auto";
    this.#syncRefocus(state.refocusWithinWindow === true);
    if (!state.fixed || state.width === undefined || state.height === undefined) return;
    this.#setBacking(state.width, state.height);
  }

  dispose(): void {
    this.#refocusEnabled = false;
    this.#refocusDispose?.();
    this.#refocusDispose = null;
    this.#refocusPending = false;
    document.removeEventListener("pointerlockchange", this.#pointerLockChange);
  }

  command(action: CanvasSurfaceAction): RenderResult {
    switch (action.type) {
      case "context":
        return {
          type: "canvas-context",
          context: this.#ensureContext(action.willReadFrequently),
        };
      case "set-backing":
        this.#setBacking(action.width, action.height);
        return { type: "none" };
      case "fit-backing": {
        const box = this.#clientBox();
        if (box.width > 0 && box.height > 0) {
          this.#setBacking(Math.round(box.width * box.dpr), Math.round(box.height * box.dpr));
        }
        return { type: "canvas-client-box", box };
      }
      case "client-box":
        return { type: "canvas-client-box", box: this.#clientBox() };
      case "computed-style":
        return {
          type: "canvas-style",
          value: getComputedStyle(this.#element).getPropertyValue(action.property),
        };
      case "transfer-to-worker": {
        if (this.#offscreen || this.#context || this.#nativeContext || this.#workerOwned) {
          throw new Error("Canvas: rendering control was already claimed");
        }
        const canvas = this.#element.transferControlToOffscreen();
        canvas.width = Math.max(1, Math.floor(action.width));
        canvas.height = Math.max(1, Math.floor(action.height));
        this.#offscreen = canvas;
        this.#workerOwned = true;
        return { type: "canvas-transfer", canvas };
      }
      case "blit-image-bitmap":
        this.#ensureNativeContext().drawImage(action.bitmap, action.x, action.y);
        return { type: "none" };
      case "put-image-data":
        this.#ensureNativeContext().putImageData(action.data, action.x, action.y);
        return { type: "none" };
      case "request-pointer-lock":
        if (!this.#isPointerLocked()) this.#element.requestPointerLock?.();
        return { type: "none" };
      case "exit-pointer-lock":
        if (this.#isPointerLocked()) document.exitPointerLock?.();
        return { type: "none" };
    }
  }

  #ensureContext(willReadFrequently = false): OffscreenCanvasRenderingContext2D {
    if (this.#workerOwned || this.#nativeContext) {
      throw new Error("Canvas: rendering control was already claimed");
    }
    if (this.#context) return this.#context;
    const canvas = this.#element.transferControlToOffscreen();
    const context = canvas.getContext("2d", { willReadFrequently });
    if (!context) throw new Error("Canvas: 2d context unavailable");
    this.#offscreen = canvas;
    this.#context = context;
    return context;
  }

  #ensureNativeContext(): CanvasRenderingContext2D {
    if (this.#offscreen || this.#context || this.#workerOwned) {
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
    if (this.#offscreen) {
      if (this.#offscreen.width !== nextWidth) this.#offscreen.width = nextWidth;
      if (this.#offscreen.height !== nextHeight) this.#offscreen.height = nextHeight;
      return;
    }
    if (this.#element.width !== nextWidth) this.#element.width = nextWidth;
    if (this.#element.height !== nextHeight) this.#element.height = nextHeight;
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
