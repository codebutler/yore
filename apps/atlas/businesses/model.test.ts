import { describe, expect, test } from "bun:test";
import { alongRoute } from "../places/along-route.ts";
import { yearBit, type BusinessRow, type BusinessesMeta } from "./format.ts";
import {
  businessSearch,
  cardOfBusiness,
  categoryOfQuery,
  formatPhone,
  marksInBox,
  nearestBusiness,
  searchBusinesses,
  tilesInBox,
} from "./model.ts";

const row = (over: Partial<BusinessRow>): BusinessRow => ({
  name: "Elm Diner",
  street: "12 Main St",
  city: "Middletown",
  st: "CT",
  zip: "06457",
  phone: "8605550100",
  sic: "581208",
  years: 0b101111,
  lon: -7265000,
  lat: 4155000,
  prec: 0,
  src: 0,
  spc: -1,
  since: "",
  ...over,
});

const meta: BusinessesMeta = {
  tiles: "businesses/tiles.bin",
  states: ["CT", "CA"],
  coverage: { CT: [1995, 1996, 1997, 1998, 2000, 2002], CA: [1995, 1996, 1997, 2000, 2002] },
  headings6: { "581208": "Restaurants" },
  headings4: { "5541": "Gasoline Service Stations", "5251": "Hardware Stores" },
  count: 3,
};

const tiles = new Map([
  [
    0,
    [
      row({}),
      // Gone after 1996, then back in 2000.
      row({ name: "Quarry Hardware", sic: "525104", years: 0b100011, lon: -7264900 }),
      row({
        name: "Shad Service Station",
        sic: "554101",
        years: 0b00100,
        lon: -7266000,
        prec: 2,
        src: 1,
      }),
    ],
  ],
]);

describe("which businesses a year shows", () => {
  const box = [-72.7, 41.5, -72.6, 41.6];
  test("each year its own listings", () => {
    const names = (y: number | null) => marksInBox(tiles, box, y, meta).map((m) => m[3]);
    expect(names(1995)).toEqual(["Elm Diner", "Quarry Hardware"]);
    expect(names(1997)).toEqual(["Elm Diner", "Shad Service Station"]);
    expect(names(1999)).toEqual(["Elm Diner"]);
    expect(names(2001)).toEqual(["Elm Diner", "Quarry Hardware"]);
    expect(names(null)).toEqual([]);
  });
  test("tiles meeting a box", () => {
    expect(
      tilesInBox(
        [{ level: 0, tx: -364, ty: 207, count: 1, offset: 0, length: 1 }],
        [-72.7, 41.5, -72.6, 41.6],
      ),
    ).toEqual([0]);
    expect(
      tilesInBox(
        [{ level: 0, tx: 0, ty: 0, count: 1, offset: 0, length: 1 }],
        [-72.7, 41.5, -72.6, 41.6],
      ),
    ).toEqual([]);
  });
});

describe("Find", () => {
  const at = { center: [-72.65, 41.55] as [number, number], limit: 10 };
  test("by name words, nearest first", () => {
    const a = searchBusinesses(tiles, meta, { query: "quar hard", year: 1995, ...at });
    expect(a.hits.map((h) => h.label)).toEqual(["Quarry Hardware"]);
    expect(a.hits[0]?.detail).toBe("Hardware Stores · Middletown, CT");
  });
  test("a category lists the category; a modern map searches every year", () => {
    expect(categoryOfQuery("gas stations")).not.toBeNull();
    const a = searchBusinesses(tiles, meta, { query: "gas stations", year: null, ...at });
    expect(a.hits.map((h) => h.label)).toEqual(["Shad Service Station"]);
    expect(a.hits[0]?.detail).toContain("1997");
    expect(searchBusinesses(tiles, meta, { query: "gas stations", year: 1995, ...at }).total).toBe(
      0,
    );
  });
  test("along a route, searches across tiles before taking the first hits", () => {
    const route = alongRoute([
      [-72.75, 41.55],
      [-72.55, 41.55],
    ]);
    if (!route) throw new Error("no route");
    const nearStart = row({ name: "West Diner", lon: -7273000, years: yearBit(1995) });
    const nearEnd = row({ name: "East Diner", lon: -7257000 });
    const offRoute = row({ name: "Hill Diner", lat: 4158000 });
    const search = (year: number, miles: number) => {
      const q = businessSearch(
        meta,
        { ...at, limit: 1, query: "restaurants", year },
        { route, miles },
      );
      q.scan(7, [nearEnd, offRoute]);
      q.scan(4, [nearStart]);
      return q.answer();
    };
    expect(search(1995, 1)).toMatchObject({
      total: 2,
      hits: [
        {
          id: "biz:4:0",
          label: "West Diner",
          detail: "mile 1 · on route · Restaurants · Middletown, CT",
        },
      ],
    });
    expect(search(1995, 5).total).toBe(3);
    expect(search(1997, 1)).toMatchObject({ total: 1, hits: [{ label: "East Diner" }] });
    expect(route.mayReach([-72.77, 41.55, -72.76, 41.56], 1)).toBe(true);
    expect(route.mayReach([-73, 42, -72.9, 42.1], 1)).toBe(false);
  });

  test("by SIC heading", () => {
    expect(
      searchBusinesses(tiles, meta, { query: "restaurants", year: 1995, ...at }).hits[0]?.label,
    ).toBe("Elm Diner");
  });
});

describe("cards", () => {
  test("What's Here? finds the business at the point a year shows", () => {
    expect(nearestBusiness(tiles, meta, -72.6491, 41.55, 1995)).toEqual({ tile: 0, row: 1 });
    // Not listed in 1997: the diner next door is what's there.
    expect(nearestBusiness(tiles, meta, -72.6494, 41.55, 1997)).toEqual({ tile: 0, row: 0 });
    expect(nearestBusiness(tiles, meta, -72.5, 41.55, 1995)).toBeNull();
  });
  test("the facts", () => {
    const c = cardOfBusiness(row({ years: 0b100011, sic: "525104", since: "06/1991" }), meta);
    expect(c).toMatchObject({
      heading: "Hardware Stores",
      phone: "(860) 555-0100",
      listed: "Listed 1995–1996, 2000",
      placed: "Placed by address on the 1992 street map",
      since: "Listed since 06/1991",
      gap: "1999 has no listings for CT",
    });
    const ca = cardOfBusiness(row({ st: "CA", prec: 2, src: 3 }), meta);
    expect(ca.gap).toBe("1998, 1999 have no listings for CA");
    expect(ca.placed).toBe("Placed by Select Phone 2000, at the ZIP code's centre");
    expect(cardOfBusiness(row({ prec: 0, src: 4 }), meta).placed).toBe(
      "Placed by Business Credit Ratings 2002, at the address",
    );
    expect(cardOfBusiness(row({ prec: 3, src: 1 }), meta).placed).toBe(
      "Placed by its ZIP+4 on the 1999 street map",
    );
    expect(formatPhone("")).toBe("");
  });
});

describe("thinning", () => {
  test("over the limit, marks are kept across the whole box", () => {
    const many = new Map([
      [
        0,
        Array.from({ length: 2000 }, (_, i) =>
          row({
            name: `B${String(i)}`,
            lon: -7270000 + (i % 50) * 200,
            lat: 4150000 + Math.floor(i / 50) * 250,
          }),
        ),
      ],
    ]);
    const box = [-72.7, 41.5, -72.6, 41.6];
    const m = marksInBox(many, box, 1995, meta, 400);
    expect(m).toHaveLength(400);
    const lons = m.map((x) => x[0]);
    expect(Math.min(...lons)).toBeLessThan(-72.69);
    expect(Math.max(...lons)).toBeGreaterThan(-72.61);
  });
});
