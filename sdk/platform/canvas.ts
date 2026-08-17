// sdk/platform/canvas.ts — the on-screen 2D-canvas primitive (#627 Phase 3).
//
// Driver code that owns a `<canvas>` — a game playfield, MIDI piano-roll,
// waveform, or guest VM screen — needs the drawing context and backing-store
// size in addition to the element itself. This module owns that surface.
//
// THE TYPING TRICK (precedent: sdk/gui/toolkit.ts's `Canvas` widget). An
// on-screen canvas is a real `HTMLCanvasElement`, but its 2D context is handed
// back to DOM-free callers typed as `OffscreenCanvasRenderingContext2D` — a
// webworker-lib type, legal under the no-DOM gate (`tsconfig.nodom.json` compiles
// app code with lib `es2022`+`webworker`, no `dom`). We obtain a GENUINE one via
// `transferControlToOffscreen()`: the element becomes a placeholder that displays
// whatever its `OffscreenCanvas` draws, so the on-screen pixels are real while the
// context type is the DOM-free one. The whole 2D drawing surface (fillRect, arc,
// setTransform, drawImage, gradients, …) is identical between the two context
// types, so a caller draws exactly as before — it just can't name a DOM-only
// method, which is the point.
//
// requestAnimationFrame / cancelAnimationFrame / performance.now are already
// legal under `es2022`+`webworker`, so a driver's animation loop needs NO seam
// here — it calls them directly. This module only covers what a canvas element
// uniquely needs: context access + backing-store sizing + the CSS-box/dpr read.
//
// A canvas whose bitmap is pinned (transferControlToOffscreen locks the ELEMENT's
// intrinsic `.width`/`.height`): drive the backing store through `setBacking` /
// `fitBackingToClientBox`, never the element attributes — those go through the
// context's own `OffscreenCanvas`, which is what this handle mutates.

import type { Dispose, Rect } from "./dom.ts";

/** Forwarded to `getContext("2d", …)` when constructing a surface — the one
 *  option a scratch/sampling canvas needs (`willReadFrequently`, cam's sampler
 *  canvas reads `getImageData` back every frame). Our own narrow shape rather
 *  than naming the real `CanvasRenderingContext2DSettings` DOM type at a
 *  DOM-free call site — callers only ever pass plain data here. */
export interface CanvasContextOptions {
  readonly willReadFrequently?: boolean;
}

/** The on-screen box of a canvas, in CSS pixels, plus the `devicePixelRatio`
 *  in effect — the two numbers a caller multiplies to pick a crisp backing-store
 *  resolution (`round(width * dpr)` device pixels). The DOM-free read of
 *  `clientWidth`/`clientHeight` + `devicePixelRatio` a canvas driver hand-rolls
 *  at every resize. */
export interface CanvasBox {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

/** A handle over a single on-screen `<canvas>` plus its 2D context and
 *  backing-store/size reads. Construct via `createCanvas()` (fresh) or
 *  `asCanvas(el)` (adopt an existing canvas); both take
 *  the canvas's control offscreen exactly once, so a given element becomes a
 *  `CanvasEl` at most once. */
export class CanvasEl {
  /** The canvas element. Its backing store is owned by the methods below, not
   *  by `el`'s attributes (control is transferred offscreen). */
  readonly el: HTMLCanvasElement;
  #ctx: OffscreenCanvasRenderingContext2D;

  constructor(el: HTMLElement, contextOptions?: CanvasContextOptions) {
    if (!(el instanceof HTMLCanvasElement)) {
      throw new Error("CanvasEl: element is not a <canvas>");
    }
    this.el = el;
    const off = el.transferControlToOffscreen();
    const ctx = off.getContext("2d", contextOptions);
    if (!ctx) throw new Error("CanvasEl: 2d context unavailable");
    this.#ctx = ctx;
  }

  /** The 2D drawing context, typed as the webworker-lib
   *  `OffscreenCanvasRenderingContext2D` so DOM-free callers may hold it (see the
   *  module header). Draw exactly as with a `CanvasRenderingContext2D`. */
  ctx(): OffscreenCanvasRenderingContext2D {
    return this.#ctx;
  }

  /** The current `devicePixelRatio` (1 when the platform reports none) — exposed
   *  so a caller can size a fixed-resolution backing store against it, or convert
   *  between CSS and device pixels. */
  dpr(): number {
    return globalThis.devicePixelRatio || 1;
  }

  /** Set the backing-store bitmap to exactly `w`×`h` DEVICE pixels. Like any
   *  canvas dimension write, this resets the context's drawing transform, so a
   *  caller that draws in CSS pixels re-applies its `setTransform(dpr, …)` after.
   *  Use for a fixed-resolution surface (a 320×200 guest screen, a 360×600
   *  playfield the CSS box then scales). */
  setBacking(w: number, h: number): void {
    this.#ctx.canvas.width = w;
    this.#ctx.canvas.height = h;
  }

  /** The canvas's on-screen CSS box (`clientWidth`/`clientHeight`) plus the live
   *  `dpr` — read after layout. A driver that tracks its host's size reads this,
   *  then either draws in CSS px against a `dpr`-scaled backing or picks its own
   *  resolution. */
  clientBox(): CanvasBox {
    return { width: this.el.clientWidth, height: this.el.clientHeight, dpr: this.dpr() };
  }

  /** The canvas's viewport-relative layout rectangle (`getBoundingClientRect`)
   *  — left/top/right/bottom plus width/height, all CSS px. A game converting a
   *  pointer's client coords to canvas-local pixels (`clientX - clientRect().left`)
   *  reads this; `clientBox()` alone can't, since it carries no origin. */
  clientRect(): Rect {
    const rect = this.el.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  }

  /** Set an inline style property on the canvas element itself — a narrow,
   *  named METHOD (never the `.el` escape hatch) for the one thing a surface
   *  owner legitimately needs post-attach: a live cosmetic toggle with no
   *  other seam (cam's per-filter `image-rendering: pixelated` vs `auto`).
   *  Same posture as `EngineHost.canvasEl()` handing out class-only cosmetic
   *  control — this stays a single property/value passthrough, not a whole
   *  element handout. */
  style(prop: string, value: string): void {
    this.el.style.setProperty(prop, value);
  }

  /** Add a CSS class to the canvas element itself — same narrow-named-method
   *  posture as `style()` (never the `.el` escape hatch): a surface owner's
   *  own stylesheet keys on a cosmetic class (butler's `.butler-mouth`
   *  cutout geometry). */
  addClass(c: string): void {
    this.el.classList.add(c);
  }
  /** Set an attribute on the canvas element itself (butler's mouth canvas is
   *  `aria-hidden` — decorative, not part of the a11y tree). */
  attr(name: string, value: string): void {
    this.el.setAttribute(name, value);
  }
  /** A resolved computed-style property read off the canvas element itself
   *  (butler's mouth waveform samples `--c-accent`/`--bg-window` theme
   *  tokens to pick its trace/cutout colors). */
  computedStyle(prop: string): string {
    return getComputedStyle(this.el).getPropertyValue(prop);
  }

  /** Click on the canvas, as plain viewport coordinates — the one pointer
   *  event a passive surface (a visualizer whose click cycles its mode, a
   *  strip whose click selects a column) needs without the whole
   *  `onElementPointerStream` vocabulary. Caller owns the disposer. */
  onClick(fn: (x: number, y: number) => void): Dispose {
    const listener = (event: MouseEvent) => fn(event.clientX, event.clientY);
    this.el.addEventListener("click", listener);
    return () => this.el.removeEventListener("click", listener);
  }

  /** dpr-aware convenience: size the backing store to the CSS box × dpr
   *  (`round(clientWidth * dpr)` × `round(clientHeight * dpr)`) and return that
   *  box — the exact "crisp fill of my host" pattern a canvas driver runs on every
   *  resize/frame. Draw in CSS pixels after applying `setTransform(dpr, 0, 0, dpr,
   *  0, 0)` (the dimension write above resets the transform). No-op-safe: a zero
   *  box leaves the backing untouched (nothing to draw into yet). */
  fitBackingToClientBox(): CanvasBox {
    const box = this.clientBox();
    if (box.width && box.height) {
      this.setBacking(Math.round(box.width * box.dpr), Math.round(box.height * box.dpr));
    }
    return box;
  }
}

/** The DOM-free half of `CanvasEl` — everything except `.el` (element
 *  composition/attachment stays a platform-only concern; a caller that only
 *  draws and sizes — a toy game behind `js/lib/toy-shell.ts`'s `ToyHost`, or
 *  driver code behind a `.hostEl()` host — never needs to touch the element
 *  itself, so it's typed against this narrower shape instead of `CanvasEl`).
 *  `CanvasEl` satisfies this structurally already; there's no separate
 *  construction path — a caller just hands out a `CanvasEl` where a
 *  `CanvasSurface` is expected (#627 Phase 3 §2). */
export interface CanvasSurface {
  ctx(): OffscreenCanvasRenderingContext2D;
  dpr(): number;
  setBacking(w: number, h: number): void;
  clientBox(): CanvasBox;
  clientRect(): Rect;
  fitBackingToClientBox(): CanvasBox;
}

/** Create a fresh detached `<canvas>` as a `CanvasEl` — append its `.el` where it
 *  should live and drive its context/sizing through the handle. Never attached
 *  to any host — the scratch/sampling shape (cam's downsample buffer). */
export function createCanvas(contextOptions?: CanvasContextOptions): CanvasEl {
  return new CanvasEl(document.createElement("canvas"), contextOptions);
}

/** Adopt an existing `<canvas>` `HTMLElement` (a `.hostEl()` handout, say) as a `CanvasEl`.
 *  Throws if the element isn't a canvas or its control was already transferred —
 *  a canvas becomes a `CanvasEl` at most once. */
export function asCanvas(el: HTMLElement, contextOptions?: CanvasContextOptions): CanvasEl {
  return new CanvasEl(el, contextOptions);
}

/** Transfer `el`'s rendering control to a fresh OffscreenCanvas for handoff
 *  to a WORKER-hosted engine that calls `getContext` on it ITSELF (Executor's
 *  model: the emscripten glue instantiates entirely inside a dedicated Worker
 *  — MODULARIZE + PROXY_TO_PTHREAD, so the worker is the "main runtime
 *  thread" — rather than in-page via a `sdk/platform/engine-host.ts` `boot()`
 *  call; see `js/apps/executor/executor-worker.ts`). Returns the raw,
 *  UNTOUCHED OffscreenCanvas (a webworker-lib type, legal under the no-DOM
 *  gate) meant to be `postMessage`d as a transferable — nothing on this side
 *  may call `getContext` on it afterward. The opposite shape from `CanvasEl`
 *  (whose context stays inside platform): a canvas becomes ONE of the two —
 *  a `CanvasEl` or a worker transfer — at most once. Throws if `el` isn't a
 *  canvas. */
export function transferCanvasToWorker(el: HTMLElement): OffscreenCanvas {
  if (!(el instanceof HTMLCanvasElement)) {
    throw new Error("transferCanvasToWorker: element is not a <canvas>");
  }
  return el.transferControlToOffscreen();
}

/** Encode `data` as a `data:` URL via a detached scratch `<canvas>` — for
 *  building a CSS `cursor: url(...)` from a small in-memory bitmap (a
 *  worker-hosted engine's own cursor image — Executor's classic 16×16 Mac
 *  cursor block). `toDataURL` is `HTMLCanvasElement`-only (no OffscreenCanvas
 *  equivalent, and it must be synchronous here), so this is the one
 *  legitimate reason this module reaches past `CanvasEl`'s offscreen-transfer
 *  contract — the scratch canvas is never attached to any host. */
export function dataUrlFromImageData(data: ImageData): string {
  const scratch = document.createElement("canvas");
  scratch.width = data.width;
  scratch.height = data.height;
  const ctx = scratch.getContext("2d");
  if (!ctx) return "";
  ctx.putImageData(data, 0, 0);
  return scratch.toDataURL();
}

/** Append a `CanvasEl` straight to `document.body` — the body-mounted
 *  fullscreen-layer pattern (a wallpaper's `position: fixed; inset: 0` canvas
 *  at its own z-index), returning a disposer that removes it. Same posture as
 *  `Host.canvas()`: the `.el` reach lives HERE, inside platform, so a DOM-free
 *  caller composes its layer through `createCanvas` + `style()` + this and
 *  never touches the element handle. */
export function mountCanvasToDocumentBody(c: CanvasEl): Dispose {
  document.body.appendChild(c.el);
  return () => c.el.remove();
}

/** Decode an image SOURCE URL (data:/blob:/http) to an `ImageBitmap` — the
 *  DOM-free replacement for the `new Image()` + onload dance a canvas driver
 *  runs to draw persisted bytes back onto a surface (#862 Decision 7: Paint's
 *  file load + its collab baseline-stroke replay are the first consumers;
 *  Burst's PNG export is the planned second). Decodes through a real `Image`
 *  element — identical load semantics to the code it replaces — then hands
 *  back the webworker-lib `ImageBitmap`, which `drawImage` accepts on an
 *  `OffscreenCanvasRenderingContext2D`. Rejects when the source fails to
 *  load/decode. */
export function decodeImage(src: string): Promise<ImageBitmap> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => createImageBitmap(img).then(resolve, reject);
    img.onerror = () => reject(new Error("decodeImage: image failed to load"));
    img.src = src;
  });
}
