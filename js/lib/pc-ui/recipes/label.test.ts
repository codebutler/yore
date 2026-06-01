// Pins the label recipe — the 8-variant typography matrix (v2 catalog). No
// baseStyle (the widget layers the size axis). Token-only colors; error→warn.
import { test, expect } from "bun:test";
import { labelRecipe } from "./label.ts";

test("default variant is the plain fg color (defaultProps)", () => {
  expect(labelRecipe()).toEqual({ color: "rgb(var(--c-fg))" });
});

test("muted dims fg via a token alpha", () => {
  expect(labelRecipe({ variant: "muted" }).color).toBe("rgb(var(--c-fg) / 0.6)");
});

test("caption is uppercase + dim", () => {
  const c = labelRecipe({ variant: "caption" });
  expect(c.color).toBe("rgb(var(--c-fg) / 0.55)");
  expect(c.textTransform).toBe("uppercase");
});

test("heading is bold", () => {
  expect(labelRecipe({ variant: "heading" }).fontWeight).toBe("bold");
});

test("code uses a monospace family", () => {
  expect(labelRecipe({ variant: "code" }).fontFamily).toBe("ui-monospace, monospace");
});

test("link is accent + underline-on-hover (nested selector preserved)", () => {
  const l = labelRecipe({ variant: "link" });
  expect(l.color).toBe("rgb(var(--c-accent))");
  expect(l["&:hover"]).toEqual({ textDecoration: "underline" });
});

test("value uses tabular numerals", () => {
  expect(labelRecipe({ variant: "value" }).fontVariantNumeric).toBe("tabular-nums");
});

test("error routes through the warn token (no separate error token)", () => {
  expect(labelRecipe({ variant: "error" }).color).toBe("rgb(var(--c-warn))");
});

test("every variant resolves token-only (no hex)", () => {
  const variants = ["default", "muted", "caption", "heading", "code", "link", "value", "error"];
  for (const variant of variants) {
    const s = labelRecipe({ variant });
    for (const [, v] of Object.entries(s)) {
      if (typeof v === "string") expect(v).not.toMatch(/#[0-9a-f]{3,}/i);
    }
  }
});
