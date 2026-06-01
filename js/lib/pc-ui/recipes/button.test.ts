// Pins the carried button recipe (claude/jolly-sagan-aH8AO) — exact
// base style + the subtle/primary variants with their &:hover / &:active
// / &.is-active state branches.
import { test, expect } from "bun:test";
import { buttonRecipe } from "./button.ts";

test("base style: VT323, token colors, hover/active branches", () => {
  expect(buttonRecipe()).toEqual({
    fontFamily: '"VT323", monospace',
    fontSize: 18,
    padding: "8px 0",
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    background: "var(--bg-button)",
    color: "rgb(var(--c-fg) / 0.9)",
    cursor: "var(--cursor-pointer)",
    textAlign: "center",
    userSelect: "none",
    "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
    "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
  });
});

test("subtle variant overrides background + adds is-active branch", () => {
  const out = buttonRecipe({ variant: "subtle" });
  expect(out.background).toBe("rgb(var(--c-accent) / 0.07)");
  expect(out.fontWeight).toBe("600");
  expect(out["&:hover"]).toEqual({ background: "rgb(var(--c-accent) / 0.16)" });
  expect(out["&.is-active"]).toEqual({
    background: "rgb(var(--c-accent) / 0.28)",
    color: "rgb(var(--c-fg) / 1)",
  });
  // Base keys not touched by the variant survive the merge.
  expect(out.fontFamily).toBe('"VT323", monospace');
  expect(out["&:active"]).toEqual({ background: "rgb(var(--c-accent) / 0.18)" });
});

test("primary variant overrides background + hover, keeps base active", () => {
  const out = buttonRecipe({ variant: "primary" });
  expect(out.background).toBe("rgb(var(--c-accent) / 0.18)");
  expect(out.fontWeight).toBe("600");
  expect(out["&:hover"]).toEqual({ background: "rgb(var(--c-accent) / 0.28)" });
  expect(out["&:active"]).toEqual({ background: "rgb(var(--c-accent) / 0.18)" });
});
