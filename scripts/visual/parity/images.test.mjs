import { expect, test } from "bun:test";
import { PNG } from "pngjs";
import { compareImages, cropPng, deviceRect, dominantShare, padTo } from "./images.mjs";

/** @param {number} width
 * @param {number} height
 * @param {[number,number,number]} color */
function solid(width, height, [r, g, b]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    png.data[i * 4] = r;
    png.data[i * 4 + 1] = g;
    png.data[i * 4 + 2] = b;
    png.data[i * 4 + 3] = 255;
  }
  return png;
}

test("deviceRect rounds fractional frames and clamps to the capture", () => {
  // Calc's DOM height is fractional; both edges round, not the size.
  expect(
    deviceRect({ left: 10.4, top: 20, width: 100, height: 290.296875 }, 2, {
      width: 2560,
      height: 1600,
    }),
  ).toEqual({
    left: 21,
    top: 40,
    width: 200,
    height: 581,
  });
  expect(
    deviceRect({ left: 1200, top: 700, width: 200, height: 200 }, 2, { width: 2560, height: 1600 }),
  ).toEqual({
    left: 2400,
    top: 1400,
    width: 160,
    height: 200,
  });
});

test("cropPng copies the rect", () => {
  const png = solid(10, 10, [0, 0, 0]);
  png.data[(3 * 10 + 4) * 4] = 255;
  const crop = cropPng(png, { left: 4, top: 3, width: 2, height: 2 });
  expect(crop.width).toBe(2);
  expect(crop.data[0]).toBe(255);
  expect(crop.data[4]).toBe(0);
});

test("padTo anchors top-left on a transparent canvas", () => {
  const padded = padTo(solid(2, 2, [9, 9, 9]), 3, 4);
  expect([padded.width, padded.height]).toEqual([3, 4]);
  expect(padded.data[0]).toBe(9);
  expect(padded.data[(3 * 3 + 2) * 4 + 3]).toBe(0);
});

test("identical images compare clean", () => {
  const result = compareImages(solid(20, 10, [40, 80, 120]), solid(20, 10, [40, 80, 120]));
  expect(result.diffPixels).toBe(0);
  expect([result.dw, result.dh]).toEqual([0, 0]);
});

test("a size difference is reported and its strip counts as changed", () => {
  const result = compareImages(solid(20, 10, [40, 80, 120]), solid(21, 10, [40, 80, 120]));
  expect([result.width, result.dw, result.dh]).toEqual([21, 1, 0]);
  expect(result.diffPixels).toBe(10);
});

test("a colour change is counted", () => {
  const result = compareImages(solid(4, 4, [0, 0, 0]), solid(4, 4, [255, 255, 255]));
  expect(result.diffPixels).toBe(16);
  expect(result.percent).toBe(100);
});

test("dominantShare flags a blank capture", () => {
  expect(dominantShare(solid(50, 50, [1, 2, 3]))).toBe(1);
  const mixed = solid(10, 10, [0, 0, 0]);
  for (let i = 0; i < 50; i++) mixed.data[i * 4] = 255;
  expect(dominantShare(mixed)).toBeCloseTo(0.5, 1);
});
