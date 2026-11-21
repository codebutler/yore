import { describe, expect, test } from "bun:test";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import {
  isRoadEdition,
  isTigerEdition,
  ROAD_EDITIONS,
  tigerEditionYear,
  tigerMeta,
  TIGER_EDITIONS,
} from "./editions.ts";
import { ROAD_SOURCES } from "./data-source.ts";
import { TILE_DEG } from "./tiger/format.ts";

describe("TIGER edition ids", () => {
  test("the nine years are TIGER editions; nothing else is", () => {
    expect(TIGER_EDITIONS.length).toBe(9);
    expect(TIGER_EDITIONS.every(isTigerEdition)).toBe(true);
    for (const id of ["base", "atlas-data", "atlas-terrain", "atlas-hydro", "atlas-1993"])
      expect(isTigerEdition(id)).toBe(false);
  });
  test("a TIGER edition's year", () => {
    expect(tigerEditionYear("atlas-2006")).toBe(2006);
    expect(tigerEditionYear("atlas-1992")).toBe(1992);
    expect(tigerEditionYear("atlas-2010")).toBe(2010);
    expect(tigerEditionYear("atlas-data")).toBeNull();
    expect(tigerEditionYear("atlas-1993")).toBeNull();
  });
});

describe("tigerMeta", () => {
  const tiger = (over: Record<string, JsonValue> = {}): JsonValue => ({
    routing: 1,
    tiger: {
      year: 2006,
      tileDeg: TILE_DEG,
      graph: "/routing/graph.bin",
      graphGeom: "/routing/graph-geom.bin",
      local: "/routing/local.bin",
      places: "/find/places.json.gz",
      highways: "/find/highways.json.gz",
      address: "/address/{ss}.bin",
      states: ["09", "44"],
      ...over,
    },
  });

  test("reads a disc built at this Atlas's tile size", () => {
    expect(tigerMeta(tiger())).toMatchObject({ year: 2006, states: ["09", "44"] });
  });
  test("a disc with no tiger member is not a TIGER disc", () => {
    expect(tigerMeta({ routing: 1 })).toBeNull();
    expect(tigerMeta(null)).toBeNull();
  });
  test("a disc cut at another tile size fails loudly", () => {
    expect(() => tigerMeta(tiger({ tileDeg: 0.1 }))).toThrow(/tiles are 0.1°.*0.05°/);
  });
  test("today's disc says pmtiles, or says nothing", () => {
    expect(tigerMeta({ format: "pmtiles", ...(tiger() as object) })?.format).toBe("pmtiles");
    expect(tigerMeta(tiger())?.format).toBe("pmtiles");
  });

  const street = (over: Record<string, JsonValue> = {}): JsonValue => ({
    format: "street",
    routing: 1,
    tiger: {
      year: 1992,
      tileDeg: TILE_DEG,
      bucketDeg: 0.5,
      q: 20,
      streets: "/streets.bin",
      graph: "/routing/graph.bin",
      lines: "/routing/lines.bin",
      places: "/find/places.json.gz",
      highways: "/find/highways.json.gz",
      address: "/address/{ss}.bin",
      states: ["09"],
      classes: [
        ["A41", "A4"],
        ["F10", null],
      ],
      ...over,
    },
  });

  test("reads a street disc: its files and class table", () => {
    expect(tigerMeta(street())).toEqual({
      format: "street",
      year: 1992,
      streets: "/streets.bin",
      graph: "/routing/graph.bin",
      lines: "/routing/lines.bin",
      places: "/find/places.json.gz",
      highways: "/find/highways.json.gz",
      address: "/address/{ss}.bin",
      states: ["09"],
      classes: [
        ["A41", "A4"],
        ["F10", null],
      ],
    });
  });

  test("a street disc of another bucket, q, or a bad class row fails loudly", () => {
    expect(() => tigerMeta(street({ bucketDeg: 1 }))).toThrow(
      /bucketDeg is 1, this Atlas reads 0.5/,
    );
    expect(() => tigerMeta(street({ q: 10 }))).toThrow(/q is 10, this Atlas reads 20/);
    expect(() => tigerMeta(street({ tileDeg: 0.1 }))).toThrow(/tiles are 0.1°/);
    expect(() => tigerMeta(street({ classes: [["A41", "A9"]] }))).toThrow(/classes\[0\]/);
    expect(() => tigerMeta(street({ classes: "A41" }))).toThrow(/classes is not a list/);
    expect(() => tigerMeta(street({ streets: 3 }))).toThrow(/meta.tiger.streets is not a path/);
  });

  test("an unknown format fails loudly", () => {
    const m = { ...(street() as object), format: "zstd-street" } as JsonValue;
    expect(() => tigerMeta(m)).toThrow(/format "zstd-street" is unknown/);
  });

  test("a disc that does not say its tile size fails loudly", () => {
    const meta = tiger() as { tiger: Record<string, JsonValue> };
    delete meta.tiger["tileDeg"];
    expect(() => tigerMeta(meta as JsonValue)).toThrow(/tiles are undefined°/);
  });
});

test("the road editions are the Layers panel's road rows", () => {
  expect([...ROAD_EDITIONS].sort()).toEqual(ROAD_SOURCES.map((s) => s.id).sort());
  expect(isRoadEdition("atlas-data")).toBe(true);
  expect(isRoadEdition("atlas-hydro")).toBe(false);
});
