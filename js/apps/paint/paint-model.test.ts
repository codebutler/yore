import { test, expect } from "bun:test";
import { toolLabel, pathLabel, clampDim, TOOLS, SIZES, TOOL_KEYS } from "./paint-model.ts";

test("toolLabel maps known tools and falls back", () => {
  expect(toolLabel("pencil")).toBe("Pencil");
  expect(toolLabel("ellipse")).toBe("Ellipse");
  expect(toolLabel("bogus")).toBe("Paint");
});

test("pathLabel strips folder + extension", () => {
  expect(pathLabel("/Home/Documents/Paint/Sketch.png")).toBe("Sketch");
  expect(pathLabel("/Home/no-ext")).toBe("no-ext");
  expect(pathLabel(null)).toBe("Paint");
  expect(pathLabel("")).toBe("Paint");
});

test("clampDim clamps to [8, 4000] and rounds", () => {
  expect(clampDim(0)).toBe(8);
  expect(clampDim(4)).toBe(8);
  expect(clampDim(500.6)).toBe(501);
  expect(clampDim(99999)).toBe(4000);
});

test("catalogs are internally consistent", () => {
  expect(TOOLS).toHaveLength(8);
  // Every single-key shortcut points at a real tool.
  for (const id of Object.values(TOOL_KEYS)) {
    expect(TOOLS.some((t) => t.id === id)).toBe(true);
  }
  // Sizes ascend.
  const sizes = SIZES.map((s) => s.size);
  expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
});
