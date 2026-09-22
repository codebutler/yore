import { expect, test } from "bun:test";
import { plainClone, plainEqual } from "./plain-equal.ts";

test("plain values compare structurally", () => {
  expect(plainEqual(1, 1)).toBe(true);
  expect(plainEqual(Number.NaN, Number.NaN)).toBe(true);
  expect(plainEqual(0, -0)).toBe(false);
  expect(plainEqual("a", "b")).toBe(false);
  expect(plainEqual({ unit: "px", value: 4 }, { unit: "px", value: 4 })).toBe(true);
  expect(plainEqual({ unit: "px", value: 4 }, { unit: "px", value: 5 })).toBe(false);
  expect(plainEqual([1, { a: [2] }], [1, { a: [2] }])).toBe(true);
  expect(plainEqual([1, 2], [1, 2, 3])).toBe(false);
  expect(plainEqual([1], { 0: 1 })).toBe(false);
  expect(plainEqual(null, {})).toBe(false);
});

test("undefined properties count as absent", () => {
  expect(plainEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
  expect(plainEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
  expect(plainEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  expect(plainEqual({ a: 1, b: 2 }, { a: 1 })).toBe(false);
  expect(plainEqual({ a: undefined }, { b: undefined })).toBe(true);
});

test("a clone is equal but does not follow later mutation", () => {
  const layout = { width: { unit: "px", value: 300 }, tracks: [1, 2] };
  const kept = plainClone(layout);
  expect(plainEqual(kept, layout)).toBe(true);
  layout.width.value = 400;
  layout.tracks.push(3);
  expect(plainEqual(kept, layout)).toBe(false);
  expect(kept).toEqual({ width: { unit: "px", value: 300 }, tracks: [1, 2] });
});
