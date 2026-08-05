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

import { registerWallpaper, type WallpaperGeom } from "../../lib/wallpaper-host.ts";
import type { CanvasSurface } from "../../../sdk/platform/canvas.ts";
import type { KeySample, PointerSample } from "../../../sdk/platform/dom.ts";
import { getObstacleRects as getDesktopObstacleRects } from "../../desktop-obstacles.ts";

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
  let unregister: (() => void) | null = null;
  let drag: {
    startX: number;
    startY: number;
    moved: boolean;
    startCx: number;
    startCy: number;
  } | null = null;

  let cols = 0,
    rows = 0;
  let iterBuf: Float32Array | null = null;
  let mask: Uint8Array | null = null;
  let cellAlpha: Float32Array | null = null;
  let imageData: ImageData | null = null;

  let cam = { ...OVERVIEW };
  let target = { ...OVERVIEW };

  function start() {
    if (active) return;
    active = true;
    cam = { ...OVERVIEW };
    target = { ...OVERVIEW };
    unregister = registerWallpaper("mandelbrot", {
      onDraw: draw,
      onKey: (sample: KeySample) => {
        if (sample.kind === "down") {
          if (sample.key === "Escape") {
            stop();
            return true;
          }
          if (sample.key === " ") {
            paused = !paused;
            return true;
          }
          if (sample.key === "r" || sample.key === "R") {
            target = { ...OVERVIEW };
            return true;
          }
        }
        return false;
      },
      onPointer: (sample: PointerSample) => {
        if (sample.kind === "down" && sample.button === 0) {
          if (isMaskedAt(sample.clientX, sample.clientY)) return;
          drag = {
            startX: sample.clientX,
            startY: sample.clientY,
            startCx: cam.cx,
            startCy: cam.cy,
            moved: false,
          };
        } else if (sample.kind === "move" && drag) {
          const dx = sample.clientX - drag.startX;
          const dy = sample.clientY - drag.startY;
          if (!drag.moved && Math.abs(dx) + Math.abs(dy) > DRAG_THRESHOLD_PX) {
            drag.moved = true;
          }
          if (!drag.moved) return;
          sample.consume();
          const aspect = rows / cols;
          const halfH = cam.halfW * aspect;
          const dcx = (-dx * (2 * cam.halfW)) / (cols * SIM_SCALE);
          const dcy = (-dy * (2 * halfH)) / (rows * SIM_SCALE);
          cam.cx = target.cx = drag.startCx + dcx;
          cam.cy = target.cy = drag.startCy + dcy;
        } else if (sample.kind === "up" && drag) {
          const wasClick = !drag.moved;
          drag = null;
          if (wasClick) {
            sample.consume();
            zoomAt(sample.clientX, sample.clientY, ZOOM_FACTOR);
          }
        } else if (sample.kind === "contextmenu") {
          if (isMaskedAt(sample.clientX, sample.clientY)) return;
          sample.consume();
          zoomAt(sample.clientX, sample.clientY, 1 / ZOOM_FACTOR);
        }
      },
    });
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    iterBuf = mask = cellAlpha = imageData = null;
    drag = null;
    paused = false;
  }

  function isActive() {
    return active;
  }

  function allocate(width: number, height: number) {
    cols = Math.max(2, Math.ceil(width / SIM_SCALE));
    rows = Math.max(2, Math.ceil(height / SIM_SCALE));
    imageData = new ImageData(cols, rows);
    const N = cols * rows;
    iterBuf = new Float32Array(N);
    mask = new Uint8Array(N);
    cellAlpha = new Float32Array(N);
  }

  function getSnappedObstacleRects() {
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
    const obs = getSnappedObstacleRects();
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

  function isMaskedAt(clientX: number, clientY: number): boolean {
    const sx = Math.floor(clientX / SIM_SCALE);
    const sy = Math.floor(clientY / SIM_SCALE);
    if (sx < 0 || sx >= cols || sy < 0 || sy >= rows) return true;
    return !!mask?.[sy * cols + sx];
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

  function draw(surface: CanvasSurface, geom: WallpaperGeom) {
    // Determine if dark mode by checking theme color luminance
    const themeColor = (geom.theme.fill || geom.theme.crosshair || [200, 200, 200]) as number[];
    const luminance =
      themeColor.length >= 3
        ? (0.299 * themeColor[0] + 0.587 * themeColor[1] + 0.114 * themeColor[2]) / 255
        : 0.5;
    const isDark = luminance < 0.5;

    const deepR = isDark ? 60 : 25;
    const deepG = isDark ? 100 : 50;
    const deepB = isDark ? 200 : 130;
    const lightR = isDark ? 200 : 150;
    const lightG = isDark ? 230 : 180;
    const lightB = isDark ? 255 : 230;

    // Allocate buffers on first draw or if size changed
    if (cols === 0 || imageData === null) {
      allocate(geom.W, geom.H);
    }

    // Mask updates always run so windows passing over the wallpaper still
    // fade in/out cleanly. Camera + field computation stop on pause.
    updateMask();
    if (!paused) {
      advanceCamera();
      computeField();
    }

    if (!imageData || !iterBuf || !mask || !cellAlpha) return;
    const data = imageData.data;
    const N: number = iterBuf.length;
    const maxIter = adaptiveMaxIter(cam.halfW);

    for (let i = 0; i < N; i++) {
      const off = i * 4;
      const targetA = mask[i] ? 0 : 1;
      cellAlpha[i] += (targetA - cellAlpha[i]) * MASK_FADE_RATE;
      const vis = cellAlpha[i];
      if (vis < 0.01) {
        data[off + 3] = 0;
        continue;
      }

      const iter = iterBuf[i];
      let r, g, b, a;
      if (iter < 0) {
        r = deepR;
        g = deepG;
        b = deepB;
        a = ALPHA_CAP;
      } else {
        const t = Math.max(0, Math.min(1, 1 - iter / maxIter));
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

    const ctx = surface.ctx();
    ctx.putImageData(imageData, 0, 0);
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

  function zoomAt(clientX: number, clientY: number, factor: number) {
    const { cx, cy } = complexAtClient(clientX, clientY);
    const nextHalfW = Math.max(HALFW_MIN, Math.min(HALFW_MAX, cam.halfW * factor));
    target = { cx, cy, halfW: nextHalfW };
  }

  return { start, stop, isActive };
}
