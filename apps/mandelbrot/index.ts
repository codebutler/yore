// Mandelbrot wallpaper. Click anywhere on the open desktop to zoom in
// on that complex coordinate; right-click to zoom back out. R resets to
// the overview, ESC quits. Iteration count drives a translucent
// watercolor render in the page accent color, with sinusoidal banding
// for that topographic-contour look. Cells under windows fade smoothly
// to transparent — the fractal "wades" around your windows rather than
// hard-clipping, and right-clicks landing on windows pass through to
// the window itself.
//
// The classic recursion: z₀ = 0; z_{n+1} = z_n² + c. The escape time
// (iterations until |z| > 2) is what we visualize. Smooth coloring
// (continuous escape time) softens the contour bands so they don't
// alias at the boundary.
//
// #627: DOM-free. Draws through the GUI Canvas Widget on the desktop layer
// (G5's mountDesktopLayer, kind "wallpaper": behind the windows, pointer
// events off), the one mount every desktop visual shares.
// Input rides on the host's mouse-compatible pointer action feed, preserving
// the classic capture-phase mouse gesture; the viewport reads go through platform's viewport()/onWindowResize
// seams. Dark-mode reads through sdk/gui/color-scheme's reactive capability
// instead of matchMedia.

import {
  getObstacleRects as getDesktopObstacleRects,
  mountDesktopLayer,
  type DesktopLayer,
} from "../../sdk/system/wallpaper.ts";
import { pushHandler, isTextInput } from "../../sdk/system/keyboard.ts";
import { onWindowResize } from "../../sdk/platform/display.ts";
import { viewport } from "../../sdk/platform/viewport.ts";
import type { Dispose } from "../../sdk/platform/lifecycle.ts";
import { Canvas } from "../../sdk/gui/toolkit.ts";
import { nextFrame } from "../../sdk/gui/environment.ts";
import type { CanvasPixels } from "../../sdk/platform/renderer/canvas-values-contract.ts";
import { prefersDark } from "../../sdk/gui/color-scheme.ts";
import { canvasBlitTarget, type CanvasBlitTarget } from "../../sdk/gui/canvas-surface.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";

const SIM_SCALE = 4; // px per sim cell; Mandelbrot is expensive, so 4 stays under ~80k cells
const ALPHA_CAP = 200; // a bit higher than Turing — Mandelbrot has large solid interior regions that need contrast to read
const MASK_FADE_RATE = 0.18; // per-frame lerp toward target alpha (1 open, 0 masked)

// Adaptive iteration count. Shallow zoom → fewer iterations (cheap, still
// looks fine). Deep zoom → more iterations (needed for detail near the
// boundary). Interpolation is on log-scale because halfW shrinks
// exponentially during a zoom.
const ITER_MIN = 90;
const ITER_MAX = 280;
const HALFW_SHALLOW = 1.5; // overview scale
const HALFW_DEEP = 0.0001; // deepest tour scale

// Overview anchor — what the wallpaper starts at and what R returns to.
const OVERVIEW = { cx: -0.5, cy: 0, halfW: 1.5 };

const APPROACH = 0.08; // exponential approach toward target each frame; higher = snappier zoom
const ZOOM_FACTOR = 0.25; // each click multiplies halfW by this (zoom in)
const HALFW_MIN = 1e-7; // floor before float precision artifacts overwhelm the fractal
const HALFW_MAX = 2.5;

const DRAG_THRESHOLD_PX = 4; // pointer movement below this counts as a click, above counts as a drag-pan

// Adaptive max-iteration: log-linear in halfW between two anchors. The
// fractal needs more iterations when zoomed in (orbits take longer to
// decide whether they're escaping), but shallow views look fine with
// fewer iterations and run much faster.
function adaptiveMaxIter(halfW: number) {
  const t =
    (Math.log(halfW) - Math.log(HALFW_SHALLOW)) / (Math.log(HALFW_DEEP) - Math.log(HALFW_SHALLOW));
  const c = Math.max(0, Math.min(1, t));
  return Math.floor(ITER_MIN + c * (ITER_MAX - ITER_MIN));
}

export function create() {
  let active = false;
  let paused = false;
  let canvas: Canvas | null = null;
  let blit: CanvasBlitTarget | null = null;
  let imageData: CanvasPixels | null = null;
  let cancelFrame: (() => void) | null = null;
  let layer: DesktopLayer | null = null;
  let unregisterKey: Dispose | null = null;
  let unregisterPointer: Dispose | null = null;
  let unregisterResize: Dispose | null = null;
  let drag: {
    startX: number;
    startY: number;
    moved: boolean;
    startCx: number;
    startCy: number;
  } | null = null; // { startX, startY, startCx, startCy, moved } while a left-button drag is in progress

  let cols = 0,
    rows = 0;
  let iterBuf: Float32Array | null = null; // Float32Array; smooth iteration count per cell (-1 if in set)
  let mask: Uint8Array | null = null; // Uint8Array; 1 = under window
  let cellAlpha: Float32Array | null = null; // Float32Array; per-cell visibility 0..1, lerps toward !mask

  let cam = { ...OVERVIEW };
  let target = { ...OVERVIEW };

  function start() {
    if (active) return;
    active = true;
    buildCanvas();
    allocate();
    cam = { ...OVERVIEW };
    target = { ...OVERVIEW };
    attach();
    cancelFrame = nextFrame(activeCanvas(), loop);
  }

  function activeCanvas(): Canvas {
    if (!canvas) throw new Error("Mandelbrot canvas is not mounted");
    return canvas;
  }

  function stop() {
    if (!active) return;
    active = false;
    if (cancelFrame) {
      cancelFrame();
      cancelFrame = null;
    }
    detach();
    // Disposes the canvas with the layer.
    layer?.dispose();
    layer = null;
    canvas = null;
    blit = null;
    iterBuf = mask = cellAlpha = imageData = null;
  }

  function isActive() {
    return active;
  }

  function buildCanvas() {
    canvas = new Canvas().widthSizing("fill").heightSizing("fill").willChange("transform");
    // Behind the windows, pointer events off: input rides host pointer
    // actions (attach()), so clicks on windows still reach them.
    layer = mountDesktopLayer(canvas, { kind: "wallpaper" });
    // will-change: transform promotes the canvas to its own GPU layer.
    // Without it, the sim-resolution canvas (much smaller than its CSS
    // box) sometimes failed to composite at all on this page — pixels
    // were in the backing store but never blitted to the screen. The
    // hint is essentially free here since we repaint every frame anyway.
  }

  function allocate() {
    if (!canvas) return;
    // The VIEWPORT's size, not the canvas element's client box — an
    // element's clientWidth excludes a scrollbar, window.innerWidth
    // doesn't, and the sim grid has always been sized off the latter.
    const box = viewport();
    cols = Math.max(2, Math.ceil(box.width / SIM_SCALE));
    rows = Math.max(2, Math.ceil(box.height / SIM_SCALE));
    canvas.backing(cols, rows);
    blit = canvasBlitTarget(canvas);
    imageData = { width: cols, height: rows, data: new Uint8ClampedArray(cols * rows * 4) };
    const N = cols * rows;
    iterBuf = new Float32Array(N);
    mask = new Uint8Array(N);
    cellAlpha = new Float32Array(N);
  }

  function getObstacleRects() {
    // Snap each desktop rect to the sim's coarse cell grid so the mask
    // edges align with cell boundaries.
    return getDesktopObstacleRects().map((r) => ({
      left: Math.floor(r.left / SIM_SCALE),
      top: Math.floor(r.top / SIM_SCALE),
      right: Math.ceil(r.right / SIM_SCALE),
      bottom: Math.ceil(r.bottom / SIM_SCALE),
    }));
  }

  function updateMask() {
    if (!mask) return;
    mask.fill(0);
    const obs = getObstacleRects();
    for (const o of obs) {
      const x0 = Math.max(0, o.left);
      const x1 = Math.min(cols, o.right);
      const y0 = Math.max(0, o.top);
      const y1 = Math.min(rows, o.bottom);
      for (let y = y0; y < y1; y++) {
        const row = y * cols;
        for (let x = x0; x < x1; x++) mask[row + x] = 1;
      }
    }
  }

  // One Mandelbrot iteration per sim cell. Stores the (smooth) escape
  // count into iterBuf, or -1 if the cell is in the set.
  function computeField() {
    if (!iterBuf || !mask) return;
    const { cx: centerX, cy: centerY, halfW } = cam;
    const aspect = rows / cols;
    const halfH = halfW * aspect;
    const left = centerX - halfW;
    const top = centerY - halfH;
    const stepX = (2 * halfW) / cols;
    const stepY = (2 * halfH) / rows;
    const maxIter = adaptiveMaxIter(halfW);
    // Local refs avoid property lookups in the hot loop.
    const _iterBuf = iterBuf,
      _mask = mask;
    const LN2 = Math.LN2;

    for (let py = 0; py < rows; py++) {
      const cy = top + py * stepY;
      const rowOff = py * cols;
      for (let px = 0; px < cols; px++) {
        const i = rowOff + px;
        if (_mask[i]) {
          // Don't bother computing for masked cells — alpha fades to 0
          // there anyway. Big perf win when several windows are open.
          _iterBuf[i] = -1;
          continue;
        }
        const cx_ = left + px * stepX;
        let zx = 0,
          zy = 0;
        let zx2 = 0,
          zy2 = 0;
        let n = 0;
        while (n < maxIter && zx2 + zy2 < 4) {
          zy = 2 * zx * zy + cy;
          zx = zx2 - zy2 + cx_;
          zx2 = zx * zx;
          zy2 = zy * zy;
          n++;
        }
        if (n >= maxIter) {
          _iterBuf[i] = -1;
        } else {
          // Smooth (continuous) escape count: removes the banding step at
          // each integer boundary. Standard formula:
          //   n + 1 − log₂(log |z|)
          const logZ = Math.log(zx2 + zy2) * 0.5;
          const smooth = n + 1 - Math.log(logZ) / LN2;
          _iterBuf[i] = smooth;
        }
      }
    }
  }

  function render() {
    if (!blit || !imageData || !iterBuf || !mask || !cellAlpha) return;
    const isDark = prefersDark(environmentOf(activeCanvas()));
    // Two color stops: deep accent for cells near the boundary (high iter
    // count), light accent for cells that escape fast. Light-mode "deep"
    // is intentionally very dark so the set itself reads as a solid stain
    // against the pale page background.
    const deepR = isDark ? 60 : 25;
    const deepG = isDark ? 100 : 50;
    const deepB = isDark ? 200 : 130;
    const lightR = isDark ? 200 : 150;
    const lightG = isDark ? 230 : 180;
    const lightB = isDark ? 255 : 230;
    const data = imageData.data;
    const valueAt = (values: ArrayLike<number>, index: number, label: string): number => {
      const value = values[index];
      if (value === undefined)
        throw new RangeError(`${label} index ${String(index)} is out of range`);
      return value;
    };
    const N: number = iterBuf.length;
    const maxIter = adaptiveMaxIter(cam.halfW);

    for (let i = 0; i < N; i++) {
      const off = i * 4;
      // Lerp visibility alpha toward target (1 open, 0 masked).
      const targetA = valueAt(mask, i, "Mandelbrot visibility mask") ? 0 : 1;
      const previousAlpha = valueAt(cellAlpha, i, "Mandelbrot cell alpha");
      cellAlpha[i] = previousAlpha + (targetA - previousAlpha) * MASK_FADE_RATE;
      const vis = valueAt(cellAlpha, i, "Mandelbrot cell alpha");
      if (vis < 0.01) {
        data[off + 3] = 0;
        continue;
      }

      const iter = valueAt(iterBuf, i, "Mandelbrot iteration buffer");
      let r, g, b, a;
      if (iter < 0) {
        // In the set: deepest accent, solid stain at the cap.
        r = deepR;
        g = deepG;
        b = deepB;
        a = ALPHA_CAP;
      } else {
        // Outside the set: color lerps from deep (near boundary, high iter)
        // toward light (far from set, low iter). Alpha is also higher near
        // the boundary so the densest contour structure reads as a darker
        // stain; far-from-set wash stays present but lighter. Sinusoidal
        // modulation gives the topographic-ring banding.
        const t = Math.max(0, Math.min(1, 1 - iter / maxIter)); // 0 near boundary → 1 far
        r = deepR + (lightR - deepR) * t;
        g = deepG + (lightG - deepG) * t;
        b = deepB + (lightB - deepB) * t;
        const band = 0.85 + 0.15 * Math.sin(iter * 0.6);
        a = ALPHA_CAP * (0.55 + 0.45 * (1 - t)) * band;
      }
      a *= vis;
      if (a > ALPHA_CAP) a = ALPHA_CAP;
      else if (a < 0) a = 0;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = a;
    }
    blit.blitPixels(imageData, 0, 0);
  }

  function advanceCamera() {
    // Exponential approach: each frame we close some fraction of the
    // remaining distance to the target. Center coords lerp linearly,
    // halfW lerps on log-scale (multiplicative) so the perceived zoom
    // speed feels uniform regardless of depth.
    cam.cx += (target.cx - cam.cx) * APPROACH;
    cam.cy += (target.cy - cam.cy) * APPROACH;
    cam.halfW *= Math.pow(target.halfW / cam.halfW, APPROACH);
  }

  // Convert a viewport pixel to its complex coordinate under the CURRENT
  // camera. Used by the click handlers — the user is pointing at what
  // they see, not at where the camera is heading.
  function complexAtClient(clientX: number, clientY: number) {
    const aspect = rows / cols;
    const halfH = cam.halfW * aspect;
    const sx = clientX / SIM_SCALE;
    const sy = clientY / SIM_SCALE;
    const cx = cam.cx - cam.halfW + (sx / cols) * 2 * cam.halfW;
    const cy = cam.cy - halfH + (sy / rows) * 2 * halfH;
    return { cx, cy };
  }

  // True if the (sim-grid) cell under the given viewport coords is a
  // wall — i.e. a window/dock/h1 occludes it. Used to decide whether a
  // click should grab the event or pass through to the underlying UI.
  function isMaskedAtClient(clientX: number, clientY: number) {
    const sx = Math.floor(clientX / SIM_SCALE);
    const sy = Math.floor(clientY / SIM_SCALE);
    if (sx < 0 || sx >= cols || sy < 0 || sy >= rows) return true;
    return !!mask?.[sy * cols + sx];
  }

  function zoomAt(clientX: number, clientY: number, factor: number) {
    const { cx, cy } = complexAtClient(clientX, clientY);
    const nextHalfW = Math.max(HALFW_MIN, Math.min(HALFW_MAX, cam.halfW * factor));
    target = { cx, cy, halfW: nextHalfW };
  }

  function loop() {
    if (!active) return;
    // Mask updates always run so windows passing over the wallpaper still
    // fade in/out cleanly. Camera + field computation stop on pause —
    // render keeps painting the frozen field.
    updateMask();
    if (!paused) {
      advanceCamera();
      computeField();
    }
    render();
    cancelFrame = nextFrame(activeCanvas(), loop);
  }

  function attach() {
    unregisterKey = pushHandler("mandelbrot", (e) => {
      if (e.key === "Escape") {
        stop();
        return true;
      }
      if (isTextInput(e)) return false;
      if (e.key === " ") {
        paused = !paused;
        return true;
      }
      if (e.key === "r" || e.key === "R") {
        target = { ...OVERVIEW };
        return true;
      }
      return false;
    });
    // Mouse-event-based drag-vs-click discrimination: a release after
    // movement > DRAG_THRESHOLD_PX is a pan; otherwise it's a zoom-in
    // click. Mouse events (rather than pointer events) avoid quirks
    // where preventDefault on pointerdown silently cancels the gesture
    // in some browsers, and are what makes preventDefault suppress
    // text-selection during a pan. All listeners are capture-phase so we
    // beat the desktop context-menu handler. Mousedowns landing on a
    // window pass through (we check the mask at start) so window dragging
    // still works.
    const pointerActions = environmentOf(activeCanvas()).services.pointerAction;
    if (!pointerActions) throw new Error("Desktop pointer actions are unavailable");
    const offPointer = pointerActions.subscribe((p) => {
      if (p.phase === "down") {
        if (p.button !== 0 || isMaskedAtClient(p.x, p.y)) return;
        // Keep clicks uncancelled until movement proves this is a pan.
        drag = { startX: p.x, startY: p.y, startCx: cam.cx, startCy: cam.cy, moved: false };
      } else if (p.phase === "move") {
        if (!drag) return;
        const dx = p.x - drag.startX;
        const dy = p.y - drag.startY;
        if (!drag.moved && Math.abs(dx) + Math.abs(dy) > DRAG_THRESHOLD_PX) drag.moved = true;
        if (!drag.moved) return;
        // Pixel-to-complex conversion: dragging right pulls the world right,
        // so the camera moves left. Snap both positions for a direct pan.
        const aspect = rows / cols;
        const halfH = cam.halfW * aspect;
        const dcx = (-dx * (2 * cam.halfW)) / (cols * SIM_SCALE);
        const dcy = (-dy * (2 * halfH)) / (rows * SIM_SCALE);
        cam.cx = target.cx = drag.startCx + dcx;
        cam.cy = target.cy = drag.startCy + dcy;
        return "prevent-default";
      } else if (p.phase === "up" || p.phase === "cancel") {
        if (!drag) return;
        const wasClick = !drag.moved;
        drag = null;
        if (p.phase === "up" && wasClick) {
          zoomAt(p.x, p.y, ZOOM_FACTOR);
          return "consume";
        }
      }
      return undefined;
    }, "mouse");
    const offContextMenu = pointerActions.contextMenu((p) => {
      if (isMaskedAtClient(p.x, p.y)) return;
      // Zoom out around the cursor, the inverse of a left click.
      zoomAt(p.x, p.y, 1 / ZOOM_FACTOR);
      return "consume";
    });
    unregisterPointer = () => {
      offContextMenu();
      offPointer();
    };
    unregisterResize = onWindowResize(() => {
      allocate();
    });
  }

  function detach() {
    if (unregisterKey) {
      unregisterKey();
      unregisterKey = null;
    }
    if (unregisterPointer) {
      unregisterPointer();
      unregisterPointer = null;
    }
    if (unregisterResize) {
      unregisterResize();
      unregisterResize = null;
    }
    drag = null;
    paused = false;
  }

  return { start, stop, isActive };
}
