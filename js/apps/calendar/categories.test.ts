import { test, expect } from "bun:test";
import { CATEGORIES, categoryFor, categoryColor } from "./categories.ts";

test("the fixed palette is the six v1 categories in order", () => {
  expect(CATEGORIES.map((c) => c.key)).toEqual(["work", "personal", "birthday", "holiday", "travel", "other"]);
});

test("categoryFor resolves a known key", () => {
  expect(categoryFor("work").label).toBe("Work");
  expect(categoryFor("birthday").color).toBe("#e26ab5");
});

test("categoryFor falls back to 'other' for an unknown or absent key", () => {
  expect(categoryFor("nonsense").key).toBe("other");
  expect(categoryFor(undefined).key).toBe("other");
});

test("categoryColor returns the key's color (with 'other' fallback)", () => {
  expect(categoryColor("travel")).toBe("#9a5cd1");
  expect(categoryColor("nope")).toBe("#6a7a85");
});
