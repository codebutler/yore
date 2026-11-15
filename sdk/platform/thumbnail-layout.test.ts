import { describe, expect, test } from "bun:test";
import { required } from "../std/testing/required.ts";
import {
  fitInside,
  greekBars,
  GREEK_COLUMNS,
  pageSize,
  sprocketHoles,
} from "./thumbnail-layout.ts";

describe("fitInside", () => {
  test("keeps the aspect, long side filling the square", () => {
    expect(fitInside(400, 300, 64)).toEqual({ width: 64, height: 48 });
    expect(fitInside(300, 400, 64)).toEqual({ width: 48, height: 64 });
  });
  test("enlarges a small picture to the square", () => {
    expect(fitInside(16, 16, 48)).toEqual({ width: 48, height: 48 });
  });
  test("never collapses to nothing", () => {
    expect(fitInside(10000, 1, 32)).toEqual({ width: 32, height: 1 });
    expect(fitInside(0, 10, 32)).toEqual({ width: 1, height: 1 });
  });
});

describe("greekBars", () => {
  const { width, height } = pageSize(128);
  test("one bar per line, the first a heading, blank lines leave gaps", () => {
    const bars = greekBars(["Title", "", "body text"], width, height);
    expect(bars.length).toBe(2);
    const first = required(bars[0], "expected the first Greek bar");
    const second = required(bars[1], "expected the second Greek bar");
    expect(first.heading).toBe(true);
    expect(second.heading).toBe(false);
    expect(second.y).toBeGreaterThan(first.y + 1);
  });
  test("a long line wraps, and bars stay inside the page's margins", () => {
    const bars = greekBars(["x".repeat(GREEK_COLUMNS * 2 + 5)], width, height);
    expect(bars.length).toBe(3);
    for (const bar of bars) {
      expect(bar.x).toBeGreaterThanOrEqual(0);
      expect(bar.x + bar.width).toBeLessThanOrEqual(width);
    }
    const first = required(bars[0], "expected the first wrapped bar");
    const third = required(bars[2], "expected the third wrapped bar");
    expect(third.width).toBeLessThan(first.width);
  });
  test("stops at the bottom margin", () => {
    const bars = greekBars(
      Array.from({ length: 500 }, () => "line"),
      width,
      height,
    );
    for (const bar of bars) expect(bar.y + bar.height).toBeLessThanOrEqual(height);
    expect(bars.length).toBeLessThan(500);
  });
});

test("sprocket holes run along the strip and fit it", () => {
  const { xs, size } = sprocketHoles(100, 10);
  expect(xs.length).toBeGreaterThan(3);
  for (const x of xs) expect(x + size).toBeLessThanOrEqual(100);
  expect(sprocketHoles(100, 2).xs).toEqual([]);
});
