import { test, expect } from "bun:test";
import { Button } from "./button.tsx";
import type { ButtonVariant, ButtonSize } from "./button.tsx";

// Spec-output tests: Button is a clickable Box (role="button") with a
// variant→style + size→style map. Assert the matrix, onClick passthrough,
// disabled suppression, icon child, and iconOnly geometry. Hover/active/
// focus-visible visuals are the Playwright/spec-page concern.

const VARIANTS: ButtonVariant[] = [
  "default", "primary", "subtle", "ghost", "link", "toolbar", "mini", "iconOnly", "help",
];
const SIZES: ButtonSize[] = ["sm", "md", "lg"];

test("Button → role=button Box, focusable, default variant/size", () => {
  const t = Button({ children: "OK" });
  expect(t.tag).toBe("div");
  expect(t.attrs).toMatchObject({ role: "button", tabIndex: 0 });
  expect(t.style).toMatchObject({ display: "inline-flex", cursor: "var(--cursor-pointer)" });
  expect(t.children).toBe("OK");
});

test("onClick passes through", () => {
  const onClick = () => {};
  expect(Button({ onClick, children: "Go" }).on!.click).toBe(onClick);
});

test("disabled suppresses onClick, sets the disabled style, and untabs", () => {
  const onClick = () => {};
  const t = Button({ onClick, disabled: true, children: "X" });
  expect(t.on?.click).toBeUndefined();
  expect(t.style).toMatchObject({ opacity: 0.45, cursor: "var(--cursor-not-allowed)", pointerEvents: "none" });
  expect(t.attrs!.tabIndex).toBe(-1);
});

test("primary matches .cb-dialog-btn.primary (accent/0.18 fill, own geometry wins over size)", () => {
  const s = Button({ variant: "primary" }).style!;
  expect(s.background).toBe("rgb(var(--c-accent) / 0.18)");
  expect(s.color).toBe("rgb(var(--c-accent) / 0.95)");
  // The variant's geometry overrides the md size axis (15px / 3px 16px / 72px).
  expect(s.fontSize).toBe("15px");
  expect(s.padding).toBe("3px 16px");
  expect(s.minWidth).toBe("72px");
  expect(s["&:hover"]).toMatchObject({ background: "rgb(var(--c-accent) / 0.28)" });
});

test("ghost is transparent until hover", () => {
  const s = Button({ variant: "ghost" }).style!;
  expect(s.background).toBe("transparent");
  expect(s.borderColor).toBe("transparent");
  expect(s["&:hover"]).toMatchObject({ background: "rgb(var(--c-accent) / 0.1)" });
});

test("link renders as an accent inline link", () => {
  const s = Button({ variant: "link" }).style!;
  expect(s.color).toBe("rgb(var(--c-accent))");
  expect(s["&:hover"]).toMatchObject({ textDecoration: "underline" });
});

test("help is a round button", () => {
  const s = Button({ variant: "help" }).style!;
  expect(s.borderRadius).toBe("50%");
  expect(s.aspectRatio).toBe("1 / 1");
});

test("icon prop renders a leading Icon child", () => {
  const t = Button({ icon: "trash", children: "Delete" });
  const kids = t.children as unknown[];
  expect(Array.isArray(kids)).toBe(true);
  const iconChild = kids[0] as { tag: string; style?: { mask?: string } };
  expect(iconChild.tag).toBe("span");
  // Emotion-mask Icon (no px-* class): the glyph is a mask-image URL. "trash"
  // aliases to the hackernoon set (see recipes/icon.ts ALIASES).
  expect(String(iconChild.style!.mask)).toContain("img/icons/hackernoon/regular/trash.svg");
  expect(kids[1]).toBe("Delete");
});

test("iconOnly forces the iconOnly variant + square geometry", () => {
  const t = Button({ iconOnly: true, icon: "close" });
  const s = t.style!;
  expect(s.padding).toBe("4px");
  expect(s.gap).toBe("0");
  // Only the icon, no label.
  const kids = t.children as unknown[];
  expect(kids.length).toBe(1);
});

test("active merges the pressed style inline (no DOM attr dependency)", () => {
  const s = Button({ active: true }).style!;
  expect(s.background).toBe("rgb(var(--c-accent) / 0.18)");
});

test("size maps padding/font-size", () => {
  expect(Button({ size: "sm" }).style!.fontSize).toBe("12px");
  expect(Button({ size: "lg" }).style!.fontSize).toBe("18px");
});

test("call-site style wins over the variant/size base", () => {
  const t = Button({ variant: "primary", style: { background: "transparent", padding: "0" } });
  expect(t.style!.background).toBe("transparent");
  expect(t.style!.padding).toBe("0");
});

test("every variant × size resolves a style with token-only colors (no hex)", () => {
  for (const variant of VARIANTS) {
    for (const size of SIZES) {
      const s = Button({ variant, size }).style!;
      expect(typeof s.display).toBe("string");
      for (const [, v] of Object.entries(s)) {
        if (typeof v === "string") expect(v).not.toMatch(/#[0-9a-f]{3,}/i);
      }
    }
  }
});
