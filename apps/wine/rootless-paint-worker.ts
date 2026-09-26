// rootless-paint-worker.ts — off-main-thread painter for BoxedWine rootless
// windows (#859). Each guest HWND's canvas is transferControlToOffscreen'd
// here; we own the ImageData, BGRA→RGBA conversion, and putImageData.
//
// The main thread must never touch guest pixels: under software GL a
// main-thread putImageData monopolized the GPU process for ~29s while a
// renderer sync IPC blocked the desktop (A/B: skipBlitUpload 29s → 0.6s).
// Moving the upload here keeps the desktop responsive regardless of GPU cost.
//
// Protocol (postMessage from rootless-paint.ts):
//   adopt / flush / resize / drop / dispose / setSkipUpload
// Reply:
//   { type: "painted", hwnd }   pixels were uploaded to a canvas adopted with
//   `displayPaced` — the surface commit a compositing renderer needs. Posted
//   AFTER putImageData, never when the flush is merely queued: committing at
//   post time would have the host resample a frame that is not drawn yet.

import { blitBgraToRgba } from "./yorewm-blit.ts";

interface PaintView {
  hwnd: number;
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
  image: ImageData;
  lastW: number;
  lastH: number;
  dirty: { x0: number; y0: number; x1: number; y1: number } | null;
  blitScheduled: boolean;
  /** Report uploads back (see "painted" above). */
  displayPaced: boolean;
}

type InMsg =
  | {
      type: "adopt";
      hwnd: number;
      canvas: OffscreenCanvas;
      w: number;
      h: number;
      displayPaced?: boolean;
    }
  | {
      type: "flush";
      hwnd: number;
      x: number;
      y: number;
      w: number;
      h: number;
      pitch: number;
      pixels: ArrayBuffer;
    }
  | { type: "resize"; hwnd: number; w: number; h: number }
  | { type: "drop"; hwnd: number }
  | { type: "dispose" }
  | { type: "setSkipUpload"; enabled: boolean };

const views = new Map<number, PaintView>();
let skipUpload = false;

// tsc types `self` as Window in this unit — narrow to the worker surface we use.
const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<InMsg>) => void) | null;
  postMessage(message: { type: "painted"; hwnd: number }): void;
};

function committed(view: PaintView): void {
  if (view.displayPaced) scope.postMessage({ type: "painted", hwnd: view.hwnd });
}

function seedImage(w: number, h: number): ImageData {
  // Construct — never getImageData. Same #859 mechanism-1 rule as the old
  // main-thread bindCanvas path: readback is a GPU sync on first paint.
  const image = new ImageData(w, h);
  image.data.fill(255);
  return image;
}

function ensureOpaque(ctx: OffscreenCanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
}

/** `uploadFollows`: a flush is about to draw into the new size. Committing
 *  the resized copy of the OLD pixels first would flash them on a growing
 *  window, so that commit is left to the flush's own upload. */
function resizeView(view: PaintView, w: number, h: number, uploadFollows = false): void {
  if (w <= 0 || h <= 0) return;
  if (view.lastW === w && view.lastH === h) return;
  const old = view.image;
  const oldW = view.lastW;
  const oldH = view.lastH;
  view.lastW = w;
  view.lastH = h;
  // OffscreenCanvas attrs are writable here (main must NOT touch the
  // transferred HTMLCanvasElement width/height — that throws).
  view.canvas.width = w;
  view.canvas.height = h;
  const ctx = view.canvas.getContext("2d", { alpha: false });
  if (!ctx) return;
  view.ctx = ctx;
  ensureOpaque(ctx, w, h);
  const next = seedImage(w, h);
  if (old && oldW > 0 && oldH > 0) {
    const copyW = Math.min(oldW, w);
    const copyH = Math.min(oldH, h);
    const src = old.data;
    const dst = next.data;
    for (let row = 0; row < copyH; row++) {
      const s = row * oldW * 4;
      const d = row * w * 4;
      dst.set(src.subarray(s, s + copyW * 4), d);
    }
  }
  view.image = next;
  if (skipUpload) return;
  ctx.putImageData(next, 0, 0);
  if (!uploadFollows) committed(view);
}

function scheduleUpload(view: PaintView): void {
  if (view.blitScheduled) return;
  view.blitScheduled = true;
  setTimeout(() => {
    view.blitScheduled = false;
    const r = view.dirty;
    view.dirty = null;
    if (!r || skipUpload) return;
    view.ctx.putImageData(view.image, 0, 0, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    committed(view);
  }, 16);
}

function onFlush(
  view: PaintView,
  x0: number,
  y0: number,
  w0: number,
  h0: number,
  pitch0: number,
  pixels: Uint8Array,
): void {
  let x = x0;
  let y = y0;
  let w = w0;
  let h = h0;
  let pitch = pitch0;
  if (w <= 0 || h <= 0) return;
  const needW = Math.max(view.lastW, x + w);
  const needH = Math.max(view.lastH, y + h);
  if (needW !== view.lastW || needH !== view.lastH) resizeView(view, needW, needH, true);

  x = Math.max(0, Math.min(x, view.lastW));
  y = Math.max(0, Math.min(y, view.lastH));
  w = Math.min(w, view.lastW - x);
  h = Math.min(h, view.lastH - y);
  if (w <= 0 || h <= 0) return;
  if (pitch < w * 4) pitch = w * 4;

  const tConv = performance.now();
  blitBgraToRgba(pixels, pitch, x, y, w, h, view.image.data, view.image.width);
  const tDone = performance.now();
  if (tDone - tConv > 250) {
    console.warn(
      `[bw-paint] SLOW blit conv=${Math.round(tDone - tConv)}ms ` +
        `${w}x${h}@${x},${y} img=${view.image.width}x${view.image.height}`,
    );
  }

  const d = view.dirty;
  if (d) {
    d.x0 = Math.min(d.x0, x);
    d.y0 = Math.min(d.y0, y);
    d.x1 = Math.max(d.x1, x + w);
    d.y1 = Math.max(d.y1, y + h);
  } else {
    view.dirty = { x0: x, y0: y, x1: x + w, y1: y + h };
  }
  scheduleUpload(view);
}

scope.onmessage = (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  switch (msg.type) {
    case "adopt": {
      const { hwnd, canvas, w, h } = msg;
      const width = w > 0 ? w : 1;
      const height = h > 0 ? h : 1;
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) {
        console.warn(`[bw-paint] adopt hwnd=${hwnd.toString(16)}: no 2d context`);
        return;
      }
      ensureOpaque(ctx, width, height);
      views.set(hwnd, {
        hwnd,
        displayPaced: msg.displayPaced === true,
        canvas,
        ctx,
        image: seedImage(width, height),
        lastW: width,
        lastH: height,
        dirty: null,
        blitScheduled: false,
      });
      break;
    }
    case "flush": {
      const view = views.get(msg.hwnd);
      if (!view) return;
      onFlush(view, msg.x, msg.y, msg.w, msg.h, msg.pitch, new Uint8Array(msg.pixels));
      break;
    }
    case "resize": {
      const view = views.get(msg.hwnd);
      if (!view) return;
      resizeView(view, msg.w, msg.h);
      break;
    }
    case "drop": {
      views.delete(msg.hwnd);
      break;
    }
    case "dispose": {
      views.clear();
      break;
    }
    case "setSkipUpload": {
      skipUpload = !!msg.enabled;
      break;
    }
  }
};
