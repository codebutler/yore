import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import type { Itinerary, Step } from "./itinerary.ts";
import { FLAG } from "./map-frame.ts";
import { hitMarker, pointLabel, rowIdAt, stopMarkers, viaInsertIndex } from "./map-marks.ts";
import type { Stop } from "./stops.ts";

function step(kind: Step["kind"], path: [number, number][]): Step {
  return { kind, heading: "E", legMeters: 0, totalMeters: 0, clock: 0, path };
}
const plan = (steps: Step[], roundTrip = false): Itinerary => ({
  steps,
  passes: [],
  meters: 0,
  seconds: 0,
  days: 1,
  states: [],
  gallons: 0,
  fuelCost: 0,
  ...(roundTrip ? { roundTrip } : {}),
});

/** A → B over two days (an overnight restart in the middle) → C. */
const twoDays = plan([
  step("depart", [
    [0, 0],
    [1, 0],
  ]),
  step("overnight", [[1, 0]]),
  step("depart", [
    [1, 0],
    [2, 0],
  ]),
  step("stop", [[2, 0]]),
  step("depart", [
    [2, 0],
    [3, 0],
  ]),
  step("arrive", [[3, 0]]),
]);

test("one flag per stop row, none at an overnight restart", () => {
  const m = stopMarkers(twoDays);
  expect(m.map((x) => x.letter)).toEqual(["A", "B", "C"]);
  expect(m.map((x) => x.tone)).toEqual(["start", "mid", "end"]);
  expect(m.map((x) => [x.lon, x.lat])).toEqual([
    [0, 0],
    [2, 0],
    [3, 0],
  ]);
  expect(m.map((x) => x.step)).toEqual([0, 3, 5]);
  expect(m.map((x) => x.row)).toEqual([0, 1, 2]);
});

test("a round trip's return is A again and stands for the start's row", () => {
  const round = plan(
    [
      step("depart", [
        [0, 0],
        [1, 0],
      ]),
      step("stop", [[1, 0]]),
      step("depart", [
        [1, 0],
        [0, 0],
      ]),
      step("arrive", [[0, 0]]),
    ],
    true,
  );
  const m = stopMarkers(round);
  expect(m.map((x) => x.letter)).toEqual(["A", "B", "A"]);
  expect(m.map((x) => x.row)).toEqual([0, 1, 0]);
  expect(requiredFixtureValue(m.at(-1), "expected m.at(-1)").tone).toBe("end");
});

const ident = (lon: number, lat: number): [number, number] => [lon, lat];

test("a press takes a flag by its head or its foot, within 10 px", () => {
  const m = stopMarkers(twoDays).map((x) => ({ ...x, lon: x.lon * 100, lat: 100 }));
  // A's foot at (0, 100), its head centre at (8, 100 - 24 + 6.5).
  expect(hitMarker(m, ident, 3, 104)).toBe(0);
  expect(hitMarker(m, ident, FLAG.width / 2, 100 - FLAG.pole + FLAG.height / 2)).toBe(0);
  expect(hitMarker(m, ident, 200, 100)).toBe(1);
  expect(hitMarker(m, ident, 50, 100)).toBe(null);
  expect(hitMarker(m, ident, 0, 115)).toBe(null);
});

const row = (id: string, resolved: boolean): Stop => ({
  id,
  source: { kind: "place", query: resolved ? id : "" },
  resolved: resolved ? { lon: 0, lat: 0, label: id } : null,
  candidates: [],
});

test("a flag's row skips the rows with no place", () => {
  const rows = [row("a", true), row("empty", false), row("b", true), row("c", true)];
  expect(rowIdAt(rows, 0)).toBe("a");
  expect(rowIdAt(rows, 1)).toBe("b");
  expect(rowIdAt(rows, 2)).toBe("c");
  expect(rowIdAt(rows, 3)).toBe(null);
});

test("a via stop goes before the stop that ends the dragged stretch", () => {
  const rows = [row("a", true), row("empty", false), row("b", true), row("c", true)];
  const m = stopMarkers(twoDays);
  // The first day's drive and the second's both end at B (row index 2).
  expect(viaInsertIndex(rows, m, 0)).toBe(2);
  expect(viaInsertIndex(rows, m, 2)).toBe(2);
  // B → C ends at C.
  expect(viaInsertIndex(rows, m, 4)).toBe(3);
});

test("a via stop on a round trip's way home goes at the end", () => {
  const round = plan(
    [
      step("depart", [
        [0, 0],
        [1, 0],
      ]),
      step("stop", [[1, 0]]),
      step("depart", [
        [1, 0],
        [0, 0],
      ]),
      step("arrive", [[0, 0]]),
    ],
    true,
  );
  const rows = [row("a", true), row("b", true)];
  const m = stopMarkers(round);
  expect(viaInsertIndex(rows, m, 0)).toBe(1);
  expect(viaInsertIndex(rows, m, 2)).toBe(2);
});

test("a point is named by its road near its town, never the bare road when a town exists", () => {
  expect(pointLabel({ road: "US-160", town: "Durango, CO" }, 0, 0)).toBe("US-160 near Durango, CO");
  expect(pointLabel({ town: "Pueblo, CO" }, 0, 0)).toBe("near Pueblo, CO");
  // Only with no town at all (an empty town list) is the road alone the name.
  expect(pointLabel({ road: "I-25" }, 0, 0)).toBe("I-25");
  expect(pointLabel({}, -104.82, 38.83)).toBe("38.83° N 104.82° W");
});
