// Pins the label recipe — the 8-variant typography matrix (v2 catalog),
// pixel-matched to v1's base.css body typography + per-variant inline looks. No
// baseStyle (the widget layers the shared font baseline + size axis). Token-only
// colors; error→--c-alert (the destructive red token).
import { test, expect } from "bun:test";
import { labelRecipe } from "./label.ts";

test("default variant is the v1 body fg at 0.9 (defaultProps)", () => {
  expect(labelRecipe()).toEqual({ color: "rgb(var(--c-fg) / 0.9)" });
});

test("muted dims fg to 0.55 (v1)", () => {
  expect(labelRecipe({ variant: "muted" }).color).toBe("rgb(var(--c-fg) / 0.55)");
});

test("caption is 11px uppercase + dim with wide tracking", () => {
  const c = labelRecipe({ variant: "caption" });
  expect(c.fontSize).toBe("11px");
  expect(c.color).toBe("rgb(var(--c-fg) / 0.55)");
  expect(c.textTransform).toBe("uppercase");
  expect(c.letterSpacing).toBe("0.06em");
});

test("heading is 18px at fg/0.95 (v1 uses size, not weight)", () => {
  const h = labelRecipe({ variant: "heading" });
  expect(h.fontSize).toBe("18px");
  expect(h.color).toBe("rgb(var(--c-fg) / 0.95)");
});

test("code uses the VT323 monospace family at fg/0.9", () => {
  const c = labelRecipe({ variant: "code" });
  expect(c.fontFamily).toBe('"VT323", monospace');
  expect(c.color).toBe("rgb(var(--c-fg) / 0.9)");
});

test("link is accent/0.95 + statically underlined (v1)", () => {
  const l = labelRecipe({ variant: "link" });
  expect(l.color).toBe("rgb(var(--c-accent) / 0.95)");
  expect(l.textDecoration).toBe("underline");
});

test("value is 18px + tabular numerals at fg/0.95", () => {
  const v = labelRecipe({ variant: "value" });
  expect(v.fontSize).toBe("18px");
  expect(v.fontVariantNumeric).toBe("tabular-nums");
  expect(v.color).toBe("rgb(var(--c-fg) / 0.95)");
});

test("error routes through the destructive --c-alert red token", () => {
  expect(labelRecipe({ variant: "error" }).color).toBe("rgb(var(--c-alert))");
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
