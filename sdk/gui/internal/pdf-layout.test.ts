import { expect, test } from "bun:test";
import {
  clampScale,
  fitScale,
  layoutPages,
  pageAtCenter,
  pagesNear,
  scaledSize,
  stack,
} from "./pdf-layout.ts";

const letter = { width: 612, height: 792 };
const landscape = { width: 792, height: 612 };

test("pages stack below the padding with a gap between them, in whole pixels", () => {
  const layout = layoutPages([letter, landscape, letter], 0.5);
  expect(layout.heights).toEqual([396, 306, 396]);
  expect(layout.tops).toEqual([16, 16 + 396 + 14, 16 + 396 + 14 + 306 + 14]);
  expect(scaledSize(letter, 1.25)).toEqual({ width: 765, height: 990 });
  expect(stack([], 10, 12).tops).toEqual([]);
});

test("a fit leaves room across the view and clamps to the zoom range", () => {
  expect(fitScale("width", letter, 636, 400)).toBeCloseTo(1);
  // The whole page: the height wins in a short view.
  expect(fitScale("page", letter, 636, 420)).toBeCloseTo(396 / 792);
  expect(fitScale("width", letter, 10, 10)).toBe(0.1);
  expect(clampScale(Number.NaN)).toBe(1);
  expect(clampScale(50)).toBe(10);
});

test("the page at the middle of the view is the nearest by its middle", () => {
  const layout = stack([100, 100, 100, 100], 10, 0);
  expect(pageAtCenter(layout, 0, 100)).toBe(0);
  expect(pageAtCenter(layout, 110, 100)).toBe(1);
  expect(pageAtCenter(layout, 160, 100)).toBe(1); // mid 210: page 1's middle 160, page 2's 270
  expect(pageAtCenter(layout, 180, 100)).toBe(2);
  expect(pageAtCenter(layout, 1000, 100)).toBe(3);
  expect(pageAtCenter(stack([], 0, 0), 0, 100)).toBe(0);
});

test("the pages near the view take the margin on both sides", () => {
  const layout = stack([100, 100, 100, 100, 100], 0, 0);
  expect(pagesNear(layout, 200, 100, 0)).toEqual([1, 3]); // touching edges count
  expect(pagesNear(layout, 200, 50, 0)).toEqual([1, 2]);
  expect(pagesNear(layout, 200, 100, 150)).toEqual([0, 4]);
  expect(pagesNear(layout, 900, 100, 0)).toBeNull();
});
