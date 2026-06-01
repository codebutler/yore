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
  expect(t.style).toMatchObject({ color: "rgb(var(--c-fg))", fontSize: "14px" });
});

test("heading is bold and larger at lg", () => {
  const t = Label({ variant: "heading", size: "lg", children: "Title" });
  expect(t.style).toMatchObject({ fontWeight: "bold", fontSize: "18px" });
});

test("muted dims the fg via a token alpha", () => {
  expect(Label({ variant: "muted" }).style!.color).toBe("rgb(var(--c-fg) / 0.6)");
});

test("code uses a monospace family", () => {
  expect(Label({ variant: "code" }).style!.fontFamily).toBe("ui-monospace, monospace");
});

test("link is accent-colored with underline on hover (nested selector)", () => {
  const s = Label({ variant: "link" }).style!;
  expect(s.color).toBe("rgb(var(--c-accent))");
  expect(s.cursor).toBe("var(--cursor-pointer)");
  expect(s["&:hover"]).toMatchObject({ textDecoration: "underline" });
});

test("error uses the warn token (no hardcoded palette)", () => {
  expect(Label({ variant: "error" }).style!.color).toBe("rgb(var(--c-warn))");
});

test("value uses tabular numerals", () => {
  expect(Label({ variant: "value" }).style!.fontVariantNumeric).toBe("tabular-nums");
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
  const t = Label({ variant: "heading", style: { fontWeight: "normal", padding: "2px" } });
  expect(t.style!.fontWeight).toBe("normal");
  expect(t.style!.padding).toBe("2px");
});

test("title + class pass through to the Text spec", () => {
  const t = Label({ title: "tip", class: "x" });
  expect(t.attrs).toMatchObject({ title: "tip" });
  expect(t.class).toBe("x");
});
