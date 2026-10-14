import { expect, test } from "bun:test";
import {
  DEFAULT_SETTINGS,
  TESTS_ON_SAVE_KEY,
  normalizeSettings,
  parseTestsOnSave,
  snapStep,
  testsOnSave,
  withTestsOnSave,
} from "./settings.ts";

test("normalizeSettings defaults, rounds and clamps", () => {
  expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
  expect(normalizeSettings({ gridSize: "abc", showGrid: "yes" })).toEqual(DEFAULT_SETTINGS);
  expect(normalizeSettings({ gridSize: 7.6, showGrid: false, snapToGrid: false, x: 1 })).toEqual({
    gridSize: 8,
    showGrid: false,
    showBindings: false,
    snapToGrid: false,
    page: { orientation: "portrait", margin: "normal" },
    showNewProjectDialog: true,
    formatOnSave: false,
  });
  expect(normalizeSettings({ gridSize: 0 }).gridSize).toBe(2);
  expect(normalizeSettings({ gridSize: 999 }).gridSize).toBe(50);
});

test("snapStep is the grid when snapping, else one pixel", () => {
  expect(snapStep(DEFAULT_SETTINGS)).toBe(10);
  expect(snapStep({ ...DEFAULT_SETTINGS, snapToGrid: false })).toBe(1);
});

test("Print Setup keeps known choices and defaults the rest", () => {
  expect(normalizeSettings({ page: { orientation: "landscape", margin: "none" } }).page).toEqual({
    orientation: "landscape",
    margin: "none",
  });
  expect(normalizeSettings({ page: { orientation: "sideways", margin: 3 } }).page).toEqual({
    orientation: "portrait",
    margin: "normal",
  });
});

test("the New Project dialog shows at startup unless turned off", () => {
  expect(normalizeSettings(null).showNewProjectDialog).toBe(true);
  expect(normalizeSettings({ showNewProjectDialog: false }).showNewProjectDialog).toBe(false);
  expect(normalizeSettings({ showNewProjectDialog: "no" }).showNewProjectDialog).toBe(true);
});

test("Format on Save is off unless turned on", () => {
  expect(DEFAULT_SETTINGS.formatOnSave).toBe(false);
  expect(normalizeSettings({ formatOnSave: true }).formatOnSave).toBe(true);
  expect(normalizeSettings({ formatOnSave: "yes" }).formatOnSave).toBe(false);
});

test("tests-on-save is a per-project record: inode → boolean, off by default", () => {
  expect(TESTS_ON_SAVE_KEY).toBe("yore.wrench.testsOnSave");
  expect(testsOnSave(parseTestsOnSave(null), "i_1")).toBe(false);
  const on = withTestsOnSave(parseTestsOnSave("{}"), "i_1", true);
  expect(testsOnSave(on, "i_1")).toBe(true);
  expect(testsOnSave(on, "i_2")).toBe(false);
  expect(parseTestsOnSave(JSON.stringify(withTestsOnSave(on, "i_1", false)))).toEqual({});
  // Anything that is not a record of booleans reads as nothing on.
  expect(parseTestsOnSave('{"i_1": "yes"}')).toEqual({});
  expect(parseTestsOnSave("not json")).toEqual({});
});
