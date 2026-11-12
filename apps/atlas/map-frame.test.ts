import { expect, test } from "bun:test";
import { boxesOverlap, isMapFrame } from "./map-frame.ts";

test("label boxes overlap only when they share area", () => {
  expect(boxesOverlap([0, 0, 10, 10], [5, 5, 10, 10])).toBe(true);
  expect(boxesOverlap([0, 0, 10, 10], [10, 0, 10, 10])).toBe(false);
  expect(boxesOverlap([0, 0, 10, 10], [0, 11, 10, 10])).toBe(false);
});

test("a map frame is a list of steps", () => {
  expect(isMapFrame({ seq: 1, steps: [{ op: "fill", ink: "water" }] })).toBe(true);
  expect(isMapFrame({ steps: 1 })).toBe(false);
  expect(isMapFrame([{ steps: [] }])).toBe(false);
});
