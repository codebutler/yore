import { test, expect } from "bun:test";
import { clampScale, nextZoom, parsePageInput, formatZoom, ZOOM_STEPS } from "./zoom-util.ts";

test("clampScale clamps to [MIN, MAX] and NaN → 1", () => {
  expect(clampScale(1)).toBe(1);
  expect(clampScale(0.01)).toBe(0.1);
  expect(clampScale(99)).toBe(10);
  expect(clampScale(Number.NaN)).toBe(1);
});

test("nextZoom steps to the neighbouring stop", () => {
  expect(nextZoom(1, 1)).toBe(1.1);
  expect(nextZoom(1, -1)).toBe(0.9);
  expect(nextZoom(0.5, -1)).toBe(clampScale(0.5 / 1.25)); // below smallest stop
  expect(nextZoom(6, 1)).toBe(clampScale(6 * 1.25)); // above largest stop
  // between stops snaps to the next in-direction stop
  expect(nextZoom(0.8, 1)).toBe(0.9);
  expect(nextZoom(0.8, -1)).toBe(0.75);
});

test("nextZoom only returns valid stops or clamped fallbacks", () => {
  for (const s of ZOOM_STEPS) {
    const up = nextZoom(s, 1);
    const down = nextZoom(s, -1);
    expect(up).toBeGreaterThan(s);
    expect(down).toBeLessThan(s);
  }
});

test("parsePageInput clamps to [1, numPages]; junk → null", () => {
  expect(parsePageInput("3", 10)).toBe(3);
  expect(parsePageInput(" 0 ", 10)).toBe(1);
  expect(parsePageInput("99", 10)).toBe(10);
  expect(parsePageInput("abc", 10)).toBeNull();
  expect(parsePageInput("", 10)).toBeNull();
});

test("formatZoom is a rounded percentage", () => {
  expect(formatZoom(1)).toBe("100%");
  expect(formatZoom(0.781)).toBe("78%");
  expect(formatZoom(2)).toBe("200%");
});
