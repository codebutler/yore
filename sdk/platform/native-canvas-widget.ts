// Temporary native canvas host for engines that still require an
// HTMLCanvasElement. This is deliberately outside sdk/gui's public toolkit:
// ordinary application drawing uses the retained Canvas widget. Delete this
// adapter as the remaining engine hosts move behind renderer capabilities.

import { Widget } from "../gui/internal/legacy/widget.ts";
import { effect, signal } from "../gui/reactive.ts";
import type { Rect } from "./dom.ts";

interface NativeCanvasSize {
  readonly w: number;
  readonly h: number;
}

interface NativeCanvasPointer {
  readonly x: number;
  readonly y: number;
}

function listen(target: EventTarget, type: string, fn: (event: Event) => void): () => void {
  target.addEventListener(type, fn);
  return () => target.removeEventListener(type, fn);
}

export class NativeCanvas extends Widget {
  #off: OffscreenCanvas | null = null;
  #ctx: OffscreenCanvasRenderingContext2D | null = null;
  #transferredToWorker = false;
  #contextOptions: { readonly willReadFrequently?: boolean } | undefined;
  #size = signal<NativeCanvasSize>({ w: 0, h: 0 });
  #fixed: NativeCanvasSize | null = null;

  constructor(contextOptions?: { readonly willReadFrequently?: boolean }) {
    super("canvas");
    this.set("display", "block");
    this.#contextOptions = contextOptions;
    const ro = new ResizeObserver(() => this.#measure());
    ro.observe(this.node);
    this.disposers.push(() => ro.disconnect());
  }

  #ensureContext(): OffscreenCanvasRenderingContext2D {
    if (this.#transferredToWorker) {
      throw new Error("Canvas: rendering control belongs to a worker");
    }
    if (this.#ctx) return this.#ctx;
    const off = (this.node as HTMLCanvasElement).transferControlToOffscreen();
    const ctx = off.getContext("2d", this.#contextOptions);
    if (!ctx) throw new Error("Canvas: 2d context unavailable");
    this.#off = off;
    this.#ctx = ctx;
    if (this.#fixed) {
      off.width = this.#fixed.w;
      off.height = this.#fixed.h;
      this.#size.set(this.#fixed);
    } else {
      this.#measure();
    }
    return ctx;
  }

  context(): OffscreenCanvasRenderingContext2D {
    return this.#ensureContext();
  }

  ctx(): OffscreenCanvasRenderingContext2D {
    return this.#ensureContext();
  }

  transferToWorker(width: number, height: number): OffscreenCanvas {
    if (this.#ctx || this.#off || this.#transferredToWorker) {
      throw new Error("Canvas: rendering control was already claimed");
    }
    const off = (this.node as HTMLCanvasElement).transferControlToOffscreen();
    off.width = width;
    off.height = height;
    this.#off = off;
    this.#transferredToWorker = true;
    return off;
  }

  dpr(): number {
    return globalThis.devicePixelRatio || 1;
  }

  backing(w: number, h: number): this {
    this.#fixed = { w, h };
    const ctx = this.#ensureContext();
    ctx.canvas.width = w;
    ctx.canvas.height = h;
    this.#size.set({ w, h });
    return this;
  }

  setBacking(w: number, h: number): this {
    return this.backing(w, h);
  }

  clientBox(): { width: number; height: number; dpr: number } {
    return {
      width: this.node.clientWidth,
      height: this.node.clientHeight,
      dpr: this.dpr(),
    };
  }

  clientRect(): Rect {
    return this.rect();
  }

  computedStyle(property: string): string {
    return getComputedStyle(this.node).getPropertyValue(property);
  }

  fitBackingToClientBox(): { width: number; height: number; dpr: number } {
    const box = this.clientBox();
    if (box.width && box.height) {
      this.#fixed = null;
      const ctx = this.#ensureContext();
      ctx.canvas.width = Math.round(box.width * box.dpr);
      ctx.canvas.height = Math.round(box.height * box.dpr);
      this.#size.set({ w: box.width, h: box.height });
    }
    return box;
  }

  #measure(): void {
    if (this.#fixed) return;
    const dpr = globalThis.devicePixelRatio || 1;
    const w = this.node.clientWidth;
    const h = this.node.clientHeight;
    if (!w || !h) return;
    if (this.#ctx) {
      this.#ctx.canvas.width = Math.round(w * dpr);
      this.#ctx.canvas.height = Math.round(h * dpr);
    }
    this.#size.set({ w, h });
  }

  #applyTransform(): void {
    const dpr = this.#fixed ? 1 : globalThis.devicePixelRatio || 1;
    this.#ensureContext().setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  paint(fn: (ctx: OffscreenCanvasRenderingContext2D, size: NativeCanvasSize) => void): this {
    const ctx = this.#ensureContext();
    return this.own(
      effect(() => {
        const size = this.#size.get();
        if (!size.w) return;
        this.#applyTransform();
        fn(ctx, size);
      }),
    );
  }

  onFrame(
    fn: (dt: number, ctx: OffscreenCanvasRenderingContext2D, size: NativeCanvasSize) => void,
  ): this {
    const ctx = this.#ensureContext();
    let raf = 0;
    let last = performance.now();
    const loop = (t: number) => {
      const dt = Math.min((t - last) / 1000, 0.1);
      last = t;
      const size = this.#size.get();
      if (size.w) {
        this.#applyTransform();
        fn(dt, ctx, size);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    this.disposers.push(() => cancelAnimationFrame(raf));
    return this;
  }

  onPointerMove(fn: (point: NativeCanvasPointer) => void): this {
    return this.own(
      listen(this.node, "pointermove", (event) => {
        const pointer = event as PointerEvent;
        fn({ x: pointer.offsetX, y: pointer.offsetY });
      }),
    );
  }

  onPointerLeave(fn: () => void): this {
    return this.own(listen(this.node, "pointerleave", fn));
  }

  focus(): this {
    this.node.focus();
    return this;
  }

  blur(): this {
    this.node.blur();
    return this;
  }
}
