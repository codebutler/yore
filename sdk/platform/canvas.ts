// sdk/platform/canvas.ts — the on-screen 2D-canvas primitive (#627 Phase 3).
//
// #627's architecture: `sdk/platform/` is the ONLY layer that names lib-dom
// types; everything above it (sdk/gui, apps, and the app-tree DOM DRIVERS being
// unwound from `tsconfig.drivers.json` into the DOM-free tree) reaches the DOM
// only through these handles. Driver code that owns a `<canvas>` — a game
// playfield, a MIDI piano-roll, a waveform, a guest VM screen — is blocked on
// exactly one thing the `El` node handle can't give it: the drawing context and
// the backing-store size. This module is that seam.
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

import { El, createEl, type Rect } from "./dom.ts";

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

/** A handle over a single on-screen `<canvas>`: its `El` (for append/style/class,
 *  driven through the node handle like any other element) plus the 2D context and
 *  the backing-store/size reads that `El` deliberately doesn't carry. Construct
 *  via `createCanvas()` (fresh) or `asCanvas(el)` (adopt a host `El`); both take
 *  the canvas's control offscreen exactly once, so a given element becomes a
 *  `CanvasEl` at most once. */
export class CanvasEl {
  /** The canvas node handle — append it, style it, add classes through this,
   *  the same as any `El`. Its backing store is owned by the methods below, not
   *  by `el`'s attributes (control is transferred offscreen). */
  readonly el: El;
  #ctx: OffscreenCanvasRenderingContext2D;

  constructor(el: El) {
    const node = el.raw;
    if (!(node instanceof HTMLCanvasElement)) {
      throw new Error("CanvasEl: element is not a <canvas>");
    }
    this.el = el;
    const off = node.transferControlToOffscreen();
    const ctx = off.getContext("2d");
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
    return { width: this.el.clientWidth(), height: this.el.clientHeight(), dpr: this.dpr() };
  }

  /** The canvas's viewport-relative layout rectangle (`getBoundingClientRect`)
   *  — left/top/right/bottom plus width/height, all CSS px. A game converting a
   *  pointer's client coords to canvas-local pixels (`clientX - clientRect().left`)
   *  reads this; `clientBox()` alone can't, since it carries no origin. */
  clientRect(): Rect {
    return this.el.measure();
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
 *  should live and drive its context/sizing through the handle. */
export function createCanvas(): CanvasEl {
  return new CanvasEl(createEl("canvas"));
}

/** Adopt an existing `<canvas>` `El` (a `.hostEl()` handout, say) as a `CanvasEl`.
 *  Throws if the element isn't a canvas or its control was already transferred —
 *  a canvas becomes a `CanvasEl` at most once. */
export function asCanvas(el: El): CanvasEl {
  return new CanvasEl(el);
}
