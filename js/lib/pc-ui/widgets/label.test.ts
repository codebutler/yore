import { test, expect } from "bun:test";
import { Label } from "./label.tsx";
import type { LabelVariant, LabelSize } from "./label.tsx";

// Spec-output tests: Label is a Text (<span>) with a variant→style + size→style
// map. Assert tag, the representative variant/size matrix, token-only colors,
// and child/prop forwarding. Visual rendering is the spec-page baseline.

test("Label → span, default variant/size, children forward", () => {
  const t = Label({ children: "Hi" });
  expect(t.tag).toBe("span");
  expect(t.children).toBe("Hi");
  // v1 body baseline: VT323 / 14px / fg-at-0.9 / line-height normal.
  expect(t.style).toMatchObject({
    color: "rgb(var(--c-fg) / 0.9)",
    fontSize: "14px",
    fontFamily: '"VT323", monospace',
    lineHeight: "normal",
  });
});

test("heading is 18px at fg/0.95 (v1 sizes, not weight); variant font-size wins over size axis", () => {
  const t = Label({ variant: "heading", size: "sm", children: "Title" });
  // The heading variant pins 18px, overriding the sm (12px) size baseline.
  expect(t.style).toMatchObject({ fontSize: "18px", color: "rgb(var(--c-fg) / 0.95)" });
});

test("muted dims the fg to 0.55 (v1)", () => {
  expect(Label({ variant: "muted" }).style!.color).toBe("rgb(var(--c-fg) / 0.55)");
});

test("code uses the VT323 monospace family at fg/0.9", () => {
  const s = Label({ variant: "code" }).style!;
  expect(s.fontFamily).toBe('"VT323", monospace');
  expect(s.color).toBe("rgb(var(--c-fg) / 0.9)");
});

test("link is accent/0.95 + statically underlined (v1)", () => {
  const s = Label({ variant: "link" }).style!;
  expect(s.color).toBe("rgb(var(--c-accent) / 0.95)");
  expect(s.cursor).toBe("var(--cursor-pointer)");
  expect(s.textDecoration).toBe("underline");
});

test("error uses the destructive --c-alert red token (no hardcoded palette)", () => {
  expect(Label({ variant: "error" }).style!.color).toBe("rgb(var(--c-alert))");
});

test("value is 18px + tabular numerals (v1)", () => {
  const s = Label({ variant: "value" }).style!;
  expect(s.fontSize).toBe("18px");
  expect(s.fontVariantNumeric).toBe("tabular-nums");
});

test("caption is uppercase + dim", () => {
  const s = Label({ variant: "caption" }).style!;
  expect(s.textTransform).toBe("uppercase");
  expect(s.color).toBe("rgb(var(--c-fg) / 0.55)");
});

test("every variant × size produces a token-only color (no hex literals)", () => {
  const variants: LabelVariant[] = [
    "default", "muted", "caption", "heading", "code", "link", "value", "error",
  ];
  const sizes: LabelSize[] = ["sm", "md", "lg"];
  for (const variant of variants) {
    for (const size of sizes) {
      const s = Label({ variant, size }).style!;
      expect(typeof s.fontSize).toBe("string");
      const color = s.color as string | undefined;
      if (color) expect(color).not.toMatch(/#[0-9a-f]/i);
    }
  }
});

test("call-site style wins over the variant/size base", () => {
  const t = Label({ variant: "heading", style: { fontSize: "9px", padding: "2px" } });
  // props.style is spread last, so it overrides even the variant's pinned 18px.
  expect(t.style!.fontSize).toBe("9px");
  expect(t.style!.padding).toBe("2px");
});

test("title + class pass through to the Text spec", () => {
  const t = Label({ title: "tip", class: "x" });
  expect(t.attrs).toMatchObject({ title: "tip" });
  expect(t.class).toBe("x");
});
