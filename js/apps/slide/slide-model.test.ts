import { test, expect } from "bun:test";
import {
  pathLabel,
  slideObjectName,
  slideObjectsName,
  stripSlideNav,
  truncate,
  TOOLS,
  PAINT_TOOLS,
} from "./slide-model.ts";
import { newStack, parseStack, resizeStack, serializeStack } from "./model.ts";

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

test("resizeStack changes only the size; objects keep their coordinates", () => {
  const stack = newStack();
  const card = stack.cards[0];
  card.objects.push({ id: "t", kind: "text", x: 600, y: 380, w: 30, h: 15, content: "x" });
  expect(resizeStack(stack, 640, 400)).toBe(false);
  expect(resizeStack(stack, 320.4, 240)).toBe(true);
  expect([stack.width, stack.height]).toEqual([320, 240]);
  expect(card.objects[0]).toMatchObject({ x: 600, y: 380, w: 30, h: 15 });
  expect(resizeStack(stack, 0, 240)).toBe(false);
  // The stored size round-trips through a save.
  expect(parseStack(serializeStack(stack))).toMatchObject({
    width: 320,
    height: 240,
  });
});

test("history step names for card objects", () => {
  expect(slideObjectName({ kind: "button", label: "Next" })).toBe("Button “Next”");
  expect(slideObjectName({ kind: "button", label: "" })).toBe("Button");
  expect(slideObjectName({ kind: "button", label: "Button" })).toBe("Button");
  expect(slideObjectName({ kind: "shape" })).toBe("Shape");
  expect(slideObjectName({ kind: "mystery" })).toBe("Object");
  expect(slideObjectsName([{ kind: "text" }])).toBe("Text");
  expect(slideObjectsName([{ kind: "text" }, { kind: "image" }])).toBe("2 objects");
});
