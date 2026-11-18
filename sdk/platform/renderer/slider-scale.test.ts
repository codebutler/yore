import { describe, expect, test } from "bun:test";
import {
  placeLabels,
  scaleFraction,
  scaleValue,
  sliderLabelRowHeight,
  sliderMarkBox,
  sliderMarkGeometry,
  sliderScaleProblem,
} from "./slider-scale.ts";
import { SLIDER_DEFAULTS, sliderGeometry, sliderIntrinsicSize } from "./slider-defaults.ts";
import type { Rect } from "./types.ts";

const S = [
  { from: 1790, to: 1980, share: 0.2 },
  { from: 1980, to: 1992, share: 0.4 },
  { from: 1992, to: 2025, share: 0.4 },
];

const rect = (left: number, top: number, width: number, height: number): Rect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

describe("slider scale", () => {
  test("value to fraction and back through the brief's segments", () => {
    expect(scaleFraction(1980, 1790, 2025, S)).toBeCloseTo(0.2);
    expect(scaleFraction(1986, 1790, 2025, S)).toBeCloseTo(0.4);
    expect(scaleValue(0.6, 1790, 2025, S)).toBeCloseTo(1992);
    expect(scaleValue(scaleFraction(1993, 1790, 2025, S), 1790, 2025, S)).toBeCloseTo(1993);
  });

  test("segment boundaries are exact inverses and the ends are exact", () => {
    for (const value of [1790, 1980, 1992, 2025])
      expect(scaleValue(scaleFraction(value, 1790, 2025, S), 1790, 2025, S)).toBe(value);
    expect(scaleFraction(1790, 1790, 2025, S)).toBe(0);
    expect(scaleFraction(2025, 1790, 2025, S)).toBe(1);
    expect(scaleValue(0, 1790, 2025, S)).toBe(1790);
    expect(scaleValue(1, 1790, 2025, S)).toBe(2025);
    // Outside the range clamps.
    expect(scaleFraction(1700, 1790, 2025, S)).toBe(0);
    expect(scaleFraction(2100, 1790, 2025, S)).toBe(1);
  });

  test("both directions are monotonic", () => {
    let previous = -1;
    for (let value = 1790; value <= 2025; value += 0.25) {
      const fraction = scaleFraction(value, 1790, 2025, S);
      expect(fraction).toBeGreaterThanOrEqual(previous);
      previous = fraction;
    }
    let previousValue = -Infinity;
    for (let i = 0; i <= 1000; i++) {
      const value = scaleValue(i / 1000, 1790, 2025, S);
      expect(value).toBeGreaterThanOrEqual(previousValue);
      previousValue = value;
    }
  });

  test("shares are normalized by their sum", () => {
    const doubled = S.map((segment) => ({ ...segment, share: segment.share * 5 }));
    expect(scaleFraction(1986, 1790, 2025, doubled)).toBeCloseTo(0.4);
  });

  test("an empty scale is the linear mapping, including a span too large for a double", () => {
    expect(scaleFraction(25, 0, 100, [])).toBe(0.25);
    expect(scaleValue(0.25, 0, 100, [])).toBe(25);
    expect(scaleFraction(0, -1e308, 1e308, [])).toBe(0.5);
    expect(scaleValue(0.5, -1e308, 1e308, [])).toBe(0);
  });

  test("a scale that no longer matches the range falls back to linear", () => {
    expect(scaleFraction(50, 0, 100, S)).toBe(0.5);
  });

  test("problems name what is wrong", () => {
    expect(sliderScaleProblem([], 0, 10)).toBeNull();
    expect(sliderScaleProblem(S, 1790, 2025)).toBeNull();
    expect(
      sliderScaleProblem(
        [
          { from: 0, to: 4, share: 1 },
          { from: 5, to: 10, share: 1 },
        ],
        0,
        10,
      ),
    ).toMatch(/contiguous/);
    expect(sliderScaleProblem([{ from: 1, to: 10, share: 1 }], 0, 10)).toMatch(/start at/);
    expect(sliderScaleProblem([{ from: 0, to: 9, share: 1 }], 0, 10)).toMatch(/end at/);
    expect(sliderScaleProblem([{ from: 0, to: 10, share: 0 }], 0, 10)).toMatch(/share/);
    expect(sliderScaleProblem([{ from: 10, to: 0, share: 1 }], 0, 10)).toMatch(/smaller/);
  });

  test("labels are placed greedily left to right", () => {
    expect(
      placeLabels(
        [
          { at: 0, width: 20 },
          { at: 22, width: 20 },
          { at: 30, width: 20 },
        ],
        4,
      ),
    ).toEqual([true, false, true]);
  });

  test("marks sit where the thumb centre would, inside the range only", () => {
    const box = rect(4, 0, 129, 18);
    const marks = sliderMarkGeometry(
      box,
      { min: 1790, max: 2025 },
      S,
      [{ value: 1980 }, { value: 1700 }, { value: 2025, tone: "hollow" }],
      "horizontal",
    );
    expect(marks).toHaveLength(2);
    const thumbAt = (value: number) => {
      const { thumb } = sliderGeometry(box, { min: 1790, max: 2025, value }, "horizontal", S);
      return thumb.left + thumb.width / 2;
    };
    expect(marks[0]).toEqual({ at: thumbAt(1980), tone: "solid" });
    expect(marks[1]).toEqual({ at: thumbAt(2025), tone: "hollow" });
  });

  test("labelled marks add a label row, and the track stays in the top band", () => {
    const plain = sliderIntrinsicSize("horizontal", [{ value: 1 }]);
    const labelled = sliderIntrinsicSize("horizontal", [{ value: 1, label: "1" }]);
    expect(plain.height).toBe(SLIDER_DEFAULTS.height);
    expect(labelled.height).toBe(SLIDER_DEFAULTS.height + sliderLabelRowHeight());
    const box = rect(0, 0, 129, labelled.height);
    const { track } = sliderGeometry(
      box,
      { min: 0, max: 10, value: 5 },
      "horizontal",
      [],
      [{ value: 1, label: "1" }],
    );
    expect(track.top).toBe((SLIDER_DEFAULTS.height - SLIDER_DEFAULTS.trackHeight) / 2);
  });

  test("mark boxes centre across the track and snap along it", () => {
    const band = rect(0, 0, 129, 18);
    expect(sliderMarkBox(band, { at: 10.4, tone: "solid" }, "horizontal")).toEqual(
      rect(9, 5, 3, 8),
    );
    expect(sliderMarkBox(band, { at: 10.4, tone: "hatched" }, "horizontal")).toEqual(
      rect(8, 5, 5, 8),
    );
    expect(sliderMarkBox(band, { at: 10, tone: "none" }, "horizontal")).toBeNull();
  });
});
