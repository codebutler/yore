import { expect, test } from "bun:test";
import {
  boxesOverlap,
  isMapFrame,
  isMapOverlay,
  isMapShift,
  isMapZoom,
  type MapStep,
} from "./map-frame.ts";
import { INKS } from "./map-inks.ts";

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

test("a city label's plate and outline are theme tokens, not a fixed white", () => {
  const step: Extract<MapStep, { op: "cities" }> = {
    op: "cities",
    cities: [[10, 10, false, "Denver"]],
    budget: 10,
    plate: "plate",
    plateBorder: "plateBorder",
  };
  expect(isMapFrame({ seq: 1, steps: [step] })).toBe(true);
  const plate = INKS[step.plate];
  const border = INKS[step.plateBorder];
  expect(plate.isTheme && plate.token).toBe("window");
  expect(plate.opacity).toBe(1);
  expect(border.isTheme && border.token).toBe("foreground");
  expect(border.opacity).toBe(0.25);
});

test("an overlay is told apart from a frame and a shift", () => {
  expect(isMapOverlay({ overlay: [] })).toBe(true);
  expect(isMapFrame({ overlay: [] })).toBe(false);
  expect(isMapShift({ overlay: [] })).toBe(false);
  expect(isMapOverlay({ seq: 1, steps: [] })).toBe(false);
});

test("a map zoom preview is told apart from frames, shifts and overlays", () => {
  const z = { seq: 4, scale: 20, origin: [100, -50], scaleBar: { px: 42, label: "5 mi" } };
  expect(isMapZoom(z)).toBe(true);
  expect(isMapFrame(z)).toBe(false);
  expect(isMapShift(z)).toBe(false);
  expect(isMapOverlay(z)).toBe(false);
  expect(isMapZoom({ seq: 4, offset: [1, 2] })).toBe(false);
});
