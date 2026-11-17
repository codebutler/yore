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
  expect(stops[0]!.y).toBeLessThan(stops[1]!.y);
  expect(stops[1]!.y).toBeLessThan(stops[2]!.y);
  // Ticks are left out where a mark is already near (step 1 sits on A, step 3 on B).
  const ticks = items.filter((i) => i.kind === "town");
  expect(ticks.map((t) => t.miles)).toEqual([40]);
  for (const i of items) expect(Number.isFinite(i.y)).toBe(true);
});
