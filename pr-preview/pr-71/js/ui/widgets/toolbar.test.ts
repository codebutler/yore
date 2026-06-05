import { test, expect } from "bun:test";
import { Toolbar } from "./toolbar.tsx";

// Spec-output tests: Toolbar is an emotion-styled <div> (role=toolbar,
// data-toolbar hook, no cb-*/pcui-* tag/class) composing the toolbar recipe.
// Assert tag/role/hook, the base strip style, variant chrome, density (size
// axis), token-only colors, children forward, and call-site override.

test("Toolbar → div, role=toolbar + [data-toolbar], base strip style, children forward", () => {
  const t = Toolbar({ children: "buttons" });
  expect(t.kind).toBe("div");
  expect(t.attrs).toMatchObject({ role: "toolbar", "data-toolbar": "" });
  expect(t.style).toMatchObject({
    display: "flex",
    alignItems: "center",
    minHeight: "30px",
    gap: "4px",
    padding: "4px 6px",
    borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
    background: "rgb(var(--c-accent) / 0.04)",
    overflow: "hidden",
  });
  expect(t.children).toBe("buttons");
});

test("floating variant is a bordered raised palette (token-only)", () => {
  const s = Toolbar({ variant: "floating" }).style;
  if (s === undefined) throw new Error("Toolbar must produce a style object");
  expect(s.position).toBe("absolute");
  expect(s.border).toBe("1px solid rgb(var(--c-accent) / 0.45)");
  expect(s.background).toBe("var(--bg-window)");
  expect(s.boxShadow).toBe("2px 2px 0 rgb(var(--c-accent) / 0.2)");
});

test("card variant drops the chrome line + background", () => {
  const s = Toolbar({ variant: "card" }).style;
  if (s === undefined) throw new Error("Toolbar must produce a style object");
  expect(s.borderBottom).toBe("none");
  expect(s.background).toBe("transparent");
});

test("compact density (size axis) trims height/padding/gap", () => {
  const s = Toolbar({ density: "compact" }).style;
  if (s === undefined) throw new Error("Toolbar must produce a style object");
  expect(s.minHeight).toBe("22px");
  expect(s.padding).toBe("2px 4px");
  expect(s.gap).toBe("2px");
});

test("call-site style wins over the recipe base", () => {
  const t = Toolbar({ style: { minHeight: "40px", overflow: "auto", overflowX: "auto" } });
  const s = t.style;
  if (s === undefined) throw new Error("Toolbar must produce a style object");
  expect(s.minHeight).toBe("40px");
  expect(s.overflow).toBe("auto");
  expect(s.overflowX).toBe("auto");
});

test("no class (emotion-only); colors token-only (no hex)", () => {
  const t = Toolbar({ variant: "floating", children: "x" });
  expect(t.class).toBeUndefined();
  const json = JSON.stringify(t.style);
  expect(json).not.toMatch(/#[0-9a-f]{3,}/i);
});

test("every variant × density resolves a token-only style (no hex)", () => {
  const variants = ["default", "floating", "card"] as const;
  const densities = ["default", "compact"] as const;
  for (const variant of variants) {
    for (const density of densities) {
      const s = Toolbar({ variant, density }).style;
      if (s === undefined) throw new Error("Toolbar must produce a style object");
      expect(typeof s.display).toBe("string");
      for (const [, v] of Object.entries(s)) {
        if (typeof v === "string") expect(v).not.toMatch(/#[0-9a-f]{3,}/i);
      }
    }
  }
});
