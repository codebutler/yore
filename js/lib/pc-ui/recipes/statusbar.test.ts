// Pins the statusbar recipe — v1 cb-statusbar tokens, default/compact density
// (size axis), token-only colors, no dark-mode override.
import { test, expect } from "bun:test";
import { statusbarRecipe } from "./statusbar.ts";

test("default density = base (26px, VT323, accent-tinted, token colors)", () => {
  const s = statusbarRecipe(); // defaultProps → size:"default"
  expect(s).toMatchObject({
    display: "flex",
    alignItems: "center",
    minHeight: "26px",
    borderTop: "1px solid rgb(var(--c-accent) / 0.3)",
    padding: "4px 10px",
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
    color: "rgb(var(--c-fg) / 0.5)",
    background: "rgb(var(--c-accent) / 0.06)",
    whiteSpace: "nowrap",
  });
  // Flex children + links carry their own ellipsis/link styling.
  expect(s["& > *"]).toMatchObject({ minWidth: 0, textOverflow: "ellipsis" });
  expect(s["& a"]).toMatchObject({ textDecoration: "underline" });
});

test("compact density trims height/padding/font", () => {
  const s = statusbarRecipe({ size: "compact" });
  expect(s.minHeight).toBe("20px");
  expect(s.padding).toBe("2px 8px");
  expect(s.fontSize).toBe("12px");
});

test("no @media dark override; colors are token-only (no hex)", () => {
  const s = statusbarRecipe({ size: "compact" });
  const json = JSON.stringify(s);
  expect(json).not.toMatch(/prefers-color-scheme/);
  expect(json).not.toMatch(/#[0-9a-f]{3,}/i);
});
