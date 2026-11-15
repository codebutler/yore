import { expect, test } from "bun:test";
import { persistedPins } from "./map-canvas.ts";

test("persisted pins retain valid records, empty labels, metadata, and input order", () => {
  const first = { lon: -75, lat: 40, label: "", metadata: { color: "red" } };
  const second = { lon: 10, lat: 20, label: "Second", hidden: false };
  const input = [first, second];
  const pins = persistedPins(input);
  expect(pins).toEqual(input);
  expect(pins?.at(0)).toBe(first);
  expect(pins?.at(1)).toBe(second);
  expect(first.metadata).toEqual({ color: "red" });
});

test("malformed persisted records cannot reach the worker's typed label field", () => {
  const good = { lon: 1, lat: 2, label: "Good" };
  const raw: unknown = JSON.parse(
    '[null,3,{},[1,2],{"lon":"1","lat":2,"label":"bad"},{"lon":1,"lat":"2","label":"bad"},{"lon":1,"lat":2},{"lon":1,"lat":2,"label":9}]',
  );
  if (!Array.isArray(raw)) throw new Error("fixture requires an array");
  const entries: unknown[] = raw;
  expect(persistedPins([...entries, good])).toEqual([good]);
  expect(persistedPins([...entries, good])?.at(0)).toBe(good);
});

test("a non-array does not replace current pins; an empty array clears them", () => {
  for (const value of [null, false, 3, "pins", { pins: [] }])
    expect(persistedPins(value)).toBeUndefined();
  expect(persistedPins([])).toEqual([]);
});

test("coordinate admission retains the existing numeric policy", () => {
  const pin = { lon: Infinity, lat: -Infinity, label: "Number coordinates" };
  expect(persistedPins([pin])?.at(0)).toBe(pin);
});
