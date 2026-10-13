// Pure operations on copy-owned straight RGBA pixels.
import { Color } from "./color.ts";

export interface PixelBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** The square footprint of a single pencil/brush stamp. */
export function stampBounds(x: number, y: number, size: number) {
  const extent = Math.max(1, size);
  const half = Math.floor(extent / 2);
  return { x: x - half, y: y - half, width: extent, height: extent };
}

/** A stamp's square: where a pixel-art stroke lays `size`×`size` of ink. */
export interface PixelStamp {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The stamps of a hard-edged line from (x0, y0) to (x1, y1): one
 *  `size`×`size` square at each Bresenham step, so edges stay crisp at any
 *  angle (the Win95-Paint look Slide's paint tools draw). */
export function lineStamps(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  size: number,
): PixelStamp[] {
  const stamps: PixelStamp[] = [];
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let error = dx - dy;
  let x = x0;
  let y = y0;
  for (;;) {
    stamps.push(stampBounds(x, y, size));
    if (x === x1 && y === y1) break;
    const twice = 2 * error;
    if (twice > -dy) {
      error -= dy;
      x += sx;
    }
    if (twice < dx) {
      error += dx;
      y += sy;
    }
  }
  return stamps;
}

/** The stamps of a rectangle's outline between two corners. */
export function rectStamps(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  size: number,
): PixelStamp[] {
  return [
    ...lineStamps(x0, y0, x1, y0, size),
    ...lineStamps(x1, y0, x1, y1, size),
    ...lineStamps(x1, y1, x0, y1, size),
    ...lineStamps(x0, y1, x0, y0, size),
  ];
}

/** The stamps of an ellipse's outline inside the box between two corners,
 *  swept parametrically (none when the box is thinner than a pixel). */
export function ellipseStamps(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  size: number,
): PixelStamp[] {
  const centerX = (x0 + x1) / 2;
  const centerY = (y0 + y1) / 2;
  const radiusX = Math.abs(x1 - x0) / 2;
  const radiusY = Math.abs(y1 - y0) / 2;
  if (radiusX < 0.5 || radiusY < 0.5) return [];
  const stamps: PixelStamp[] = [];
  const steps = Math.max(32, Math.ceil(Math.PI * (radiusX + radiusY)));
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    stamps.push(
      stampBounds(
        Math.round(centerX + Math.cos(angle) * radiusX),
        Math.round(centerY + Math.sin(angle) * radiusY),
        size,
      ),
    );
  }
  return stamps;
}

// 4-connected flood fill mutates the copy-owned PixelBuffer in place with a
// span-based iterative stack. Returns whether pixels changed; the caller owns
// any renderer writeback.
export function floodFill(pixels: PixelBuffer, x: number, y: number, targetHex: string) {
  const W = pixels.width;
  const H = pixels.height;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= W || y >= H)
    return false;
  const data = pixels.data;
  const at = (px: number, py: number) => (py * W + px) * 4;

  const sIdx = at(x, y);
  const seed = [data[sIdx], data[sIdx + 1], data[sIdx + 2], data[sIdx + 3]];
  const tgt = hexToRGBA(targetHex);
  if (seed[0] === tgt[0] && seed[1] === tgt[1] && seed[2] === tgt[2] && seed[3] === tgt[3])
    return false;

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
  return true;
}

export function hexToRGBA(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

export function pickColorAt(pixels: PixelBuffer, x: number, y: number): string {
  const offset = (y * pixels.width + x) * 4;
  return (
    "#" +
    Array.from(pixels.data.subarray(offset, offset + 3))
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
  );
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
