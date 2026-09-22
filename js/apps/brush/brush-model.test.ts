import { test, expect } from "bun:test";
import { toolLabel, pathLabel, TOOLS, SIZES, TOOL_KEYS } from "./brush-model.ts";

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
  // Every single-key shortcut points at a real tool.
  for (const id of Object.values(TOOL_KEYS)) {
    expect(TOOLS.some((t) => t.id === id)).toBe(true);
  }
  // Sizes ascend.
  const sizes = SIZES.map((s) => s.size);
  expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
});
