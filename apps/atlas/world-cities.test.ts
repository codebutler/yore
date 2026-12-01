import { expect, test } from "bun:test";
import { worldCities } from "./world-cities.ts";
import { candidates, buildSearchIndex, search } from "./search-index.ts";

test("world places have geographic positions, country names and no US highway stop", async () => {
  const cities = await worldCities();
  const index = buildSearchIndex({ cities, roads: [], pins: [] });
  for (const [name, country, lon, lat] of [
    ["Amsterdam", "Netherlands", 4.9, 52.35],
    ["Tokyo", "Japan", 139.75, 35.69],
    ["Canberra", "Australia", 149.13, -35.28],
    ["Tbilisi", "Georgia", 44.8, 41.72],
  ] as const) {
    const hit = search(index, name).groups[0]?.items.find((h) => h.label === name);
    expect(hit?.detail.split(" · ")[0]).toBe(country);
    expect(hit?.lon).toBeCloseTo(lon, 0);
    expect(hit?.lat).toBeCloseTo(lat, 0);
    expect(candidates(index, name)).toEqual([]);
  }
});
