// Pure pixel-art drawing primitives — Bresenham line, stroked rect /
// ellipse, flood fill, color-pick. Every function takes a 2D context
// (see `Pixel2D` below) and is stateless (no module-level state, no
// DOM lookups) so it's safe for concurrent paths (peer-replay in Paint,
// per-card paint in Slide, anything else that wants the pixelated
// Win95-Paint look — `fillRect` per step rather than the canvas line
// API so edges stay hard).
//
// Conventions:
//   - All coordinates are integer pixels.
//   - `size` is the brush thickness in pixels (>= 1).

import { Color } from "./color.ts";

/** The renderer-neutral drawing subset used by the pixel algorithms. */
export interface Pixel2D {
  fillStyle: unknown;
  fillRect(x: number, y: number, width: number, height: number): void;
  getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray };
  putImageData(imageData: { data: Uint8ClampedArray }, x: number, y: number): void;
  readonly width: number;
  readonly height: number;
}

// Bresenham-style stroke from (x0,y0) to (x1,y1). Stamps a filled
// `size × size` square at each integer step.
export function stampLine(
  ctx: Pixel2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
) {
  ctx.fillStyle = color;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  let x = x0,
    y = y0;
  const half = Math.floor(size / 2);
  for (;;) {
    ctx.fillRect(x - half, y - half, size, size);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
}

export function strokeRect(
  ctx: Pixel2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
) {
  stampLine(ctx, x0, y0, x1, y0, color, size);
  stampLine(ctx, x1, y0, x1, y1, color, size);
  stampLine(ctx, x1, y1, x0, y1, color, size);
  stampLine(ctx, x0, y1, x0, y0, color, size);
}

// Midpoint-style ellipse drawn by parametric sweep — same crisp-pixel
// feel as the line algorithm. Caller passes the bounding box corners.
export function strokeEllipse(
  ctx: Pixel2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const rx = Math.abs(x1 - x0) / 2;
  const ry = Math.abs(y1 - y0) / 2;
  if (rx < 0.5 || ry < 0.5) return;
  ctx.fillStyle = color;
  const half = Math.floor(size / 2);
  const stamp = (x: number, y: number) =>
    ctx.fillRect(Math.round(x) - half, Math.round(y) - half, size, size);
  const steps = Math.max(32, Math.ceil(Math.PI * (rx + ry)));
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    stamp(cx + Math.cos(t) * rx, cy + Math.sin(t) * ry);
  }
}

// 4-connected flood fill on `ctx`. Reads the whole ImageData once, scans
// the matching region with a span-based iterative stack, writes back.
export function floodFill(ctx: Pixel2D, x: number, y: number, targetHex: string) {
  const W = ctx.width;
  const H = ctx.height;
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const img = ctx.getImageData(0, 0, W, H);
  const data = img.data;
  const at = (px: number, py: number) => (py * W + px) * 4;

  const sIdx = at(x, y);
  const seed = [data[sIdx], data[sIdx + 1], data[sIdx + 2], data[sIdx + 3]];
  const tgt = hexToRGBA(targetHex);
  if (seed[0] === tgt[0] && seed[1] === tgt[1] && seed[2] === tgt[2] && seed[3] === tgt[3]) return;

  const matches = (i: number) =>
    data[i] === seed[0] &&
    data[i + 1] === seed[1] &&
    data[i + 2] === seed[2] &&
    data[i + 3] === seed[3];

  const stack = [x, y];
  while (stack.length) {
    const py = stack.pop()!;
    const px = stack.pop()!;
    let lx = px;
    while (lx >= 0 && matches(at(lx, py))) lx--;
    lx++;
    let spanAbove = false,
      spanBelow = false;
    let rx = lx;
    while (rx < W && matches(at(rx, py))) {
      const i = at(rx, py);
      data[i] = tgt[0];
      data[i + 1] = tgt[1];
      data[i + 2] = tgt[2];
      data[i + 3] = tgt[3];
      if (py > 0) {
        const m = matches(at(rx, py - 1));
        if (!spanAbove && m) {
          stack.push(rx, py - 1);
          spanAbove = true;
        } else if (spanAbove && !m) spanAbove = false;
      }
      if (py < H - 1) {
        const m = matches(at(rx, py + 1));
        if (!spanBelow && m) {
          stack.push(rx, py + 1);
          spanBelow = true;
        } else if (spanBelow && !m) spanBelow = false;
      }
      rx++;
    }
  }
  ctx.putImageData(img, 0, 0);
}

export function hexToRGBA(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

export function pickColorAt(ctx: Pixel2D, x: number, y: number) {
  const d = ctx.getImageData(x, y, 1, 1).data;
  return "#" + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** 4×4 Bayer ordered-dither matrix (thresholds 0..15). In a halftone of
 *  density d, the pixel at (x, y) takes the ink when BAYER4[y % 4][x % 4] / 16 < d. */
export const BAYER4: readonly (readonly number[])[] = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** Whether the pixel at x, y takes the ink in a halftone of `density` (0 to 1). */
export function halftoneInk(x: number, y: number, density: number): boolean {
  return BAYER4[y & 3]![x & 3]! / 16 < Math.max(0, Math.min(1, density));
}

/** A fixed-colour rectangle for `rasterizeRects`. */
export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color: Color;
}

/** `color`'s bytes, as painted (its own hex, never a theme token — the
 *  caller picked a fixed colour, so there's nothing to resolve). */
export function colorBytes(color: Color): readonly [number, number, number, number] {
  const [r, g, b] = hexToRGBA(color.light || "#000000");
  return [r, g, b, Math.round(255 * color.opacity)];
}

/** Rasterizes fixed-colour rectangles into an RGBA buffer, `width` × `height`
 *  — for a widget whose whole picture is flat-colour blocks (an LCD's
 *  pixel grid, a sprite blit, a bar chart) and so can be shown with
 *  `blitCanvasPixels` instead of a drawing thread. Later rectangles paint
 *  over earlier ones ("source over", in the straight alpha `blitCanvasPixels`
 *  takes); nowhere a rectangle covers stays fully transparent. A pixel a
 *  rectangle's fractional edge covers only partly is painted at that
 *  fraction of its opacity, as a 2D canvas antialiases `fillRect`, so a
 *  rectangle on whole pixels comes out exactly and a 1-pixel line centred
 *  on a pixel boundary (`y: n - 0.5, height: 1`) is two half-strength rows. */
export function rasterizeRects(
  width: number,
  height: number,
  rects: readonly PixelRect[],
): { width: number; height: number; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const rect of rects) {
    const [r, g, b, a] = colorBytes(rect.color);
    if (a <= 0 || rect.width <= 0 || rect.height <= 0) continue;
    const left = rect.x;
    const top = rect.y;
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    const x0 = Math.max(0, Math.floor(left));
    const y0 = Math.max(0, Math.floor(top));
    const x1 = Math.min(width, Math.ceil(right));
    const y1 = Math.min(height, Math.ceil(bottom));
    for (let y = y0; y < y1; y++) {
      const cy = Math.min(bottom, y + 1) - Math.max(top, y);
      for (let x = x0; x < x1; x++) {
        const cx = Math.min(right, x + 1) - Math.max(left, x);
        const sa = (a / 255) * cx * cy;
        if (sa <= 0) continue;
        const i = (y * width + x) * 4;
        if (sa >= 1) {
          data[i] = r;
          data[i + 1] = g;
          data[i + 2] = b;
          data[i + 3] = 255;
          continue;
        }
        const da = data[i + 3]! / 255;
        const oa = sa + da * (1 - sa);
        const keep = (da * (1 - sa)) / oa;
        const add = sa / oa;
        data[i] = data[i]! * keep + r * add;
        data[i + 1] = data[i + 1]! * keep + g * add;
        data[i + 2] = data[i + 2]! * keep + b * add;
        data[i + 3] = oa * 255;
      }
    }
  }
  return { width, height, data };
}
