// @ts-nocheck
import { test, expect } from "bun:test";
import {
  clampScale,
  nextZoom,
  parsePageInput,
  findMatches,
  snippet,
  formatZoom,
  MIN_SCALE,
  MAX_SCALE,
} from "./viewer-util.js";

test("clampScale bounds the scale and tolerates garbage", () => {
  expect(clampScale(1)).toBe(1);
  expect(clampScale(1000)).toBe(MAX_SCALE);
  expect(clampScale(0.0001)).toBe(MIN_SCALE);
  expect(clampScale(NaN)).toBe(1);
  expect(clampScale(Infinity)).toBe(MAX_SCALE);
});

test("nextZoom steps to neighbouring stops", () => {
  expect(nextZoom(1, 1)).toBe(1.1);
  expect(nextZoom(1, -1)).toBe(0.9);
  // Between stops (e.g. a fit scale) snaps to the next stop in direction.
  expect(nextZoom(1.05, 1)).toBe(1.1);
  expect(nextZoom(1.05, -1)).toBe(1);
  expect(nextZoom(0.8, 1)).toBe(0.9);
});

test("nextZoom past the ends keeps moving but stays clamped", () => {
  expect(nextZoom(6, 1)).toBeCloseTo(7.5, 5);
  expect(nextZoom(0.5, -1)).toBeCloseTo(0.4, 5);
  expect(nextZoom(MAX_SCALE, 1)).toBe(MAX_SCALE);
});

test("parsePageInput clamps to [1, numPages]", () => {
  expect(parsePageInput("5", 10)).toBe(5);
  expect(parsePageInput("0", 10)).toBe(1);
  expect(parsePageInput("99", 10)).toBe(10);
  expect(parsePageInput("  3  ", 10)).toBe(3);
  expect(parsePageInput("abc", 10)).toBeNull();
  expect(parsePageInput("", 10)).toBeNull();
});

test("findMatches finds non-overlapping, case-insensitive occurrences", () => {
  expect(findMatches("the cat sat on the mat", "the")).toEqual([0, 15]);
  expect(findMatches("AbAbAb", "ab")).toEqual([0, 2, 4]);
  expect(findMatches("aaaa", "aa")).toEqual([0, 2]); // non-overlapping
  expect(findMatches("nothing here", "xyz")).toEqual([]);
  expect(findMatches("", "x")).toEqual([]);
  expect(findMatches("x", "")).toEqual([]);
});

test("snippet windows the match with ellipses", () => {
  const text = "a".repeat(50) + "NEEDLE" + "b".repeat(50);
  const s = snippet(text, 50, 6, 10);
  expect(s.match).toBe("NEEDLE");
  expect(s.before.startsWith("…")).toBe(true);
  expect(s.after.endsWith("…")).toBe(true);
});

test("snippet without truncation omits ellipses", () => {
  const s = snippet("hello world", 6, 5, 32);
  expect(s.before).toBe("hello ");
  expect(s.match).toBe("world");
  expect(s.after).toBe("");
});

test("formatZoom renders a percentage", () => {
  expect(formatZoom(1)).toBe("100%");
  expect(formatZoom(0.5)).toBe("50%");
  expect(formatZoom(1.5)).toBe("150%");
  expect(formatZoom(0.752)).toBe("75%");
});
