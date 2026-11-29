import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { MAX_LINK, parseAtlasLink, routeLink } from "./links.ts";
import { MAX_STOPS, MAX_STRING } from "./trip-file.ts";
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
  expect(parseAtlasLink(requiredFixtureValue(routeLink(s), "routeLink(s)"))).toEqual({
    kind: "route",
    stops: s,
  });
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

test("caps: link length, stop count, query length", () => {
  expect(parseAtlasLink(`atlas:find?q=${"a".repeat(MAX_LINK)}`)).toBeNull();
  expect(parseAtlasLink(`atlas:route?from=A&to=${"b".repeat(MAX_STRING + 1)}`)).toBeNull();
  expect(parseAtlasLink(`atlas:find?q=${"a".repeat(MAX_STRING + 1)}`)).toBeNull();
  expect(parseAtlasLink(`atlas:find?q=${"a".repeat(MAX_STRING)}`)).not.toBeNull();
  const vias = (n: number) =>
    Array.from({ length: n }, (_, i) => `via=${String(i % 10)}`).join("&");
  // MAX_STOPS stops in all (from + vias + to) is allowed; one more is not.
  expect(parseAtlasLink(`atlas:route?from=A&${vias(MAX_STOPS - 2)}&to=B`)).not.toBeNull();
  expect(parseAtlasLink(`atlas:route?from=A&${vias(MAX_STOPS - 1)}&to=B`)).toBeNull();
});

test("+ and %20 are both a space; a repeated from/to/q keeps the first", () => {
  expect(parseAtlasLink("atlas:find?q=Fort+Collins")).toEqual({
    kind: "find",
    query: "Fort Collins",
  });
  expect(parseAtlasLink("atlas:find?q=Fort%20Collins")).toEqual({
    kind: "find",
    query: "Fort Collins",
  });
  expect(parseAtlasLink("atlas:find?q=One&q=Two")).toEqual({ kind: "find", query: "One" });
  expect(parseAtlasLink("atlas:route?from=A&from=Z&to=B&to=Y")).toEqual({
    kind: "route",
    stops: [
      { kind: "place", query: "A" },
      { kind: "place", query: "B" },
    ],
  });
});

test("routeLink needs two stops and a link that parses back", () => {
  expect(routeLink([])).toBeNull();
  expect(routeLink([{ kind: "place", query: "A" }])).toBeNull();
  expect(
    routeLink([
      { kind: "place", query: "A" },
      { kind: "place", query: "x".repeat(MAX_STRING + 1) },
    ]),
  ).toBeNull();
  // A point reads back with 5-decimal precision, labelled by its coordinates.
  const link = routeLink([
    { kind: "point", lon: -104.123456789, lat: 39.1, label: "Home" },
    { kind: "place", query: "B" },
  ]);
  expect(parseAtlasLink(requiredFixtureValue(link, "link"))).toEqual({
    kind: "route",
    stops: [
      { kind: "point", lon: -104.12346, lat: 39.1, label: "39.1, -104.12346" },
      { kind: "place", query: "B" },
    ],
  });
});
