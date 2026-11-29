import { describe, expect, test } from "bun:test";
import { formatCoords, formatScale, haversine, worldX, worldY } from "./store.ts";

describe("projection", () => {
  test("worldY negates latitude (screen y points down)", () => {
    expect(worldY(10)).toBe(-10);
    expect(worldY(-5)).toBe(5);
  });
  test("worldX scales by cos(38deg) so CONUS keeps roughly true proportions", () => {
    const k = Math.cos((38 * Math.PI) / 180);
    expect(worldX(10)).toBeCloseTo(10 * k, 10);
    expect(worldX(0)).toBe(0);
  });
});

describe("haversine", () => {
  test("distance to self is zero", () => {
    expect(haversine(-73.9857, 40.7484, -73.9857, 40.7484)).toBeCloseTo(0, 6);
  });
  test("NYC to LA is roughly 2,450 miles", () => {
    // Empire State Building -> Los Angeles City Hall.
    const mi = haversine(-73.9857, 40.7484, -118.2437, 34.0522);
    expect(mi).toBeGreaterThan(2400);
    expect(mi).toBeLessThan(2500);
  });
  test("is symmetric", () => {
    const a = haversine(-73.9857, 40.7484, -118.2437, 34.0522);
    const b = haversine(-118.2437, 34.0522, -73.9857, 40.7484);
    expect(a).toBeCloseTo(b, 10);
  });
});

describe("formatScale", () => {
  test("96 px per inch at the map's scale, two significant digits", () => {
    // 78 px per degree of latitude: 96 / 78 * 69.09 = 85.03 mi.
    expect(formatScale(78)).toBe("1 in ≈ 85 mi");
    expect(formatScale(5)).toBe("1 in ≈ 1,300 mi");
    expect(formatScale(20000)).toBe("1 in ≈ 0.33 mi");
    expect(formatScale(0)).toBe("");
  });
});

describe("formatCoords", () => {
  test("hemispheres, two decimals", () => {
    expect(formatCoords(-105.594, 41.311)).toBe("41.31° N 105.59° W");
    expect(formatCoords(2.35, -33.9)).toBe("33.90° S 2.35° E");
  });
});
