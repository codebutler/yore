import { expect, test } from "bun:test";
import {
  changedRegions,
  composeDifference,
  composeOnion,
  composeSwipe,
  imageModes,
  imagePixels,
  outlineRegion,
  pixelAt,
  sizeMismatch,
  type DiffImage,
} from "./image-diff-model.ts";

const image = (width: number, height: number, set: [number, number][] = []): DiffImage => {
  const rgba = new Uint8Array(width * height * 4);
  for (const [x, y] of set) rgba.set([255, 0, 0, 255], (y * width + x) * 4);
  return { width, height, rgba, png: new Uint8Array() };
};

/** An image of one colour. */
const solid = (width: number, height: number, rgba: [number, number, number, number]) => {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < out.length; i += 4) out.set(rgba, i);
  return { width, height, rgba: out, png: new Uint8Array() };
};

const at = (pixels: { width: number; data: Uint8ClampedArray }, x: number, y: number) => [
  ...pixels.data.subarray((y * pixels.width + x) * 4, (y * pixels.width + x) * 4 + 4),
];

test("changedRegions merges touching cells and orders them top-to-bottom", () => {
  const diff = image(64, 64, [
    [1, 1],
    [17, 2],
    [40, 50],
  ]);
  expect(changedRegions(diff, 16)).toEqual([
    { x: 0, y: 0, width: 32, height: 16 },
    { x: 32, y: 48, width: 16, height: 16 },
  ]);
  expect(changedRegions(image(8, 8), 16)).toEqual([]);
});

test("changedRegions clips a region to the image and orders a row left to right", () => {
  const diff = image(40, 20, [
    [39, 19],
    [2, 18],
  ]);
  expect(changedRegions(diff)).toEqual([
    { x: 0, y: 16, width: 16, height: 4 },
    { x: 32, y: 16, width: 8, height: 4 },
  ]);
});

test("pixelAt reads RGBA and refuses outside the image", () => {
  const img = image(4, 4, [[2, 3]]);
  expect(pixelAt(img, 2, 3)).toEqual([255, 0, 0, 255]);
  expect(pixelAt(img, 0, 0)).toEqual([0, 0, 0, 0]);
  expect(pixelAt(img, 4, 0)).toBeNull();
  expect(pixelAt(img, -1, 0)).toBeNull();
  expect(pixelAt(img, 1.5, 0)).toBeNull();
});

test("sizeMismatch names both sizes only when they differ", () => {
  const a = image(320, 320),
    b = image(320, 300);
  expect(sizeMismatch({ expected: a, actual: b, diff: null, differing: 0 })).toBe(
    "Expected 320×320, actual 320×300",
  );
  expect(sizeMismatch({ expected: a, actual: a, diff: a, differing: 0 })).toBeNull();
  expect(sizeMismatch({ expected: null, actual: a, diff: null, differing: 0 })).toBeNull();
});

test("imageModes offers every mode for a difference, side and zoom for a new snapshot", () => {
  const a = image(2, 2);
  expect(imageModes({ expected: a, actual: a, diff: a, differing: 1 })).toEqual([
    "side",
    "difference",
    "onion",
    "swipe",
    "zoom",
  ]);
  expect(imageModes({ expected: null, actual: a, diff: null, differing: 0 })).toEqual([
    "side",
    "zoom",
  ]);
  // No diff to show: only the pictures themselves.
  expect(imageModes({ expected: a, actual: a, diff: null, differing: 0 })).toEqual([
    "side",
    "zoom",
  ]);
  // Sizes differ: nothing lines up to blend, so only the pictures themselves.
  expect(imageModes({ expected: a, actual: image(3, 2), diff: null, differing: 0 })).toEqual([
    "side",
    "zoom",
  ]);
});

test("composeDifference fades the expected picture and tints the changed pixels", () => {
  const expected = solid(2, 1, [10, 20, 30, 255]);
  const diff = image(2, 1, [[1, 0]]);
  const out = composeDifference(expected, diff, [0, 100, 200]);
  expect(out.width).toBe(2);
  expect(at(out, 0, 0)).toEqual([10, 20, 30, 89]);
  expect(at(out, 1, 0)).toEqual([0, 100, 200, 255]);
  // The inputs are left alone.
  expect([...expected.rgba.subarray(0, 4)]).toEqual([10, 20, 30, 255]);
});

test("composeOnion blends the actual picture over the expected one", () => {
  const expected = solid(1, 1, [0, 0, 0, 255]);
  const actual = solid(1, 1, [200, 100, 50, 255]);
  expect(at(composeOnion(expected, actual, 0.5), 0, 0)).toEqual([100, 50, 25, 255]);
  expect(at(composeOnion(expected, actual, 0), 0, 0)).toEqual([0, 0, 0, 255]);
  expect(at(composeOnion(expected, actual, 1), 0, 0)).toEqual([200, 100, 50, 255]);
  // Over a transparent expected pixel the actual one shows at its share.
  const clear = solid(1, 1, [0, 0, 0, 0]);
  expect(at(composeOnion(clear, actual, 0.5), 0, 0)).toEqual([200, 100, 50, 128]);
});

test("composeSwipe shows the expected picture left of the divider, the actual right", () => {
  const expected = solid(4, 1, [1, 1, 1, 255]);
  const actual = solid(4, 1, [9, 9, 9, 255]);
  const line = [7, 7, 7] as const;
  const out = composeSwipe(expected, actual, 0.5, line);
  // The divider is the split column, the first of the actual picture.
  expect([0, 1, 2, 3].map((x) => at(out, x, 0)[0])).toEqual([1, 1, 7, 9]);
  expect(at(out, 2, 0)).toEqual([7, 7, 7, 255]);
  expect([0, 1, 2, 3].map((x) => at(composeSwipe(expected, actual, 0, line), x, 0)[0])).toEqual([
    7, 9, 9, 9,
  ]);
  // At the far right the divider stays inside the picture.
  expect([0, 1, 2, 3].map((x) => at(composeSwipe(expected, actual, 1, line), x, 0)[0])).toEqual([
    1, 1, 1, 7,
  ]);
});

test("outlineRegion draws a 1-pixel frame around the region on a copy", () => {
  const source = imagePixels(solid(5, 4, [0, 0, 0, 255]));
  const out = outlineRegion(source, { x: 1, y: 1, width: 3, height: 3 }, [5, 6, 7]);
  const red = (y: number) => [0, 1, 2, 3, 4].map((x) => at(out, x, y)[0]);
  expect(red(0)).toEqual([0, 0, 0, 0, 0]);
  expect(red(1)).toEqual([0, 5, 5, 5, 0]);
  expect(red(2)).toEqual([0, 5, 0, 5, 0]);
  expect(red(3)).toEqual([0, 5, 5, 5, 0]);
  expect(at(out, 1, 1)).toEqual([5, 6, 7, 255]);
  // The source is left alone; a region past the edge is clipped.
  expect(at(source, 1, 1)).toEqual([0, 0, 0, 255]);
  const clipped = outlineRegion(source, { x: 3, y: 2, width: 16, height: 16 }, [5, 6, 7]);
  expect(at(clipped, 4, 3)[0]).toBe(5);
  expect(at(clipped, 3, 2)[0]).toBe(5);
});
