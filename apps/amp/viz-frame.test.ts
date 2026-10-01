import { describe, expect, test } from "bun:test";
import { isVizFrame, wavePoints } from "./viz-frame.ts";

describe("wavePoints", () => {
  test("a wave spans the canvas, louder higher", () => {
    expect(wavePoints("wave", [128, 255, 0], 100, 51)).toEqual([0, 25.4, 50, 0, 100, 51]);
  });

  test("a circle's silence is a ring a tenth of the short side out", () => {
    const points = wavePoints("circle", [128, 128, 128, 128], 200, 100);
    expect(points[0]).toBeCloseTo(110);
    expect(points[1]).toBeCloseTo(50);
    expect(points[2]).toBeCloseTo(100);
    expect(points[3]).toBeCloseTo(60);
  });
});

test("isVizFrame knows the four kinds and nothing else", () => {
  expect(isVizFrame({ mode: "clear" })).toBe(true);
  expect(isVizFrame({ mode: "bars", levels: [0.5], peaks: [-1] })).toBe(true);
  expect(isVizFrame({ mode: "spiral" })).toBe(false);
  expect(isVizFrame([1])).toBe(false);
});
