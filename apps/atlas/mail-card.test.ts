import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { cardRibbonItems } from "./mail-card.ts";
import type { DirectionsMail } from "./share-out.ts";

const letter: DirectionsMail = {
  title: "Directions: A town → B town → C town",
  summary: ["1", "2", "3"],
  stops: ["A town", "B town", "C town"],
  steps: [
    { text: "one", miles: 40, total: 0 },
    { text: "two", miles: 60, total: 40 },
    { text: "three", miles: 100, total: 100 },
  ],
  legs: [2, 1],
  link: "atlas:route?from=A&via=B&to=C",
};

test("the thumbnail puts each stop where its leg starts, the last at the end", () => {
  const items = cardRibbonItems(letter, 240);
  const stops = items.filter((i) => i.kind === "stop");
  expect(stops.map((s) => [s.letter, s.miles])).toEqual([
    ["A", 0],
    ["B", 100],
    ["C", 200],
  ]);
  expect(requiredFixtureValue(stops[0], "stops[0]").y).toBeLessThan(
    requiredFixtureValue(stops[1], "stops[1]").y,
  );
  expect(requiredFixtureValue(stops[1], "stops[1]").y).toBeLessThan(
    requiredFixtureValue(stops[2], "stops[2]").y,
  );
  // Ticks are left out where a mark is already near (step 1 sits on A, step 3 on B).
  const ticks = items.filter((i) => i.kind === "town");
  expect(ticks.map((t) => t.miles)).toEqual([40]);
  for (const i of items) expect(Number.isFinite(i.y)).toBe(true);
});

test("a trip with no numbered steps puts the last stop at the summary's miles", () => {
  // Denver → Cheyenne on one highway: the depart row is the "A" line, so the
  // letter carries no numbered step at all.
  const items = cardRibbonItems(
    {
      title: "Directions: Denver, CO → Cheyenne, WY",
      summary: ["1,103 mi · 1 h 35 m est.", "Arrive Tue 9:34 AM · 1 day", "4.3 gal"],
      stops: ["Denver, CO", "Cheyenne, WY"],
      steps: [],
      legs: [0],
      link: "atlas:route?from=Denver&to=Cheyenne",
    },
    240,
  );
  const stops = items.filter((i) => i.kind === "stop");
  expect(stops.map((s) => [s.letter, s.miles])).toEqual([
    ["A", 0],
    ["B", 1103],
  ]);
  expect(requiredFixtureValue(stops[0], "stops[0]").y).toBeLessThan(
    requiredFixtureValue(stops[1], "stops[1]").y,
  );
});
