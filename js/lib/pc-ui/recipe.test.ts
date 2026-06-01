// Carried from branch claude/jolly-sagan-aH8AO
// (js/lib/pc-ui-recipes/define-recipe.test.js): the `defineStyleConfig`
// resolver tests, retargeted at the ported `defineRecipe`.
import { test, expect } from "bun:test";
import { defineRecipe } from "./recipe.ts";

test("resolver returns baseStyle when no props passed", () => {
  const r = defineRecipe({ baseStyle: { color: "red", fontSize: 14 } });
  expect(r({})).toEqual({ color: "red", fontSize: 14 });
});

test("variant merges over baseStyle", () => {
  const r = defineRecipe({
    baseStyle: { color: "red", fontSize: 14 },
    variants: {
      big: { fontSize: 24, fontWeight: 600 },
    },
  });
  expect(r({ variant: "big" })).toEqual({
    color: "red", // from base
    fontSize: 24, // overridden by variant
    fontWeight: 600, // added by variant
  });
});

test("size merges after variant", () => {
  const r = defineRecipe({
    baseStyle: { padding: 4 },
    variants: { primary: { background: "blue" } },
    sizes: { lg: { padding: 16, fontSize: 18 } },
  });
  expect(r({ variant: "primary", size: "lg" })).toEqual({
    padding: 16, // size overrides base
    background: "blue", // variant
    fontSize: 18, // size
  });
});

test("defaultProps fill in when caller omits a prop", () => {
  const r = defineRecipe({
    baseStyle: { color: "red" },
    variants: { big: { fontSize: 24 } },
    defaultProps: { variant: "big" },
  });
  expect(r({})).toEqual({ color: "red", fontSize: 24 });
  expect(r()).toEqual({ color: "red", fontSize: 24 });
});

test("explicit undefined from the caller wins over defaultProps", () => {
  // JS spread semantics: { ...defaults, ...{ variant: undefined } } yields
  // { variant: undefined }. The caller's intent (clearing the variant)
  // beats the default — matches widely-recognized React-prop conventions.
  const r = defineRecipe({
    baseStyle: { color: "red" },
    variants: { big: { fontSize: 24 } },
    defaultProps: { variant: "big" },
  });
  expect(r({ variant: undefined })).toEqual({ color: "red" });
});

test("state branches (&:hover etc.) are preserved in the merged output", () => {
  // Canvas walks `&:hover` / `&.is-active` keys at paint time. The
  // resolver must NOT flatten or strip them.
  const r = defineRecipe({
    baseStyle: {
      background: "rgb(0 0 0 / 0.1)",
      "&:hover": { background: "rgb(0 0 0 / 0.2)" },
    },
    variants: {
      primary: {
        background: "rgb(0 0 255 / 0.2)",
        "&:hover": { background: "rgb(0 0 255 / 0.4)" },
        "&.is-active": { background: "rgb(0 0 255 / 0.6)" },
      },
    },
  });
  const out = r({ variant: "primary" });
  expect(out.background).toBe("rgb(0 0 255 / 0.2)");
  expect(out["&:hover"]).toEqual({ background: "rgb(0 0 255 / 0.4)" });
  expect(out["&.is-active"]).toEqual({ background: "rgb(0 0 255 / 0.6)" });
});
