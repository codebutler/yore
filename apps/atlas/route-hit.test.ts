import { expect, test } from "bun:test";
import type { Step } from "./itinerary.ts";
import { hitStep, stepBoxes, stepTarget } from "./route-hit.ts";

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
  expect(stepTarget(steps[0]!)).toEqual({ lon: 5, lat: 0, extent: [0, -0.05, 10, 0.05] });
  expect(stepTarget(steps[1]!)).toEqual({ lon: 5, lat: 0 });
  // A tiny stretch is padded out to at least 0.1° a side.
  const tiny = step("continue", [
    [1, 1],
    [1.01, 1],
  ]);
  const t = stepTarget(tiny)!;
  expect(t.extent![2] - t.extent![0]).toBeCloseTo(0.1, 6);
  expect(stepTarget(step("continue", []))).toBeNull();
});
