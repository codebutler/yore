import { expect, test } from "bun:test";
import { DEFAULT_SETTINGS, normalizeSettings, snapStep } from "./settings.ts";

test("normalizeSettings defaults, rounds and clamps", () => {
  expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
  expect(normalizeSettings({ gridSize: "abc", showGrid: "yes" })).toEqual(DEFAULT_SETTINGS);
  expect(normalizeSettings({ gridSize: 7.6, showGrid: false, snapToGrid: false, x: 1 })).toEqual({
    gridSize: 8,
    showGrid: false,
    snapToGrid: false,
  });
  expect(normalizeSettings({ gridSize: 0 }).gridSize).toBe(2);
  expect(normalizeSettings({ gridSize: 999 }).gridSize).toBe(50);
});

test("snapStep is the grid when snapping, else one pixel", () => {
  expect(snapStep(DEFAULT_SETTINGS)).toBe(10);
  expect(snapStep({ ...DEFAULT_SETTINGS, snapToGrid: false })).toBe(1);
});
