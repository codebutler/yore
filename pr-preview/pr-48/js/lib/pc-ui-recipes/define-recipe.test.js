// @ts-nocheck
import { test, expect } from "bun:test";
import { defineStyleConfig } from "./define-recipe.js";

test("resolver returns baseStyle when no props passed", () => {
  const r = defineStyleConfig({ baseStyle: { color: "red", fontSize: 14 } });
  expect(r({})).toEqual({ color: "red", fontSize: 14 });
});

test("variant merges over baseStyle", () => {
  const r = defineStyleConfig({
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
  const r = defineStyleConfig({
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
  const r = defineStyleConfig({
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
  const r = defineStyleConfig({
    baseStyle: { color: "red" },
    variants: { big: { fontSize: 24 } },
    defaultProps: { variant: "big" },
  });
  expect(r({ variant: undefined })).toEqual({ color: "red" });
});

test("state branches (&:hover etc.) are preserved in the merged output", () => {
  // Canvas walks `&:hover` / `&.is-active` keys at paint time. The
  // resolver must NOT flatten or strip them.
  const r = defineStyleConfig({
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

test("compoundVariants apply when ALL matching props match", () => {
  const r = defineStyleConfig({
    baseStyle: { color: "black" },
    variants: { primary: { background: "blue" } },
    sizes: { lg: { padding: 16 } },
    compoundVariants: [{ variant: "primary", size: "lg", css: { fontWeight: 700 } }],
  });
  // Both match → compound applies
  expect(r({ variant: "primary", size: "lg" })).toMatchObject({ fontWeight: 700 });
  // Only one matches → compound does not apply
  expect(r({ variant: "primary", size: "sm" }).fontWeight).toBeUndefined();
});

test("resolver does not mutate the recipe definition between calls", () => {
  const base = { color: "red" };
  const variant = { color: "blue", border: "1px solid red" };
  const r = defineStyleConfig({ baseStyle: base, variants: { v: variant } });
  const a = r({ variant: "v" });
  const b = r({ variant: "v" });
  a.color = "purple"; // mutate result A
  expect(b.color).toBe("blue"); // result B unaffected
  expect(base.color).toBe("red"); // original baseStyle unaffected
  expect(variant.color).toBe("blue"); // original variant unaffected
});

test("nested objects deep-merge (border keeps base color when variant only sets width)", () => {
  // This is intentional: it's the same machinery that lets variants
  // partially override `&:hover`'s background while keeping the rest of
  // base's hover style. Side effect for structural props like `border`:
  // the resolver merges field-by-field rather than wholesale-replacing.
  // Recipe authors who want full replacement can write the full object.
  const r = defineStyleConfig({
    baseStyle: { border: { width: 1, color: "red" } },
    variants: { v: { border: { width: 2 } } },
  });
  expect(r({ variant: "v" }).border).toEqual({ width: 2, color: "red" });
});

test("&:hover state branches partial-merge between base and variant", () => {
  // The reason deep-merge is the right call: variants typically tweak
  // ONE thing in a state branch (e.g., only bg on hover) without
  // restating every other hover property.
  const r = defineStyleConfig({
    baseStyle: {
      "&:hover": { background: "red", color: "white", padding: 4 },
    },
    variants: {
      v: { "&:hover": { background: "blue" } },
    },
  });
  expect(r({ variant: "v" })["&:hover"]).toEqual({
    background: "blue",
    color: "white",
    padding: 4,
  });
});
