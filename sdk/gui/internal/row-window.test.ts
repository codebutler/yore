import { expect, test } from "bun:test";
import { WINDOW_OVERSCAN, offsetWindow, revealTop, rowAt, uniformWindow } from "./row-window.ts";

test("a uniform window covers the viewport plus overscan, clamped to the rows", () => {
  expect(uniformWindow(1000, 0, 200, 20)).toEqual({ start: 0, end: 10 + WINDOW_OVERSCAN });
  expect(uniformWindow(1000, 4000, 200, 20)).toEqual({
    start: 200 - WINDOW_OVERSCAN,
    end: 210 + WINDOW_OVERSCAN,
  });
  expect(uniformWindow(1000, 1e9, 200, 20)).toEqual({ start: 1000 - WINDOW_OVERSCAN, end: 1000 });
  // A header above the rows: the first row starts after it.
  expect(uniformWindow(1000, 30, 200, 20, 30).start).toBe(0);
  // Unmeasured viewport: a dozen rows.
  expect(uniformWindow(1000, 0, 0, 20).end).toBe(12 + WINDOW_OVERSCAN);
});

test("an offset window and rowAt follow rows of different heights", () => {
  const offsets = [0, 10, 40, 50, 100, 110];
  expect(rowAt(offsets, 0)).toBe(0);
  expect(rowAt(offsets, 39)).toBe(1);
  expect(rowAt(offsets, 40)).toBe(2);
  expect(rowAt(offsets, 1e9)).toBe(4);
  expect(offsetWindow(offsets, 45, 10, 20)).toEqual({ start: 0, end: 5 });
});

test("uniform windows preserve positive subpixel row pitch", () => {
  const overscan = { before: 0, after: 0 };
  expect(uniformWindow(1000, 0, 100, 0.5, 0, overscan)).toEqual({ start: 0, end: 200 });
  expect(uniformWindow(1000, 50, 100, 0.5, 0, overscan)).toEqual({ start: 100, end: 300 });
  expect(uniformWindow(1000, 0, 0, 0.5, 0, overscan)).toEqual({ start: 0, end: 12 });
});

test("revealTop scrolls the least, below a covered inset", () => {
  expect(revealTop(0, 100, 50, 20)).toBe(0);
  expect(revealTop(0, 100, 100, 20)).toBe(20);
  expect(revealTop(200, 100, 100, 20, 30)).toBe(70);
  expect(revealTop(200, 100, 230, 20, 30)).toBe(200);
});
