import { describe, expect, test } from "bun:test";
import {
  placeLabels,
  placeSliderLabels,
  scaleFraction,
  scaleValue,
  sliderLabelRowHeight,
  sliderHatchLine,
  sliderMarkBox,
  sliderMarkGeometry,
  sliderNativeDomain,
  sliderScaleProblem,
  SLIDER_NATIVE_POSITIONS,
  sliderTrackBand,
  sliderTrackPieces,
  type MarkGeometry,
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

  test("a native range under a scale runs in positions, and every whole value survives the round trip", () => {
    // Task 4's three segments, and the Atlas shape: 190 years in a 0.20
    // share (about 1.05 positions a year) beside one segment per slot.
    const atlas = [
      { from: 1790, to: 1980, share: 0.2 },
      ...[1980, 1990, 1992, 2000, 2006, 2010].map((from, index, all) => ({
        from,
        to: all[index + 1] ?? 2025,
        share: 0.8 / all.length,
      })),
    ];
    for (const scale of [S, atlas]) {
      const domain = sliderNativeDomain(scale, 1790, 2025);
      if (!domain) throw new Error("a valid scale has a native domain");
      expect([domain.min, domain.max, domain.step]).toEqual([0, SLIDER_NATIVE_POSITIONS, 1]);
      for (let year = 1790; year <= 2025; year++) {
        const position = domain.toNative(year);
        expect(Number.isInteger(position)).toBe(true);
        // The step (1) snaps the read-back to the value written.
        expect(Math.round(domain.fromNative(position))).toBe(year);
      }
      expect(domain.toNative(1790)).toBe(0);
      expect(domain.toNative(2025)).toBe(SLIDER_NATIVE_POSITIONS);
      expect(domain.fromNative(0)).toBe(1790);
      expect(domain.fromNative(SLIDER_NATIVE_POSITIONS)).toBe(2025);
    }
    expect(sliderNativeDomain(S, 1792, 2025)).toBeNull();
    expect(sliderNativeDomain([], 1790, 2025)).toBeNull();
    expect(sliderNativeDomain(undefined, 1790, 2025)).toBeNull();
  });

  test("the scale's parts are built once per scale and rechecked when the range changes", () => {
    const scale = [...S];
    expect(scaleFraction(1980, 1790, 2025, scale)).toBeCloseTo(0.2);
    // The same array against a range it no longer fits maps linearly…
    expect(scaleFraction(1980, 1790, 2170, scale)).toBeCloseTo(190 / 380);
    // …and fits again when the range comes back.
    expect(scaleFraction(1980, 1790, 2025, scale)).toBeCloseTo(0.2);
  });

  test("labels are centred on their marks, clamped inside, thinned, and under the track", () => {
    const box = rect(0, 0, 129, 34);
    const placed = [
      { at: 2, tone: "none" as const, label: "edge" },
      { at: 40, tone: "none" as const, label: "a" },
      { at: 44, tone: "none" as const, label: "b" },
      { at: 128, tone: "solid" as const, label: "end" },
    ];
    const labels = placeSliderLabels(box, placed, "horizontal", (text) => text.length * 6);
    expect(labels.map((label) => label.text)).toEqual(["edge", "a", "end"]);
    expect(labels[0]?.left).toBe(0);
    expect(labels[1]?.left).toBe(37);
    expect(labels[2]?.left).toBe(129 - 18);
    for (const label of labels)
      expect(label.top).toBe(SLIDER_DEFAULTS.height + SLIDER_DEFAULTS.labelGap);
    expect(placeSliderLabels(box, placed, "vertical", () => 6)).toEqual([]);
  });
});

test("a hatched mark breaks the track; solid and hollow marks do not", () => {
  const rect = { left: 0, top: 0, width: 110, height: 18, right: 110, bottom: 18 };
  const marks = [
    { value: 20, tone: "solid" as const },
    { value: 50, tone: "hatched" as const },
    { value: 80, tone: "hollow" as const },
  ];
  const placed = sliderMarkGeometry(rect, { min: 0, max: 100 }, [], marks, "horizontal");
  const band = sliderTrackBand(rect, false);
  const track = { left: 0, top: 7, width: 110, height: 4, right: 110, bottom: 11 };
  const pieces = sliderTrackPieces(track, band, placed, "horizontal");
  const gap = sliderMarkBox(band, requiredHatched(placed), "horizontal");
  expect(pieces).toHaveLength(2);
  expect(pieces[0]?.right).toBe(gap?.left);
  expect(pieces[1]?.left).toBe(gap?.right);
  expect(pieces[1]?.right).toBe(110);
  // No hatched mark: one piece, the whole track.
  expect(
    sliderTrackPieces(
      track,
      band,
      placed.filter((m) => m.tone !== "hatched"),
      "horizontal",
    ),
  ).toEqual([track]);
  // The diagonal runs bottom-left to top-right on pixel centres.
  if (gap)
    expect(sliderHatchLine(gap)).toEqual({
      x1: gap.left + 0.5,
      y1: gap.bottom - 0.5,
      x2: gap.right - 0.5,
      y2: gap.top + 0.5,
    });
});

function requiredHatched(placed: readonly MarkGeometry[]): MarkGeometry {
  const mark = placed.find((m) => m.tone === "hatched");
  if (!mark) throw new Error("no hatched mark");
  return mark;
}
