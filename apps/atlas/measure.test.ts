import { describe, expect, test } from "bun:test";
import {
  bearingDegrees,
  circlePoints,
  distanceMiles,
  formatMiles,
  measurePathLabel,
  parseRadiusMiles,
  pathStats,
  radiusLabel,
  readoutText,
} from "./measure.ts";

describe("measure", () => {
  test("path distance sums haversine", () => {
    // One degree of latitude is 69.09 mi on this sphere.
    const one = distanceMiles([0, 0], [0, 1]);
    expect(one).toBeCloseTo(69.09, 1);
    const s = pathStats([
      [0, 0],
      [0, 1],
      [0, 3],
    ]);
    expect(s.segments).toHaveLength(2);
    expect(s.total).toBeCloseTo(one * 3, 6);
  });

  test("bearing of due east is 90°", () => {
    expect(bearingDegrees([0, 0], [1, 0])).toBe(90);
    expect(bearingDegrees([0, 0], [0, 1])).toBe(0);
    expect(bearingDegrees([0, 0], [0, -1])).toBe(180);
    expect(bearingDegrees([0, 0], [-1, 0])).toBe(270);
  });

  test("radius circle points are radius from centre", () => {
    const c: [number, number] = [-104.99, 39.74];
    const pts = circlePoints(c, 50);
    expect(pts).toHaveLength(128);
    for (const p of pts) expect(distanceMiles(c, p)).toBeCloseTo(50, 4);
  });

  test("formats miles and the readout", () => {
    expect(formatMiles(12.44)).toBe("12.4 mi");
    expect(formatMiles(1234.4)).toBe("1,234 mi");
    expect(readoutText([[0, 0]])).toBeNull();
    expect(
      readoutText([
        [0, 0],
        [1, 0],
      ]),
    ).toMatch(/^69\.1 mi · 090° · total 69\.1 mi$/);
  });

  test("radius input is 0.1 to 3000", () => {
    expect(parseRadiusMiles("50")).toBe(50);
    expect(parseRadiusMiles("0.05")).toBeNull();
    expect(parseRadiusMiles("3001")).toBeNull();
    expect(parseRadiusMiles("abc")).toBeNull();
  });

  test("measure labels", () => {
    // Six degrees of longitude on the equator: 414.5 mi.
    expect(
      measurePathLabel([
        [0, 0],
        [3, 0],
        [6, 0],
      ]),
    ).toBe(`Measure ${formatMiles(6 * 69.09)}`);
    expect(
      measurePathLabel([
        [0, 0],
        [0, 1],
      ]),
    ).toBe("Measure 69.1 mi");
    expect(radiusLabel(50)).toBe("Radius 50.0 mi");
    expect(radiusLabel(1234)).toBe("Radius 1,234 mi");
  });
});
