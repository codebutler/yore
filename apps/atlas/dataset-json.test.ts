import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  baseMap,
  cityGeometries,
  layerFlags,
  mapBounds,
  mapMetadata,
  ringGeometries,
  roadGeometries,
  tilePath,
  worldLayer,
} from "./dataset-json.ts";

test("Atlas admits both shipped maps without copying their records or arrays", () => {
  const rawBase: unknown = JSON.parse(readFileSync(new URL("./us.json", import.meta.url), "utf8"));
  const rawWorld: unknown = JSON.parse(
    readFileSync(new URL("./world.json", import.meta.url), "utf8"),
  );
  const base = baseMap(rawBase);
  expect(base).toBe(rawBase);
  expect(worldLayer(rawWorld)).toBe(rawWorld);
  expect(base.cities.some((city) => typeof city.cap === "number")).toBe(true);
  expect(ringGeometries(base.states)).toBe(base.states);
  expect(roadGeometries(base.roads)).toBe(base.roads);
  expect(cityGeometries(base.cities)).toBe(base.cities);
});

test("Atlas preserves numeric extra ordinates and original city metadata", () => {
  const geometry = [
    {
      rings: [
        [
          [1, 2, 120],
          [3, 4, 130],
        ],
      ],
      extra: "kept",
    },
  ];
  expect(ringGeometries(geometry)).toBe(geometry);
  expect(ringGeometries(geometry)[0]).toBe(geometry[0]);
  const cities = [
    { lon: 1, lat: 2, name: " Original ", pop: 0, cap: 1, extra: "kept" },
    { lon: 3, lat: 4, name: "Boolean capital", pop: 42, cap: true },
  ];
  expect(cityGeometries(cities)).toBe(cities);
  expect(cityGeometries(cities)[0]).toBe(cities[0]);
});

test("Atlas rejects malformed geometry, bounds and city shards before renderer use", () => {
  for (const invalid of [
    null,
    {},
    [null],
    [{ rings: null }],
    [{ rings: [[[1]]] }],
    [{ rings: [[[1, "2"]]] }],
  ]) {
    expect(() => ringGeometries(invalid)).toThrow(TypeError);
  }
  for (const invalid of [
    [1, 2, 3],
    [1, 2, 3, 4, 5],
    [1, 2, 3, "4"],
  ]) {
    expect(() => mapBounds(invalid)).toThrow(TypeError);
  }
  expect(() => roadGeometries([{ pts: [[1, 2]], cls: 42 }])).toThrow(TypeError);
  expect(() => cityGeometries([{ lon: 1, lat: 2, name: "City", pop: "42" }])).toThrow(TypeError);
  expect(() => cityGeometries([{ lon: 1, lat: 2, name: "City" }])).toThrow(TypeError);
  expect(() => baseMap({ bbox: [1, 2, 3, 4] })).toThrow(TypeError);
  expect(() => worldLayer({ land: [] })).toThrow(TypeError);
});

test("Atlas metadata keeps existing falsey defaults and original valid paths", () => {
  const metadata = { format: "pmtiles", tiles: "/roads.pmtiles", extra: true };
  expect(mapMetadata(metadata)).toBe(metadata);
  expect(tilePath(metadata.tiles, "/default.pmtiles")).toBe("/roads.pmtiles");
  for (const missing of [undefined, null, false, 0, ""]) {
    expect(tilePath(missing, "/default.pmtiles")).toBe("/default.pmtiles");
    expect(layerFlags(missing)).toEqual({});
  }
  const flags = { states: 12, cities: 0 };
  expect(layerFlags(flags)).toBe(flags);
  expect(() => mapMetadata([])).toThrow(TypeError);
  expect(() => tilePath(42, "/default.pmtiles")).toThrow(TypeError);
});
