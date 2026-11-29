// Browser-free image helpers for the renderer parity harness: crop a window
// out of a whole-desktop capture, and compare two crops whose sizes may differ
// by a pixel or two (DOM frames are fractional; Skia's are exact).

import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

/** @typedef {{left: number, top: number, width: number, height: number}} Rect */

/** Device-pixel edges of a logical rect, rounded the same way for every
 * renderer so a window never gains or loses a column by driver. */
/** @param {Rect} rect
 * @param {number} scale
 * @param {{width:number,height:number}} bounds */
export function deviceRect(rect, scale, bounds) {
  const left = Math.max(0, Math.round(rect.left * scale));
  const top = Math.max(0, Math.round(rect.top * scale));
  const right = Math.min(bounds.width, Math.round((rect.left + rect.width) * scale));
  const bottom = Math.min(bounds.height, Math.round((rect.top + rect.height) * scale));
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/** @param {PNG} png
 * @param {Rect} rect */
export function cropPng(png, rect) {
  const out = new PNG({ width: rect.width, height: rect.height });
  PNG.bitblt(png, out, rect.left, rect.top, rect.width, rect.height, 0, 0);
  return out;
}

/** The image on a transparent canvas of at least `width`×`height`, top-left
 * anchored (windows are placed by their top-left corner). */
/** @param {PNG} png
 * @param {number} width
 * @param {number} height */
export function padTo(png, width, height) {
  if (png.width === width && png.height === height) return png;
  const out = new PNG({ width, height });
  out.data.fill(0);
  PNG.bitblt(png, out, 0, 0, png.width, png.height, 0, 0);
  return out;
}

/** Share of pixels that are (nearly) one colour: a blank or covered capture
 * reads 0% different on every renderer, so it is flagged, not trusted. */
/** @param {PNG} png */
export function dominantShare(png) {
  /** @type {Map<number, number>} */
  const counts = new Map();
  const step = Math.max(1, Math.floor((png.width * png.height) / 40000));
  let total = 0;
  for (let i = 0; i < png.width * png.height; i += step) {
    const o = i * 4;
    const key =
      ((png.data[o] >> 3) << 15) | ((png.data[o + 1] >> 3) << 10) | ((png.data[o + 2] >> 3) << 5);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    total++;
  }
  let max = 0;
  for (const count of counts.values()) max = Math.max(max, count);
  return total ? max / total : 1;
}

/**
 * Compare two crops. Sizes may differ: both are padded to the larger box, the
 * difference is reported as `dw`/`dh`, and the padding counts as changed
 * pixels (it is real: one renderer drew something the other did not).
 * `threshold` is pixelmatch's per-pixel colour tolerance; antialiased edges
 * are ignored so text-rasterization noise does not drown layout bugs.
 */
/** @param {PNG} a
 * @param {PNG} b */
export function compareImages(a, b, { threshold = 0.1 } = {}) {
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const pa = padTo(a, width, height);
  const pb = padTo(b, width, height);
  const diff = new PNG({ width, height });
  const diffPixels =
    width && height
      ? pixelmatch(pa.data, pb.data, diff.data, width, height, {
          threshold,
          includeAA: false,
          alpha: 0.25,
        })
      : 0;
  const area = width * height;
  return {
    width,
    height,
    dw: b.width - a.width,
    dh: b.height - a.height,
    diffPixels,
    percent: area ? (100 * diffPixels) / area : 0,
    diff,
  };
}

/** @param {Buffer} bytes */
export const readPng = (bytes) => PNG.sync.read(bytes);
/** @param {PNG} png */
export const writePng = (png) => PNG.sync.write(png);
