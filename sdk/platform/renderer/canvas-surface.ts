// Renderer-private imperative canvas capability. GUI code sees only the
// OffscreenCanvas drawing surface; the native canvas element never crosses
// this boundary.

import type { CanvasSurfaceAction, CanvasSurfaceState, RenderResult } from "./types.ts";

export class DomCanvasSurface {
  readonly #element: HTMLCanvasElement;
  #offscreen: OffscreenCanvas | null = null;
  #context: OffscreenCanvasRenderingContext2D | null = null;
  #workerOwned = false;

  constructor(element: HTMLCanvasElement, state: CanvasSurfaceState) {
    this.#element = element;
    this.update(state);
  }

  update(state: CanvasSurfaceState): void {
    this.#element.style.display = "block";
    this.#element.style.imageRendering = state.pixelated ? "pixelated" : "auto";
    if (!state.fixed || state.width === undefined || state.height === undefined) return;
    this.#setBacking(state.width, state.height);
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
        if (this.#offscreen || this.#context || this.#workerOwned) {
          throw new Error("Canvas: rendering control was already claimed");
        }
        const canvas = this.#element.transferControlToOffscreen();
        canvas.width = Math.max(1, Math.floor(action.width));
        canvas.height = Math.max(1, Math.floor(action.height));
        this.#offscreen = canvas;
        this.#workerOwned = true;
        return { type: "canvas-transfer", canvas };
      }
    }
  }

  #ensureContext(willReadFrequently = false): OffscreenCanvasRenderingContext2D {
    if (this.#workerOwned) throw new Error("Canvas: rendering control belongs to a worker");
    if (this.#context) return this.#context;
    const canvas = this.#element.transferControlToOffscreen();
    const context = canvas.getContext("2d", { willReadFrequently });
    if (!context) throw new Error("Canvas: 2d context unavailable");
    this.#offscreen = canvas;
    this.#context = context;
    return context;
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
}
