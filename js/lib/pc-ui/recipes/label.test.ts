// Pins the carried label recipe (claude/jolly-sagan-aH8AO) — exact base
// style + display/heading/caption typography variants.
import { test, expect } from "bun:test";
import { labelRecipe } from "./label.ts";

test("base style: block, inherited font, minWidth 0", () => {
  expect(labelRecipe()).toEqual({
    display: "block",
    fontFamily: "inherit",
    minWidth: 0,
  });
});

test("display variant: Bitcount/VT323 stack, right-aligned, token border/bg", () => {
  expect(labelRecipe({ variant: "display" })).toEqual({
    display: "block",
    minWidth: 0,
    fontFamily: '"Bitcount Single Ink", "VT323", monospace',
    fontSize: 26,
    lineHeight: 1.05,
    textAlign: "right",
    padding: "8px 10px",
    border: "1px solid rgb(var(--c-accent) / 0.3)",
    background: "rgb(var(--c-accent) / 0.04)",
    color: "rgb(var(--c-fg) / 0.9)",
    overflow: "hidden",
    whiteSpace: "nowrap",
  });
});

test("heading variant", () => {
  expect(labelRecipe({ variant: "heading" })).toEqual({
    display: "block",
    fontFamily: "inherit",
    minWidth: 0,
    fontSize: 18,
    fontWeight: "600",
    color: "rgb(var(--c-fg) / 1)",
    letterSpacing: "0.04em",
  });
});

test("caption variant", () => {
  expect(labelRecipe({ variant: "caption" })).toEqual({
    display: "block",
    fontFamily: "inherit",
    minWidth: 0,
    fontSize: 12,
    opacity: 0.7,
  });
});
