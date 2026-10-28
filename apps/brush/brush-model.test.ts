import { test, expect } from "bun:test";
import { toolLabel, toolStepLabel, pathLabel, TOOLS, SIZES } from "./brush-model.ts";

test("toolLabel maps known tools and falls back", () => {
  expect(toolLabel("pencil")).toBe("Pencil");
  expect(toolLabel("ellipse")).toBe("Ellipse");
  expect(toolLabel("bogus")).toBe("Brush");
});

test("pathLabel strips folder + extension", () => {
  expect(pathLabel("/Home/Documents/Brush/Sketch.png")).toBe("Sketch");
  expect(pathLabel("/Home/no-ext")).toBe("no-ext");
  expect(pathLabel(null)).toBe("Brush");
  expect(pathLabel("")).toBe("Brush");
});

test("catalogs are internally consistent", () => {
  expect(TOOLS).toHaveLength(8);
  // Every tool has its own single-letter shortcut.
  const keys = TOOLS.map((t) => t.shortcut.toLowerCase());
  expect(new Set(keys).size).toBe(TOOLS.length);
  for (const key of keys) expect(key).toMatch(/^[a-z]$/);
  // Sizes ascend.
  const sizes = SIZES.map((s) => s.size);
  expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
});

test("toolStepLabel names a history step after the tool, with its icon", () => {
  expect(toolStepLabel("pencil")).toEqual({ label: "Pencil stroke", icon: "pencil-hn" });
  expect(toolStepLabel("eraser").label).toBe("Eraser stroke");
  expect(toolStepLabel("fill")).toEqual({ label: "Fill", icon: "fill-half" });
  expect(toolStepLabel("rect").label).toBe("Rectangle");
  expect(toolStepLabel("bogus")).toEqual({ label: "Brush" });
});
