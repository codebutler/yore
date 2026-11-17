import { expect, test } from "bun:test";
import { parseAtlasLink, routeLink } from "./links.ts";
import type { StopSource } from "./stops.ts";

test("from/to/via in order", () => {
  expect(parseAtlasLink("atlas:route?from=A&via=B&via=C&to=D")).toEqual({
    kind: "route",
    stops: ["A", "B", "C", "D"].map((query) => ({ kind: "place", query })),
  });
  // Parameter order does not matter; via keeps its own order.
  expect(parseAtlasLink("atlas:route?to=D&via=B&from=A&via=C")).toEqual(
    parseAtlasLink("atlas:route?from=A&via=B&via=C&to=D"),
  );
});

test("lat,lon is a point", () => {
  expect(parseAtlasLink("atlas:route?from=39.74,-104.99&to=Cheyenne")).toEqual({
    kind: "route",
    stops: [
      { kind: "point", lon: -104.99, lat: 39.74, label: "39.74, -104.99" },
      { kind: "place", query: "Cheyenne" },
    ],
  });
  expect(parseAtlasLink("atlas:route?from=39.74%2C%20-104.99&to=X")).toMatchObject({
    stops: [{ kind: "point", lat: 39.74, lon: -104.99 }, { kind: "place" }],
  });
});

test("encoded commas and spaces", () => {
  expect(parseAtlasLink("atlas:route?from=Denver%2C%20CO&to=Cheyenne%2C%20WY")).toEqual({
    kind: "route",
    stops: [
      { kind: "place", query: "Denver, CO" },
      { kind: "place", query: "Cheyenne, WY" },
    ],
  });
});

test("routeLink round-trips", () => {
  const s: StopSource[] = [
    { kind: "place", query: "Denver, CO" },
    { kind: "point", lon: -105.25, lat: 40.5, label: "40.5, -105.25" },
    { kind: "place", query: "St. Louis & Co" },
    { kind: "place", query: "Cheyenne, WY" },
  ];
  expect(parseAtlasLink(routeLink(s))).toEqual({ kind: "route", stops: s });
  expect(routeLink(s)).toContain("via=40.50000%2C-105.25000");
});

test("find query", () => {
  expect(parseAtlasLink("atlas:find?q=Laramie")).toEqual({ kind: "find", query: "Laramie" });
  expect(parseAtlasLink("atlas:find?q=Fort%20Collins%2C%20CO")).toEqual({
    kind: "find",
    query: "Fort Collins, CO",
  });
});

test("malformed is null", () => {
  expect(parseAtlasLink("atlas:route?from=A")).toBeNull();
  expect(parseAtlasLink("atlas:route?to=A")).toBeNull();
  expect(parseAtlasLink("atlas:route?from=&to=B")).toBeNull();
  expect(parseAtlasLink("atlas:route?from=95,0&to=B")).toBeNull();
  expect(parseAtlasLink("atlas:fly?to=A")).toBeNull();
  expect(parseAtlasLink("atlas:")).toBeNull();
  expect(parseAtlasLink("atlas:find")).toBeNull();
  expect(parseAtlasLink("atlas:find?q=")).toBeNull();
  expect(parseAtlasLink("atlas:join?s=1")).toBeNull();
});
