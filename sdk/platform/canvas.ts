// sdk/platform/canvas.ts — the on-screen 2D-canvas primitive (#627 Phase 3).
//
// Shared value contracts and DOM-only image helpers for the GUI Canvas Widget.
// Driver code that owns a drawing surface needs the context and backing-store
// size without receiving the element itself.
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

import type { Rect } from "./dom.ts";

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

/** DOM-free drawing subset implemented by the GUI `Canvas` Widget. */
export interface CanvasSurface {
  ctx(): OffscreenCanvasRenderingContext2D;
  dpr(): number;
  setBacking(w: number, h: number): void;
  clientBox(): CanvasBox;
  clientRect(): Rect;
  fitBackingToClientBox(): CanvasBox;
}

/** Encode `data` as a `data:` URL via a detached scratch `<canvas>` — for
 *  building a CSS `cursor: url(...)` from a small in-memory bitmap (a
 *  worker-hosted engine's own cursor image — Executor's classic 16×16 Mac
 *  cursor block). `toDataURL` is `HTMLCanvasElement`-only (no OffscreenCanvas
 *  equivalent, and it must be synchronous here), so the scratch canvas stays
 *  native and is never attached to any host. */
export function dataUrlFromImageData(data: ImageData): string {
  const scratch = document.createElement("canvas");
  scratch.width = data.width;
  scratch.height = data.height;
  const ctx = scratch.getContext("2d");
  if (!ctx) return "";
  ctx.putImageData(data, 0, 0);
  return scratch.toDataURL();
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
