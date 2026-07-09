import { describe, expect, test } from "bun:test";
import { bestCityMatch, haversine, matchCities, worldX, worldY } from "./store.ts";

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

const CITIES = [
  { name: "New York", state: "NY", lon: -73.9857, lat: 40.7484, pop: 8_000_000 },
  { name: "Newark", state: "NJ", lon: -74.1724, lat: 40.7357, pop: 300_000 },
  { name: "New Orleans", state: "LA", lon: -90.0715, lat: 29.9511, pop: 400_000 },
  { name: "Los Angeles", state: "CA", lon: -118.2437, lat: 34.0522, pop: 4_000_000 },
];

describe("matchCities", () => {
  test("filters by substring, case-insensitive", () => {
    const hits = matchCities(CITIES, "new");
    expect(hits.map((c) => c.name).sort()).toEqual(["New Orleans", "New York", "Newark"]);
  });
  test("ranks by population descending", () => {
    const hits = matchCities(CITIES, "new");
    expect(hits[0].name).toBe("New York");
  });
  test("requires at least 2 characters", () => {
    expect(matchCities(CITIES, "n")).toEqual([]);
    expect(matchCities(CITIES, "")).toEqual([]);
  });
  test("respects the limit", () => {
    expect(matchCities(CITIES, "new", 1)).toHaveLength(1);
  });
});

describe("bestCityMatch", () => {
  test("returns the top-population hit", () => {
    expect(bestCityMatch(CITIES, "new")?.name).toBe("New York");
  });
  test("returns null for an empty query or no match", () => {
    expect(bestCityMatch(CITIES, "")).toBeNull();
    expect(bestCityMatch(CITIES, "zzz")).toBeNull();
  });
});
