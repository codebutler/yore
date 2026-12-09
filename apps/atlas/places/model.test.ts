import { describe, expect, test } from "bun:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { alongRoute } from "./along-route.ts";
import {
  decodeFeatures,
  decodeParksBody,
  encodeFeatures,
  encodeParks,
  readParksHeader,
  type ParkRow,
  type PlaceRow,
} from "./format.ts";
import {
  buildPlacesIndex,
  cardOf,
  cardRow,
  categoryOf,
  countyLabel,
  placeId,
  poisInBox,
  profileOf,
  rowOf,
  searchPlaces,
  shownIn,
  PARKS_POINT_LIMIT,
  parkAt,
  parkCardOf,
  parksInBox,
  parksShownIn,
} from "./model.ts";

let nextId = 1;
const row = (o: Partial<PlaceRow>): PlaceRow => ({
  id: nextId++,
  name: "X",
  cls: "Summit",
  state: "CT",
  county: "Middlesex",
  lon: -72.5,
  lat: 41.5,
  elev: null,
  pop: 0,
  year: 0,
  nhl: false,
  ...o,
});

const rows: PlaceRow[] = [
  row({ name: "Higby Mountain", lon: -72.73, lat: 41.53, elev: 270 }),
  row({ name: "Mount Higby", lon: -72.0, lat: 41.0, elev: 100 }),
  row({ name: "Lake Pocotopaug", cls: "Lake", lon: -72.5, lat: 41.6 }),
  row({ name: "Hammonasset Beach State Park", cls: "Park", lon: -72.55, lat: 41.27 }),
  row({ name: "Chester Airport", cls: "Airport", lon: -72.49, lat: 41.38 }),
  row({
    name: "Gillette Castle",
    cls: "Historic site",
    lon: -72.43,
    lat: 41.42,
    year: 1986,
    nhl: true,
  }),
  row({
    name: "Hadlyme Ferry Historic District",
    cls: "Historic site",
    lon: -72.43,
    lat: 41.42,
    year: 1994,
  }),
  row({
    name: "Middletown",
    cls: "Populated Place",
    lon: -72.65,
    lat: 41.56,
    pop: 47648,
    elev: 15,
  }),
  row({ name: "Bolton Notch", cls: "Gap", lon: -72.45, lat: 41.79, elev: 200 }),
  row({ name: "Hilltop Rest Area", cls: "Rest area", lon: -72.6, lat: 41.7 }),
];
const t = decodeFeatures(encodeFeatures(rows));
const ix = buildPlacesIndex(t);
const find = (name: string) => t.name.indexOf(name);

describe("search", () => {
  test("names rank whole, start, word, inside; nearer the centre first", () => {
    const a = searchPlaces(ix, { query: "higby", limit: 10, center: [-72.0, 41.0], year: null });
    expect(a.hits.map((h) => h.label)).toEqual(["Higby Mountain", "Mount Higby"]);
    expect(a.category).toBeNull();
    expect(a.hits[0]?.marks).toEqual([0, 1, 2, 3, 4]);
    expect(a.hits[0]?.detail).toBe("Summit · CT · 886 ft");
  });

  test("populated places are not listed", () => {
    expect(
      searchPlaces(ix, { query: "middletown", limit: 10, center: [0, 0], year: null }).total,
    ).toBe(0);
  });

  test("a category query lists the class", () => {
    expect(categoryOf(t, "Rest Areas")).not.toBeNull();
    const a = searchPlaces(ix, { query: "airports", limit: 10, center: [-72.5, 41.5], year: null });
    expect(a.category).toBe("Airport");
    expect(a.hits.map((h) => h.label)).toEqual(["Chester Airport"]);
  });

  test("a year's map keeps modern POIs off and historic sites until listed", () => {
    const at = (q: string, year: number | null) =>
      searchPlaces(ix, { query: q, limit: 10, center: [-72.5, 41.5], year }).hits.map(
        (h) => h.label,
      );
    expect(at("airport", 1992)).toEqual([]);
    expect(at("airport", 2021)).toEqual(["Chester Airport"]);
    expect(at("historic sites", 1990)).toEqual(["Gillette Castle"]);
    expect(at("historic sites", null)).toHaveLength(2);
    expect(at("pocotopaug", 1992)).toEqual(["Lake Pocotopaug"]);
    expect(shownIn(t, find("Gillette Castle"), 1985)).toBe(false);
  });

  test("along a route: only near it, in route order, with the mile", () => {
    // A line due north along -72.6 from 41.2 to 41.9.
    const line: [number, number][] = [
      [-72.6, 41.2],
      [-72.6, 41.9],
    ];
    const along = alongRoute(line);
    const a = searchPlaces(ix, {
      query: "rest area",
      limit: 10,
      center: [0, 0],
      year: null,
      along,
      alongMiles: 5,
    });
    expect(a.hits.map((h) => h.label)).toEqual(["Hilltop Rest Area"]);
    expect(a.hits[0]?.detail).toMatch(/^mile 35 · on route · Rest area · CT/);
    const parks = searchPlaces(ix, {
      query: "park",
      limit: 10,
      center: [0, 0],
      year: null,
      along,
      alongMiles: 1,
    });
    expect(parks.total).toBe(0);
  });

  test("ids read back", () => {
    expect(rowOf(t, placeId(3))).toBe(3);
    expect(rowOf(t, "city:Denver|CO")).toBeNull();
    expect(rowOf(t, placeId(999))).toBeNull();
  });
});

describe("POIs", () => {
  test("in a box, by kind and year", () => {
    const box = [-73, 41, -72, 42] as const;
    const all = poisInBox(ix, box, new Set(["parks", "airports", "historic", "restAreas"]), null);
    expect(all.map((p) => p[3]).sort()).toEqual([
      "Chester Airport",
      "Gillette Castle",
      "Hadlyme Ferry Historic District",
      "Hammonasset Beach State Park",
      "Hilltop Rest Area",
    ]);
    const old = poisInBox(ix, box, new Set(["parks", "airports", "historic"]), 1990);
    expect(old.map((p) => p[3])).toEqual(["Gillette Castle"]);
    expect(poisInBox(ix, box, new Set(), null)).toEqual([]);
    // Over the limit: an even sample, every k-th.
    expect(
      poisInBox(ix, box, new Set(["parks", "airports", "historic", "restAreas"]), null, 2),
    ).toHaveLength(2);
  });
});

describe("cards", () => {
  test("a named place finds its populated place", () => {
    const i = cardRow(ix, { lon: -72.66, lat: 41.55, name: "Middletown", year: null });
    expect(i).toBe(find("Middletown"));
    const c = cardOf(t, i ?? 0);
    expect(c).toMatchObject({
      kind: "Populated place",
      where: "Middlesex County, CT",
      population: 47648,
      elevationFt: 49,
    });
  });

  test("What's Here? takes the nearest feature within 1.5 km, else none", () => {
    expect(cardRow(ix, { lon: -72.731, lat: 41.531, year: null })).toBe(find("Higby Mountain"));
    expect(cardRow(ix, { lon: -71, lat: 40, year: null })).toBeNull();
  });

  test("a historic site's card", () => {
    const c = cardOf(t, find("Gillette Castle"));
    expect(c).toMatchObject({ listed: 1986, landmark: true, elevationFt: null });
  });

  test("county labels", () => {
    expect(countyLabel("CT", "Middlesex")).toBe("Middlesex County");
    expect(countyLabel("LA", "Orleans")).toBe("Orleans Parish");
    expect(countyLabel("AK", "Denali")).toBe("Denali");
    expect(countyLabel("VA", "Richmond city")).toBe("Richmond city");
  });
});

describe("profile", () => {
  test("samples every half mile and labels gaps and the highest summit", () => {
    const line: [number, number][] = [
      [-72.45, 41.75],
      [-72.45, 41.85],
    ];
    const route = alongRoute(line);
    if (!route) throw new Error("no route");
    const p = profileOf(ix, route, line, (_lon, lat) => (lat - 41.75) * 1000);
    expect(p.samples.length).toBe(Math.ceil(route.miles / 0.5) + 1);
    expect(p.samples[0]).toEqual([0, 0]);
    expect(p.low).toBe(0);
    expect(p.high).toBe(100);
    expect(p.labels.map((l) => [l.name, l.kind, l.ft])).toEqual([["Bolton Notch", "pass", 656]]);
  });
});

describe("parks", () => {
  const deflate = (b: Uint8Array) => new Uint8Array(deflateRawSync(b));

  function buildParksTable(rows: readonly ParkRow[]) {
    const encoded = encodeParks(rows, deflate);
    const hdr = readParksHeader(encoded);
    return decodeParksBody(new Uint8Array(inflateRawSync(encoded.subarray(hdr.bodyOffset))));
  }

  test("parksShownIn follows the 1996 Streets vintage", () => {
    expect(parksShownIn(null)).toBe(true);
    expect(parksShownIn(1996)).toBe(true);
    expect(parksShownIn(2024)).toBe(true);
    expect(parksShownIn(1995)).toBe(false);
    expect(parksShownIn(1980)).toBe(false);
  });

  test("parksInBox filters by year and local tier, keeps holes grouped, and respects pointLimit", () => {
    const parks = buildParksTable([
      {
        name: "National Park",
        state: "CA",
        tier: 0,
        rings: [
          { hole: false, lon: [-119.6, -119.4, -119.4, -119.6], lat: [37.7, 37.7, 37.9, 37.9] },
          {
            hole: true,
            lon: [-119.55, -119.45, -119.45, -119.55],
            lat: [37.75, 37.75, 37.85, 37.85],
          },
        ],
      },
      {
        name: "Town Green",
        state: "CT",
        tier: 1,
        rings: [{ lon: [-72.66, -72.64, -72.64, -72.66], lat: [41.54, 41.54, 41.56, 41.56] }],
      },
    ]);

    const wideBox: [number, number, number, number] = [-125, 35, -70, 45];
    expect(parksInBox(parks, wideBox, 1995, true).parks).toBe(0);

    const nationalOnly = parksInBox(parks, wideBox, 2024, false);
    expect(nationalOnly.parks).toBe(1);
    expect(nationalOnly.truncated).toBe(false);
    expect(nationalOnly.starts).toEqual([0, 4, 8]);
    expect(nationalOnly.polyStarts).toEqual([0, 2]);
    expect(nationalOnly.xy).toHaveLength(16);

    const both = parksInBox(parks, wideBox, null, true);
    expect(both.parks).toBe(2);
    expect(both.truncated).toBe(false);
    expect(both.polyStarts).toEqual([0, 2, 3]);

    // pointLimit stops before adding the local park while preserving the higher-priority national park.
    const capped = parksInBox(parks, wideBox, null, true, 8);
    expect(capped.parks).toBe(1);
    expect(capped.truncated).toBe(true);
    expect(capped.starts).toEqual([0, 4, 8]);
    expect(PARKS_POINT_LIMIT).toBe(40_000);
  });

  test("parkAt uses even-odd ray-cast (respecting holes) and prefers named + smallest bbox area", () => {
    const parks = buildParksTable([
      {
        name: "",
        state: "CA",
        tier: 0,
        rings: [{ lon: [-120, -119, -119, -120], lat: [37, 37, 38, 38] }],
      },
      {
        name: "Big Preserve",
        state: "CA",
        tier: 0,
        rings: [
          { hole: false, lon: [-119.9, -119.1, -119.1, -119.9], lat: [37.1, 37.1, 37.9, 37.9] },
          { hole: true, lon: [-119.6, -119.4, -119.4, -119.6], lat: [37.4, 37.4, 37.6, 37.6] },
        ],
      },
      {
        name: "Pocket Grove",
        state: "CA",
        tier: 1,
        rings: [{ lon: [-119.8, -119.7, -119.7, -119.8], lat: [37.2, 37.2, 37.3, 37.3] }],
      },
    ]);

    const needHit = (hit: number | null): number => {
      if (hit === null) throw new Error("expected a park hit");
      return hit;
    };
    expect(parkAt(parks, -121, 37.5)).toBeNull();
    // Point inside unnamed wrapper only:
    const unnamedHit = needHit(parkAt(parks, -119.95, 37.05));
    expect(parkCardOf(parks, unnamedHit).name).toBe("Park");
    // Point inside Big Preserve hole -> falls back to unnamed outer polygon:
    const inHole = needHit(parkAt(parks, -119.5, 37.5));
    expect(parkCardOf(parks, inHole).name).toBe("Park");
    // Inside Pocket Grove (overlaps Big Preserve & unnamed wrapper) -> smallest named wins:
    const groveHit = needHit(parkAt(parks, -119.75, 37.25));
    expect(parkCardOf(parks, groveHit)).toEqual({
      name: "Pocket Grove",
      kind: "Park",
      where: "CA",
      elevationFt: null,
      population: null,
      listed: null,
      landmark: false,
      lon: -119.75,
      lat: 37.25,
    });
    // National-only excludes tier 1 Pocket Grove -> falls back to Big Preserve:
    const nationalHit = needHit(parkAt(parks, -119.75, 37.25, false));
    expect(parkCardOf(parks, nationalHit).name).toBe("Big Preserve");
  });
});
