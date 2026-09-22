import { test, expect } from "bun:test";
import { pathLabel, stripSlideNav, truncate, TOOLS, PAINT_TOOLS } from "./slide-model.ts";

test("pathLabel returns basename, falls back to Slide", () => {
  expect(pathLabel("/Home/Documents/Slide/My Deck")).toBe("My Deck");
  expect(pathLabel("/Home/x.slide")).toBe("x.slide");
  expect(pathLabel(null)).toBe("Slide");
  expect(pathLabel("")).toBe("Slide");
});

test("stripSlideNav normalizes current so navigation isn't an undo step", () => {
  const a = '{"version":2,"current":0,"cards":[]}';
  const b = '{"version":2,"current":3,"cards":[]}';
  expect(stripSlideNav(a)).toBe(stripSlideNav(b));
  // Real content differences survive.
  const c = '{"version":2,"current":3,"cards":[1]}';
  expect(stripSlideNav(b)).not.toBe(stripSlideNav(c));
});

test("truncate collapses whitespace and clips with an ellipsis", () => {
  expect(truncate("  hello   world ", 30)).toBe("hello world");
  expect(truncate("abcdefghij", 5)).toBe("abcd…");
  expect(truncate(12345, 3)).toBe("12…");
});

test("tool catalogs have unique glyphs across the one tool palette", () => {
  // TOOLS and PAINT_TOOLS render in the same ToolPalette (plus Insert
  // Clipart), so a glyph may not repeat anywhere in it.
  const glyphs = [...TOOLS, ...PAINT_TOOLS].map((t) => t.glyph).concat("images");
  expect(new Set(glyphs).size).toBe(glyphs.length);
});
