import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  bestCityMatch,
  buildRoadGraph,
  findRoute,
  haversine,
  matchCities,
  nearestGraphNode,
  worldX,
  worldY,
} from "./store.ts";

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

describe("road routing graph", () => {
  // A simple 3-segment path: (0,0) -> (1,0) -> (1,1), plus a disconnected
  // spur (5,5) -> (6,5) that should never be reachable from the main path.
  const ROADS = [
    {
      pts: [
        [0, 0],
        [1, 0],
        [1, 1],
      ] as [number, number][],
    },
    {
      pts: [
        [5, 5],
        [6, 5],
      ] as [number, number][],
    },
  ];

  test("buildRoadGraph merges shared vertices into one node", () => {
    const g = buildRoadGraph(ROADS);
    // 5 distinct rounded vertices across both features.
    expect(g.nodes.size).toBe(5);
  });

  test("nearestGraphNode finds the closest vertex", () => {
    const g = buildRoadGraph(ROADS);
    const k = nearestGraphNode(g, 0.01, 0.01);
    expect(
      g.nodes.get(requiredFixtureValue(k, "nearestGraphNode finds the closest vertex requires k")),
    ).toMatchObject({ lon: 0, lat: 0 });
  });

  test("nearestGraphNode returns null for an empty graph", () => {
    const g = buildRoadGraph([]);
    expect(nearestGraphNode(g, 0, 0)).toBeNull();
  });

  test("findRoute finds a path along connected segments", () => {
    const g = buildRoadGraph(ROADS);
    const start = requiredFixtureValue(
      nearestGraphNode(g, 0, 0),
      "findRoute finds a path along connected segments requires nearestGraphNode(g, 0, 0)",
    );
    const goal = requiredFixtureValue(
      nearestGraphNode(g, 1, 1),
      "findRoute finds a path along connected segments requires nearestGraphNode(g, 1, 1)",
    );
    const res = findRoute(g, start, goal);
    expect(res).not.toBeNull();
    expect(
      requiredFixtureValue(res, "findRoute finds a path along connected segments requires res")
        .coords[0],
    ).toEqual([0, 0]);
    expect(
      requiredFixtureValue(res, "findRoute finds a path along connected segments requires res")
        .coords[
        requiredFixtureValue(res, "findRoute finds a path along connected segments requires res")
          .coords.length - 1
      ],
    ).toEqual([1, 1]);
    // 1 degree lon (~54mi at this projection's implied latitude via
    // haversine) + 1 degree lat, roughly 138mi total for this synthetic grid.
    expect(
      requiredFixtureValue(res, "findRoute finds a path along connected segments requires res")
        .miles,
    ).toBeGreaterThan(0);
  });

  test("findRoute returns null when start and goal are disconnected", () => {
    const g = buildRoadGraph(ROADS);
    const start = requiredFixtureValue(
      nearestGraphNode(g, 0, 0),
      "findRoute returns null when start and goal are disconnected requires nearestGraphNode(g, 0, 0)",
    );
    const goal = requiredFixtureValue(
      nearestGraphNode(g, 5, 5),
      "findRoute returns null when start and goal are disconnected requires nearestGraphNode(g, 5, 5)",
    );
    expect(findRoute(g, start, goal)).toBeNull();
  });

  test("findRoute returns a zero-length route from a node to itself", () => {
    const g = buildRoadGraph(ROADS);
    const start = requiredFixtureValue(
      nearestGraphNode(g, 0, 0),
      "findRoute returns a zero-length route from a node to itself requires nearestGraphNode(g, 0, 0)",
    );
    const res = findRoute(g, start, start);
    expect(res).not.toBeNull();
    expect(
      requiredFixtureValue(
        res,
        "findRoute returns a zero-length route from a node to itself requires res",
      ).miles,
    ).toBe(0);
  });
});
