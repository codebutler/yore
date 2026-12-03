import { expect, test } from "bun:test";
import { addressSections } from "./europe-ranges.ts";

test("overlapping runs preserve vertex order, parity and unnumbered gaps", () => {
  const sections = addressSections(
    [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
      [4, 0],
      [5, 0],
    ],
    [
      { first: 1, last: 4, side: "L", from: 19, to: 1, place: "A", zip: "1234" },
      { first: 2, last: 3, side: "R", from: 4, to: 10, place: "B", zip: "1235" },
      { first: 1, last: 99, side: "L", from: 200, to: 210, place: "C", zip: "1236" },
    ],
  );
  expect(sections.map((s) => s.points)).toEqual([
    [
      [0, 0],
      [1, 0],
    ],
    [
      [1, 0],
      [2, 0],
    ],
    [
      [2, 0],
      [3, 0],
    ],
    [
      [3, 0],
      [4, 0],
    ],
    [
      [4, 0],
      [5, 0],
    ],
  ]);
  expect(sections.map((s) => s.ranges.map((r) => [r.side, r.from, r.to, r.imputed]))).toEqual([
    [],
    [["L", 19, 13, true]],
    [
      ["L", 13, 7, true],
      ["R", 4, 10, false],
    ],
    [["L", 7, 1, true]],
    [],
  ]);
});
