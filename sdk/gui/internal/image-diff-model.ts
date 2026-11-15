// image-diff-model.ts — the pure half of ImageDiffView: which review modes a
// pair of pictures offers, where they differ (merged regions to step
// through), the pixel under the pointer, and the composed pictures the
// Difference, Onion skin and Swipe modes show. Each composition is one RGBA
// buffer the widget writes straight to a canvas, so every mode draws the
// same way on every renderer. Headless: no widgets, no environment.

import type { CanvasPixels } from "../../platform/renderer/canvas-values-contract.ts";
import { changedRegions, type Region } from "../../platform/drawing/image-diff.ts";

export { changedRegions, type Region };

/** How the review shows the two pictures. */
export type ImageDiffMode = "side" | "difference" | "onion" | "swipe" | "zoom";

/** A picture to compare: its pixels (RGBA, 8 bits a channel, not
 *  premultiplied, row after row) and the same picture as PNG bytes. */
export interface DiffImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly png: Uint8Array;
}

/** What the review compares. */
export interface ImageDiffValue {
  /** The stored picture; null for a new snapshot (nothing stored yet). */
  readonly expected: DiffImage | null;
  /** The picture drawn now. */
  readonly actual: DiffImage;
  /** Non-transparent where the two differ; null when the sizes differ or
   *  there is nothing to compare. */
  readonly diff: DiffImage | null;
  /** How many pixels differ. */
  readonly differing: number;
  /** The changed areas, when the comparison found them already (a test's
   *  snapshot, compared in the raster worker); else worked out from `diff`. */
  readonly regions?: readonly Region[];
}

/** The zoom factors Zoom mode offers. */
export const ZOOM_STEPS: readonly number[] = [1, 2, 4, 8, 16];

/** How much of the expected picture shows under Difference's tint. */
export const DIFFERENCE_FADE = 0.35;

const ALL_MODES: readonly ImageDiffMode[] = ["side", "difference", "onion", "swipe", "zoom"];
const SINGLE_MODES: readonly ImageDiffMode[] = ["side", "zoom"];

function byteAt(bytes: Uint8Array | Uint8ClampedArray, index: number): number {
  const byte = bytes[index];
  if (byte === undefined) throw new RangeError(`Image byte ${String(index)} is outside the buffer`);
  return byte;
}

/** The modes a value offers: all five when the two pictures line up and
 *  there is a diff; Side by side and Zoom alone for a new snapshot or
 *  pictures of different sizes (nothing to blend or compare pixel for
 *  pixel). */
export function imageModes(value: ImageDiffValue): readonly ImageDiffMode[] {
  const { expected, actual, diff } = value;
  return expected && diff && expected.width === actual.width && expected.height === actual.height
    ? ALL_MODES
    : SINGLE_MODES;
}

/** [r, g, b, a] at (x, y), or null outside the image. */
export function pixelAt(
  image: DiffImage,
  x: number,
  y: number,
): readonly [number, number, number, number] | null {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null;
  const i = (y * image.width + x) * 4;
  const p = image.rgba;
  const red = p[i];
  const green = p[i + 1];
  const blue = p[i + 2];
  const alpha = p[i + 3];
  if (red === undefined || green === undefined || blue === undefined || alpha === undefined)
    return null;
  return [red, green, blue, alpha];
}

/** "Expected 320×320, actual 320×300" when the sizes differ, else null. */
export function sizeMismatch(value: ImageDiffValue): string | null {
  const { expected, actual } = value;
  if (!expected || (expected.width === actual.width && expected.height === actual.height))
    return null;
  return `Expected ${String(expected.width)}×${String(expected.height)}, actual ${String(actual.width)}×${String(actual.height)}`;
}

/** A picture's pixels as a canvas takes them (the same bytes, not a copy). */
export function imagePixels(image: DiffImage): CanvasPixels {
  const { rgba } = image;
  return {
    width: image.width,
    height: image.height,
    data: new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength),
  };
}

const blank = (image: DiffImage): CanvasPixels => ({
  width: image.width,
  height: image.height,
  data: new Uint8ClampedArray(image.width * image.height * 4),
});

/** Difference mode's picture: the expected picture at 35 % opacity, and
 *  every pixel the diff marks in `tint` (an RGB triple — the accent). */
export function composeDifference(
  expected: DiffImage,
  diff: DiffImage,
  tint: readonly [number, number, number],
): CanvasPixels {
  const out = blank(expected);
  const src = expected.rgba;
  const mark = diff.width === expected.width && diff.height === expected.height ? diff.rgba : null;
  for (let i = 0; i < out.data.length; i += 4) {
    if (mark && byteAt(mark, i + 3) !== 0) {
      out.data[i] = tint[0];
      out.data[i + 1] = tint[1];
      out.data[i + 2] = tint[2];
      out.data[i + 3] = 255;
    } else {
      out.data[i] = byteAt(src, i);
      out.data[i + 1] = byteAt(src, i + 1);
      out.data[i + 2] = byteAt(src, i + 2);
      out.data[i + 3] = Math.round(byteAt(src, i + 3) * DIFFERENCE_FADE);
    }
  }
  return out;
}

/** Onion skin's picture: the actual picture at `opacity` (0–1) over the
 *  expected one ("source-over", straight alpha). Same-sized pictures. */
export function composeOnion(
  expected: DiffImage,
  actual: DiffImage,
  opacity: number,
): CanvasPixels {
  const out = blank(expected);
  const a = Math.min(1, Math.max(0, opacity));
  const e = expected.rgba,
    s = actual.rgba;
  for (let i = 0; i < out.data.length; i += 4) {
    const sa = (byteAt(s, i + 3) / 255) * a;
    const da = byteAt(e, i + 3) / 255;
    const oa = sa + da * (1 - sa);
    for (let c = 0; c < 3; c++)
      out.data[i + c] =
        oa === 0 ? 0 : (byteAt(s, i + c) * sa + byteAt(e, i + c) * da * (1 - sa)) / oa;
    out.data[i + 3] = oa * 255;
  }
  return out;
}

/** Swipe's picture: the expected picture left of the divider at `position`
 *  (0–1 of the width), the actual one from it rightwards, and the divider —
 *  one column of `line` (an RGB triple) at the split, so the cut shows even
 *  where the pictures agree. Same-sized pictures. */
export function composeSwipe(
  expected: DiffImage,
  actual: DiffImage,
  position: number,
  line: readonly [number, number, number],
): CanvasPixels {
  const out = blank(expected);
  const split = Math.round(Math.min(1, Math.max(0, position)) * expected.width);
  const rowBytes = expected.width * 4;
  const column = Math.min(split, expected.width - 1);
  for (let y = 0; y < expected.height; y++) {
    const row = y * rowBytes;
    out.data.set(expected.rgba.subarray(row, row + split * 4), row);
    out.data.set(actual.rgba.subarray(row + split * 4, row + rowBytes), row + split * 4);
    out.data.set([line[0], line[1], line[2], 255], row + column * 4);
  }
  return out;
}

/** A copy of `pixels` with a 1-pixel `line` (an RGB triple) around
 *  `region` — the changed area Next / Previous Change selected. The region
 *  is clipped to the picture; one wholly outside leaves the copy as it was. */
export function outlineRegion(
  pixels: CanvasPixels,
  region: Region,
  line: readonly [number, number, number],
): CanvasPixels {
  const { width, height } = pixels;
  const out: CanvasPixels = { width, height, data: new Uint8ClampedArray(pixels.data) };
  const left = Math.max(0, region.x);
  const top = Math.max(0, region.y);
  const right = Math.min(width, region.x + region.width) - 1;
  const bottom = Math.min(height, region.y + region.height) - 1;
  if (left > right || top > bottom) return out;
  const put = (x: number, y: number) => {
    out.data.set([line[0], line[1], line[2], 255], (y * width + x) * 4);
  };
  for (let x = left; x <= right; x++) {
    put(x, top);
    put(x, bottom);
  }
  for (let y = top; y <= bottom; y++) {
    put(left, y);
    put(right, y);
  }
  return out;
}
