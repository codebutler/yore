import { expect, test } from "bun:test";
import { BADGE_MIN_LABEL_PX, badgeBox, badgeInner, badgeLabelPx } from "./badge-layout.ts";

test("a badge is a square a little taller than the text, sitting below the baseline", () => {
  const box = badgeBox(20);
  expect(box.size).toBeCloseTo(28);
  // Its top is above the baseline by size - drop.
  expect(box.baseline).toBeCloseTo(22);
});

test("the label's box is the glyph inset 18% across and 22% down", () => {
  const inner = badgeInner(100);
  expect(inner.left).toBeCloseTo(18);
  expect(inner.top).toBeCloseTo(22);
  expect(inner.width).toBeCloseTo(64);
  expect(inner.height).toBeCloseTo(56);
});

test("a short label is as tall as the inner box", () => {
  // Two characters at 0.5 em each: 1 px of width per px of size.
  expect(badgeLabelPx(100, 1)).toBe(56);
  // Whole pixels, rounded down.
  expect(badgeLabelPx(19.6, 1)).toBe(10);
});

test("a long label shrinks to the inner width, never overflowing", () => {
  const px = badgeLabelPx(100, 2);
  expect(px).toBe(32);
  expect(px * 2).toBeLessThanOrEqual(64);
});

test("the label never goes below the minimum size", () => {
  expect(badgeLabelPx(20, 4)).toBe(BADGE_MIN_LABEL_PX);
  expect(badgeLabelPx(5, 0)).toBe(BADGE_MIN_LABEL_PX);
});
