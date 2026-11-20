import type { JsonValue } from "../../sdk/std/json-value.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  TRIP_FORMAT,
  MAX_PINS,
  MAX_STRING,
  TripFormatError,
  decodeTrip,
  emptyTrip,
  encodeTrip,
  tripId,
  type Trip,
} from "./trip-file.ts";
import { DEFAULT_TRIP } from "./trip.ts";

/** Every catalog edition counts as published. */
const ALL = (): boolean => true;

const d = { settings: DEFAULT_TRIP, map: { map: "base", year: 2006 } as const };
const X = { map: "base", year: 2006 } as const;

function full(): Trip {
  return {
    map: { map: "year", year: 1992 },
    stops: [
      {
        id: "a",
        source: { kind: "place", query: "Reno" },
        resolved: { lon: -119.8, lat: 39.5, label: "Reno, NV" },
        resolvedOn: "1992",
      },
      {
        id: "b",
        source: { kind: "point", lon: -100, lat: 40, label: "Dropped pin" },
        resolved: { lon: -100, lat: 40, label: "Dropped pin" },
        resolvedOn: "1992",
      },
      { id: "c", source: { kind: "place", query: "Nowhere" }, resolved: null, resolvedOn: null },
    ],
    roundTrip: true,
    options: { objective: "shortest", avoidTolls: true, avoidFerries: false },
    settings: { ...DEFAULT_TRIP, mpg: 30 },
    view: { cx: 1, cy: 2, scale: 3 },
    views: [{ id: "v1", name: "Home", cx: 4, cy: 5, scale: 6 }],
    pins: [
      { id: "p1", lon: -120, lat: 39, label: "Gas", n: 1 },
      { id: "p2", lon: -121, lat: 38, label: "Food", n: 2 },
    ],
    annotations: [
      {
        id: "n1",
        kind: "line",
        points: [
          [0, 0],
          [1, 1],
        ],
        n: 1,
      },
      { id: "n2", kind: "highlight", points: [[2, 2]], n: 2 },
      { id: "n3", kind: "text", at: [3, 3], text: "Hi", n: 3 },
    ],
    measures: [
      {
        id: "m1",
        kind: "path",
        points: [
          [0, 0],
          [1, 1],
        ],
        n: 1,
      },
      { id: "m2", kind: "radius", centre: [5, 5], miles: 25, n: 2 },
    ],
  };
}

describe("trip file", () => {
  test("round-trips a full trip", () => {
    const t = full();
    const written = JSON.parse(JSON.stringify(encodeTrip(t, ALL))) as JsonValue;
    expect(decodeTrip(written, d)).toEqual(t);
  });

  test("only a known edition id is read; anything else is the default map", () => {
    expect(decodeTrip({ format: TRIP_FORMAT, version: 1, edition: "base" }, d).map).toEqual({
      map: "base",
      year: 2006,
    });
    expect(decodeTrip({ format: TRIP_FORMAT, version: 1, edition: "atlas-data" }, d).map).toEqual({
      map: "detailed",
      year: 2006,
    });
    for (const y of [1992, 2000, 2006])
      expect(
        decodeTrip({ format: TRIP_FORMAT, version: 1, edition: `atlas-${String(y)}` }, d).map,
      ).toEqual({ map: "year", year: y });
    const other = { settings: DEFAULT_TRIP, map: { map: "year", year: 1850 } as const };
    for (const edition of ["atlas-2049", "", "none", "x".repeat(100_000), 7, null])
      expect(decodeTrip({ format: TRIP_FORMAT, version: 1, edition }, other).map).toEqual(
        other.map,
      );
  });

  test("a trip with only edition reads as its year", () => {
    const t = decodeTrip({ format: TRIP_FORMAT, version: 1, edition: "atlas-2000" }, d);
    expect(t.map).toEqual({ map: "year", year: 2000 });
  });

  test("an older Atlas's edition rewrite wins over a stale year", () => {
    const t = decodeTrip(
      {
        format: TRIP_FORMAT,
        version: 1,
        map: "year",
        year: 2006,
        mapEdition: "atlas-2006",
        edition: "atlas-1992",
      },
      d,
    );
    expect(t.map).toEqual({ map: "year", year: 1992 });
    expect(encodeTrip(t, ALL)).toMatchObject({
      map: "year",
      year: 1992,
      edition: "atlas-1992",
      mapEdition: "atlas-1992",
    });
  });

  test("an older Atlas's rewrite to the built-in map keeps the year", () => {
    const t = decodeTrip(
      {
        format: TRIP_FORMAT,
        version: 1,
        map: "year",
        year: 2003,
        mapEdition: "atlas-2000",
        edition: "base",
      },
      d,
    );
    expect(t.map).toEqual({ map: "base", year: 2003 });
  });

  test("a year with no edition in effect is kept, and edition base is written", () => {
    const t = decodeTrip(
      {
        format: TRIP_FORMAT,
        version: 1,
        map: "year",
        year: 1850,
        mapEdition: "base",
        edition: "base",
      },
      d,
    );
    expect(t.map).toEqual({ map: "year", year: 1850 });
    expect(encodeTrip(emptyTrip(DEFAULT_TRIP, { map: "year", year: 1850 }), ALL)).toMatchObject({
      year: 1850,
      edition: "base",
      mapEdition: "base",
    });
  });

  test("a damaged map or year falls back to the edition, then the default", () => {
    const one = (patch: Record<string, JsonValue>) =>
      decodeTrip({ format: TRIP_FORMAT, version: 1, ...patch }, d).map;
    expect(one({ map: "year", year: 1700, edition: "base", mapEdition: "base" })).toEqual({
      map: "year",
      year: 1790,
    });
    expect(
      one({ map: "zigzag", year: 1992, edition: "atlas-2000", mapEdition: "atlas-2000" }),
    ).toEqual({ map: "year", year: 2000 });
    expect(one({ map: "year", year: "1992", edition: 5, mapEdition: 5 })).toEqual(d.map);
    expect(one({ map: "year", year: 1993.5 })).toEqual(d.map);
  });

  test("an empty value is an empty trip", () => {
    const t = decodeTrip({}, d);
    expect(t).toEqual(emptyTrip(d.settings, d.map));
    expect(t.stops.length).toBe(2);
    expect(t.options).toEqual({ objective: "quickest", avoidTolls: false, avoidFerries: false });
  });

  test("a newer version is refused", () => {
    expect(() => decodeTrip({ format: TRIP_FORMAT, version: 2 }, d)).toThrow(
      new TripFormatError("This trip was saved by a newer Atlas (version 2)."),
    );
    expect(() => decodeTrip({ format: TRIP_FORMAT, version: 2 }, d)).toThrow(TripFormatError);
  });

  test("another format is refused", () => {
    expect(() => decodeTrip({ format: "x" }, d)).toThrow("This file is not an Atlas trip.");
    expect(() => decodeTrip("nope", d)).toThrow(TripFormatError);
  });

  test("items are separate keys", () => {
    const keys = Object.keys(encodeTrip(full(), ALL));
    expect(keys.filter((k) => k === "pin:p1").length).toBe(1);
    expect(keys).toContain("pin:p2");
    expect(keys).toContain("note:n3");
    expect(keys).toContain("measure:m2");
    expect(keys).not.toContain("pins");
  });

  test("damaged items are dropped, the rest kept", () => {
    const e = encodeTrip(full(), ALL);
    e["pin:p1"] = { lon: "a", lat: 1, label: "x", n: 1 };
    e["note:n1"] = { kind: "line", points: [], n: 1 };
    e["note:n2"] = { kind: "zigzag", points: [[1, 1]], n: 2 };
    const t = decodeTrip(e, d);
    expect(t.pins.map((p) => p.id)).toEqual(["p2"]);
    expect(t.annotations.map((a) => a.id)).toEqual(["n3"]);
    expect(t.measures.length).toBe(2);
  });

  test("order follows n then id", () => {
    const e = encodeTrip(emptyTrip(DEFAULT_TRIP, X), ALL);
    e["pin:b"] = { lon: 1, lat: 1, label: "", n: 2 };
    e["pin:z"] = { lon: 1, lat: 1, label: "", n: 1 };
    e["pin:a"] = { lon: 1, lat: 1, label: "", n: 2 };
    expect(decodeTrip(e, d).pins.map((p) => p.id)).toEqual(["z", "a", "b"]);
  });

  test("wrong-shaped values fall back to defaults", () => {
    const t = decodeTrip({ format: TRIP_FORMAT, settings: 5, options: "x", stops: 3, view: [] }, d);
    expect(t.settings).toEqual(DEFAULT_TRIP);
    expect(t.stops.length).toBe(2);
    expect(t.view).toBeNull();
  });

  test("tripId is 8 hex chars and differs", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const id = tripId();
      expect(id).toMatch(/^[0-9a-f]{8}$/);
      seen.add(id);
    }
    expect(seen.size).toBe(1000);
  });

  test("only an empty value is a new draft", () => {
    expect(() => decodeTrip({ name: "x" }, d)).toThrow("This file is not an Atlas trip.");
    const empty = emptyTrip(d.settings, d.map);
    expect(decodeTrip({}, d)).toEqual(empty);
    expect(decodeTrip(null, d)).toEqual(empty);
    expect(decodeTrip("", d)).toEqual(empty);
  });

  test("caps drop the excess and truncate strings", () => {
    const e = encodeTrip(emptyTrip(DEFAULT_TRIP, X), ALL);
    for (let i = 0; i < MAX_PINS + 10; i++) {
      e[`pin:${String(i).padStart(6, "0")}`] = { lon: 1, lat: 1, label: "L".repeat(5000), n: i };
    }
    const t = decodeTrip(e, d);
    expect(t.pins.length).toBe(MAX_PINS);
    expect(requiredFixtureValue(t.pins[0], "t.pins[0]").id).toBe("000000");
    expect(requiredFixtureValue(t.pins[0], "t.pins[0]").label.length).toBe(MAX_STRING);
  });

  test("out-of-range settings fall back to the default", () => {
    const e = { ...encodeTrip(full(), ALL), settings: { mpg: -5, fuelPrice: 3, hoursPerDay: 99 } };
    const t = decodeTrip(e, d);
    expect(t.settings.mpg).toBe(DEFAULT_TRIP.mpg);
    expect(t.settings.fuelPrice).toBe(3);
    expect(t.settings.hoursPerDay).toBe(DEFAULT_TRIP.hoursPerDay);
  });

  test("a __proto__ key does not pollute or crash", () => {
    const e = JSON.parse(
      `{"format":"${TRIP_FORMAT}","version":1,"__proto__":{"x":1},"pin:__proto__":{"lon":1,"lat":2,"label":"","n":1}}`,
    ) as JsonValue;
    const t = decodeTrip(e, d);
    expect(({} as { x?: number }).x).toBeUndefined();
    expect(t.pins.length).toBe(1);
  });

  test("a duplicate stop id drops the second", () => {
    const e = encodeTrip(full(), ALL);
    e.stops = [
      { id: "a", source: { kind: "place", query: "One" }, resolved: null, resolvedOn: null },
      { id: "a", source: { kind: "place", query: "Two" }, resolved: null, resolvedOn: null },
    ];
    const t = decodeTrip(e, d);
    expect(t.stops.length).toBe(1);
    expect(requiredFixtureValue(t.stops[0], "t.stops[0]").source).toEqual({
      kind: "place",
      query: "One",
    });
  });
});
