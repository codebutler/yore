import { test, expect } from "bun:test";
import { Button } from "./button.tsx";
import type { ButtonVariant, ButtonSize } from "./button.tsx";
import type { ElementSpec, StyleObject } from "../types.ts";

// Spec-output tests: Button is a clickable Box (role="button") with a
// variant→style + size→style map. Assert the matrix, onClick passthrough,
// disabled suppression, icon child, and iconOnly geometry. Hover/active/
// focus-visible visuals are the Playwright/spec-page concern.

const VARIANTS: ButtonVariant[] = [
  "default", "primary", "subtle", "ghost", "link", "toolbar", "mini", "iconOnly", "help",
];
const SIZES: ButtonSize[] = ["sm", "md", "lg"];

// Button always constructs a StyleObject (see button.tsx — the spread is
// unconditional). ElementSpec.style is typed optional so this guard turns
// a wrong-production assertion into a descriptive throw rather than a silent
// undefined dereference.
function requireStyle(spec: ElementSpec, ctx = "Button"): StyleObject {
  if (spec.style == null) throw new Error(`${ctx}: expected style to be defined`);
  return spec.style;
}

// WidgetTree includes WidgetTree[], but the type alone is too wide for array
// narrowing. After Array.isArray the element type is WidgetTree.
// ElementSpec is the only non-array, non-primitive, non-function member of
// WidgetTree, so checking _pcui === "el" narrows cleanly without casting.
function requireElementSpec(v: unknown, ctx = "child"): ElementSpec {
  if (
    typeof v !== "object" ||
    v === null ||
    Array.isArray(v) ||
    // oxlint-disable-next-line typescript/consistent-type-assertions
    (v as { _pcui?: unknown })._pcui !== "el"
  ) {
    throw new Error(`${ctx}: expected an ElementSpec, got ${String(v)}`);
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return v as ElementSpec; // host-boundary: _pcui discriminant verified above
}

test("Button → role=button Box, focusable, default variant/size", () => {
  const t = Button({ children: "OK" });
  expect(t.kind).toBe("div");
  expect(t.attrs).toMatchObject({ role: "button", tabIndex: 0 });
  expect(t.style).toMatchObject({ display: "inline-flex", cursor: "var(--cursor-pointer)" });
  expect(t.children).toBe("OK");
});

test("onClick passes through", () => {
  const onClick = () => {};
  expect(Button({ onClick, children: "Go" }).on?.click).toBe(onClick);
});

test("disabled suppresses onClick, sets the disabled style, and untabs", () => {
  const onClick = () => {};
  const t = Button({ onClick, disabled: true, children: "X" });
  expect(t.on?.click).toBeUndefined();
  expect(t.style).toMatchObject({ opacity: 0.45, cursor: "var(--cursor-not-allowed)", pointerEvents: "none" });
  expect(t.attrs?.tabIndex).toBe(-1);
});

test("primary matches .cb-dialog-btn.primary (accent/0.18 fill, own geometry wins over size)", () => {
  const s = requireStyle(Button({ variant: "primary" }));
  expect(s.background).toBe("rgb(var(--c-accent) / 0.18)");
  expect(s.color).toBe("rgb(var(--c-accent) / 0.95)");
  // The variant's geometry overrides the md size axis (15px / 3px 16px / 72px).
  expect(s.fontSize).toBe("15px");
  expect(s.padding).toBe("3px 16px");
  expect(s.minWidth).toBe("72px");
  expect(s["&:hover"]).toMatchObject({ background: "rgb(var(--c-accent) / 0.28)" });
});

test("ghost is transparent until hover", () => {
  const s = requireStyle(Button({ variant: "ghost" }));
  expect(s.background).toBe("transparent");
  expect(s.borderColor).toBe("transparent");
  expect(s["&:hover"]).toMatchObject({ background: "rgb(var(--c-accent) / 0.1)" });
});

test("link renders as an accent inline link", () => {
  const s = requireStyle(Button({ variant: "link" }));
  expect(s.color).toBe("rgb(var(--c-accent))");
  expect(s["&:hover"]).toMatchObject({ textDecoration: "underline" });
});

test("help is a round button", () => {
  const s = requireStyle(Button({ variant: "help" }));
  expect(s.borderRadius).toBe("50%");
  expect(s.aspectRatio).toBe("1 / 1");
});

test("icon prop renders a leading Icon child", () => {
  const t = Button({ icon: "trash", children: "Delete" });
  const { children } = t;
  if (!Array.isArray(children)) throw new Error("icon Button: expected children to be an array");
  expect(Array.isArray(children)).toBe(true);
  const iconChild = requireElementSpec(children[0], "icon child");
  expect(iconChild.kind).toBe("span");
  // Emotion-mask Icon (no px-* class): the glyph is a mask-image URL. "trash"
  // aliases to the hackernoon set (see recipes/icon.ts ALIASES).
  const iconStyle = requireStyle(iconChild, "icon child");
  expect(String(iconStyle.mask)).toContain("img/icons/hackernoon/regular/trash.svg");
  expect(children[1]).toBe("Delete");
});

test("iconOnly forces the iconOnly variant + square geometry", () => {
  const t = Button({ iconOnly: true, icon: "close" });
  const s = requireStyle(t);
  expect(s.padding).toBe("4px");
  expect(s.gap).toBe("0");
  // Only the icon, no label.
  const { children } = t;
  if (!Array.isArray(children)) throw new Error("iconOnly Button: expected children to be an array");
  expect(children.length).toBe(1);
});

test("active merges the pressed style inline (no DOM attr dependency)", () => {
  const s = requireStyle(Button({ active: true }));
  expect(s.background).toBe("rgb(var(--c-accent) / 0.18)");
});

test("size maps padding/font-size", () => {
  expect(requireStyle(Button({ size: "sm" })).fontSize).toBe("12px");
  expect(requireStyle(Button({ size: "lg" })).fontSize).toBe("18px");
});

test("call-site style wins over the variant/size base", () => {
  const s = requireStyle(Button({ variant: "primary", style: { background: "transparent", padding: "0" } }));
  expect(s.background).toBe("transparent");
  expect(s.padding).toBe("0");
});

test("every variant × size resolves a style with token-only colors (no hex)", () => {
  for (const variant of VARIANTS) {
    for (const size of SIZES) {
      const s = requireStyle(Button({ variant, size }));
      expect(typeof s.display).toBe("string");
      for (const [, v] of Object.entries(s)) {
        if (typeof v === "string") expect(v).not.toMatch(/#[0-9a-f]{3,}/i);
      }
    }
  }
});
