import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import type { Step } from "./itinerary.ts";
import { readFileSync } from "node:fs";
import {
  buildNetwork,
  haversineMeters,
  NE_BRIDGE_METERS,
  NE_JOIN_METERS,
  NE_LINK_METERS,
} from "./network.ts";
import { planRoute, type PlanData } from "./route-plan.ts";
import { routingRoads, type RoutingFile } from "./router.ts";
import { DEFAULT_TRIP } from "./trip.ts";
import { hitStep, routeLine, stepBoxes, stepTarget } from "./route-hit.ts";

function step(kind: Step["kind"], path: [number, number][]): Step {
  return { kind, heading: "E", legMeters: 1, totalMeters: 0, clock: 0, path };
}

// Screen = lon * 10, -lat * 10 (north up), as the map's projection is monotone.
const project = (lon: number, lat: number): [number, number] => [lon * 10, -lat * 10];

const steps: Step[] = [
  step("depart", [
    [0, 0],
    [10, 0],
  ]),
  step("state", [[5, 0]]),
  step("turn", [
    [10, 0],
    [10, 10],
  ]),
  step("arrive", [[10, 10]]),
];

test("the driving step under the pointer, within the tolerance", () => {
  const boxes = stepBoxes(steps);
  expect(hitStep(boxes, project, 50, 4, 6)).toBe(0);
  expect(hitStep(boxes, project, 104, -50, 6)).toBe(2);
  // Too far from either line.
  expect(hitStep(boxes, project, 50, 20, 6)).toBeNull();
  // Point rows are never hit, even standing on them.
  expect(hitStep(boxes, project, 50, 0, 6)).toBe(0);
});

test("the nearer of two lines wins", () => {
  const boxes = stepBoxes(steps);
  // Near the corner, a little closer to the turn's line (x = 100).
  expect(hitStep(boxes, project, 99, -3, 6)).toBe(2);
  expect(hitStep(boxes, project, 97, -1, 6)).toBe(0);
});

test("the zoom target: a padded extent for a line, the point for a point row", () => {
  expect(stepTarget(requiredFixtureValue(steps[0], "expected steps[0]"))).toEqual({
    lon: 5,
    lat: 0,
    extent: [0, -0.05, 10, 0.05],
  });
  expect(stepTarget(requiredFixtureValue(steps[1], "expected steps[1]"))).toEqual({
    lon: 5,
    lat: 0,
  });
  // A tiny stretch is padded out to at least 0.1° a side.
  const tiny = step("continue", [
    [1, 1],
    [1.01, 1],
  ]);
  const t = requiredFixtureValue(stepTarget(tiny), "expected stepTarget(tiny)");
  expect(
    requiredFixtureValue(t.extent, "expected t.extent")[2] -
      requiredFixtureValue(t.extent, "expected t.extent")[0],
  ).toBeCloseTo(0.1, 6);
  expect(stepTarget(step("continue", []))).toBeNull();
});

test("the route line is the driving rows' paths; a point row behind them adds nothing", () => {
  // A state line the depart row already crossed is listed after it: joining
  // its point into the line would draw a stroke back to it and on again.
  const line = routeLine([
    step("depart", [
      [0, 0],
      [10, 0],
    ]),
    step("state", [[5, 0]]),
    step("turn", [
      [10, 0],
      [10, 10],
    ]),
    step("arrive", [[10, 10]]),
  ]);
  expect(line).toEqual([
    [0, 0],
    [10, 0],
    [10, 0],
    [10, 10],
  ]);
});

test("real cross-country routes draw no stroke longer than the longest road segment", () => {
  // The Great Salt Lake bug: SF → Denver → Chicago drew two straight strokes
  // across the lake (Wyoming back to the Nevada line and on again).
  const dir = new URL("./", import.meta.url);
  const file = JSON.parse(readFileSync(new URL("us-routing.json", dir), "utf8")) as RoutingFile;
  const us = JSON.parse(readFileSync(new URL("us.json", dir), "utf8")) as {
    states: PlanData["states"];
    towns: PlanData["cities"];
  };
  const net = buildNetwork(routingRoads(file), {
    joinMeters: NE_JOIN_METERS,
    bridgeMeters: NE_BRIDGE_METERS,
    linkMeters: NE_LINK_METERS,
  });
  const trips: [number, number][][] = [
    [
      [-122.4194, 37.7749],
      [-104.9903, 39.7392],
      [-87.6298, 41.8781],
    ],
    [
      [-122.3321, 47.6062],
      [-80.1918, 25.7617],
    ],
    [
      [-74.006, 40.7128],
      [-118.2437, 34.0522],
    ],
  ];
  for (const t of trips) {
    const r = planRoute(
      net,
      { states: us.states, cities: us.towns },
      {
        edition: "base",
        stops: t.map(([lon, lat], i) => ({ lon, lat, label: `S${String(i)}` })),
        options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
        trip: DEFAULT_TRIP,
        roundTrip: false,
        departDate: Date.UTC(2026, 5, 1),
      },
    );
    expect(r.failedLeg).toBeUndefined();
    const line = routeLine(r.itinerary.steps);
    let worst = 0;
    for (let k = 1; k < line.length; k++) {
      const [a, b] = [
        requiredFixtureValue(line[k - 1], "expected line[k - 1]"),
        requiredFixtureValue(line[k], "expected line[k]"),
      ];
      worst = Math.max(worst, haversineMeters(a[0], a[1], b[0], b[1]));
    }
    // Natural Earth's longest straight stretch on these routes is ~54 km.
    expect(worst).toBeLessThan(80_000);
  }
});
