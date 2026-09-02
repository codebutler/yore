// Retained Canvas widget (#950). Declarative scenes remain closed value data;
// imperative drawing goes through a renderer-private OffscreenCanvas surface.

import type {
  CanvasClientBox,
  CanvasPrimitive,
  CanvasSurfaceAction,
  CanvasSurfaceState,
  PaintState,
  Rect,
  RenderResult,
} from "../../platform/renderer/types.ts";
import { effect, signal, type ReadSignal } from "../reactive.ts";
import { RWidget } from "./widget.ts";

export interface CanvasSize {
  readonly w: number;
  readonly h: number;
}

export interface CanvasPointer {
  readonly x: number;
  readonly y: number;
}

export interface CanvasBlitTarget {
  putImageData(data: ImageData, x: number, y: number): void;
  drawImageBitmap(bitmap: ImageBitmap, x: number, y: number): void;
}

type CanvasMode = "unset" | "scene" | "imperative" | "blit" | "worker";

export class RCanvas extends RWidget {
  #width = 300;
  #height = 150;
  #fixed = false;
  #pixelated = false;
  #refocusWithinWindow = false;
  #resolution: "fixed" | "device" = "fixed";
  #primitives: readonly CanvasPrimitive[] = [];
  #mode: CanvasMode = "unset";
  #context: OffscreenCanvasRenderingContext2D | null = null;
  #contextOptions: { readonly willReadFrequently?: boolean };
  #size = signal<CanvasSize>({ w: 0, h: 0 });
  #pointerLocked = false;

  constructor(contextOptions: { readonly willReadFrequently?: boolean } = {}) {
    super("canvas");
    this.#contextOptions = contextOptions;
    this.#commitSurface();
    this.imageRendering("auto");
    this.onResize(({ width, height }) => {
      if (this.#fixed) {
        this.#size.set({ w: this.#width, h: this.#height });
      } else if (this.#mode === "imperative") {
        const box = this.fitBackingToClientBox();
        this.#size.set({ w: box.width, h: box.height });
      } else {
        this.#size.set({ w: width, h: height });
      }
    });
    this.onCanvasPointerLockEvent((event) => {
      this.#pointerLocked = event.locked;
    });
  }

  backing(width: number, height: number): this {
    this.#width = Math.max(1, Math.floor(width));
    this.#height = Math.max(1, Math.floor(height));
    this.#fixed = true;
    this.#size.set({ w: this.#width, h: this.#height });
    this.#commitSurface();
    if (this.#mode === "scene") this.#commitScene();
    if (this.lifecycle === "mounted" && (this.#mode === "imperative" || this.#mode === "blit")) {
      this.#write({ type: "set-backing", width: this.#width, height: this.#height });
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

  keepFocused(value = true): this {
    this.#refocusWithinWindow = value;
    return this.#commitSurface();
  }

  scene(primitives: readonly CanvasPrimitive[]): this {
    if (this.#mode === "imperative" || this.#mode === "blit" || this.#mode === "worker") {
      throw new Error("Canvas: an imperative surface cannot become a retained scene");
    }
    this.#mode = "scene";
    this.#primitives = primitives;
    return this.#commitScene();
  }

  bindScene(primitives: ReadSignal<readonly CanvasPrimitive[]>): this {
    return this.own(effect(() => this.scene(primitives.get())));
  }

  context(): OffscreenCanvasRenderingContext2D {
    if (this.#mode === "scene" || this.#mode === "blit" || this.#mode === "worker") {
      throw new Error("Canvas: rendering control was already claimed");
    }
    this.#mode = "imperative";
    if (this.#context) return this.#context;
    const result = this.#write({ type: "context", ...this.#contextOptions });
    if (result.type !== "canvas-context") throw new Error("renderer returned no canvas context");
    this.#context = result.context;
    if (this.#fixed) this.#write({ type: "set-backing", width: this.#width, height: this.#height });
    return result.context;
  }

  ctx(): OffscreenCanvasRenderingContext2D {
    return this.context();
  }

  transferToWorker(width: number, height: number): OffscreenCanvas {
    if (this.#mode !== "unset") throw new Error("Canvas: rendering control was already claimed");
    const result = this.#write({ type: "transfer-to-worker", width, height });
    if (result.type !== "canvas-transfer") throw new Error("renderer returned no canvas transfer");
    this.#mode = "worker";
    this.#fixed = true;
    this.#width = width;
    this.#height = height;
    this.#size.set({ w: width, h: height });
    return result.canvas;
  }

  blitTarget(): CanvasBlitTarget {
    if (this.#mode !== "unset" && this.#mode !== "blit") {
      throw new Error("Canvas: rendering control was already claimed");
    }
    this.#mode = "blit";
    return {
      putImageData: (data, x, y) => {
        this.#expectNone(this.#write({ type: "put-image-data", data, x, y }));
      },
      drawImageBitmap: (bitmap, x, y) => {
        this.#expectNone(this.#write({ type: "blit-image-bitmap", bitmap, x, y }));
      },
    };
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

  computedStyle(property: string): string {
    const result = this.#write({ type: "computed-style", property });
    if (result.type !== "canvas-style") throw new Error("renderer returned no canvas style");
    return result.value;
  }

  fitBackingToClientBox(): CanvasClientBox {
    this.#fixed = false;
    this.#commitSurface();
    const result = this.#write({ type: "fit-backing" });
    if (result.type !== "canvas-client-box") throw new Error("renderer returned no canvas box");
    return result.box;
  }

  override paint(changes: Partial<PaintState>): this;
  override paint(fn: (ctx: OffscreenCanvasRenderingContext2D, size: CanvasSize) => void): this;
  override paint(
    value:
      | Partial<PaintState>
      | ((ctx: OffscreenCanvasRenderingContext2D, size: CanvasSize) => void),
  ): this {
    if (typeof value !== "function") return super.paint(value);
    if (this.#mode === "scene" || this.#mode === "blit" || this.#mode === "worker") {
      throw new Error("Canvas: rendering control was already claimed");
    }
    this.#mode = "imperative";
    return this.own(
      effect(() => {
        const size = this.#size.get();
        if (!size.w || this.lifecycle !== "mounted") return;
        const context = this.context();
        const dpr = this.#fixed ? 1 : this.clientBox().dpr;
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        value(context, size);
      }),
    );
  }

  onFrame(
    fn: (dt: number, ctx: OffscreenCanvasRenderingContext2D, size: CanvasSize) => void,
  ): this {
    if (this.#mode === "scene" || this.#mode === "blit" || this.#mode === "worker") {
      throw new Error("Canvas: rendering control was already claimed");
    }
    this.#mode = "imperative";
    let frame = 0;
    let last = performance.now();
    const draw = (now: number): void => {
      const size = this.#size.get();
      if (size.w && this.lifecycle === "mounted") {
        const context = this.context();
        const dpr = this.#fixed ? 1 : this.clientBox().dpr;
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        fn(Math.min((now - last) / 1000, 0.1), context, size);
      }
      last = now;
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return this.own(() => cancelAnimationFrame(frame));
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
