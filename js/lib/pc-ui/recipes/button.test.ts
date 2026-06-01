// Pins the button recipe — baseStyle + the 9-variant matrix (v2 catalog, v1
// values). Size is NOT a recipe axis here (the widget applies it before the
// variant blob; see button.ts). Token-only colors, state branches preserved.
import { test, expect } from "bun:test";
import { buttonRecipe } from "./button.ts";

test("base style: inline-flex, token colors, hover/active branches, no geometry", () => {
  const b = buttonRecipe(); // defaultProps → variant:"default" (empty), so == base
  expect(b).toMatchObject({
    boxSizing: "border-box", // min-height is the TOTAL box height (v1 button parity: 26px, not content-box 32px)
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "var(--cursor-pointer)",
    color: "rgb(var(--c-fg) / 0.9)",
    background: "var(--bg-button)",
    borderColor: "rgb(var(--c-accent) / 0.4)",
    "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
    "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
  });
  // Geometry (padding/font-size/min-height) is the size axis, not the base.
  expect(b.padding).toBeUndefined();
  expect(b.fontSize).toBeUndefined();
});

test("primary matches .cb-dialog-btn.primary (accent/0.18 fill, own geometry)", () => {
  // v1's real primary = .cb-dialog-btn.primary (css/cb-dialog.css:89): accent/0.18
  // fill, accent/0.7 border, accent/0.95 label, with the dialog button's own
  // 15px / 3px 16px / 72px-min-width geometry carried by the variant.
  const out = buttonRecipe({ variant: "primary" });
  expect(out.background).toBe("rgb(var(--c-accent) / 0.18)");
  expect(out.borderColor).toBe("rgb(var(--c-accent) / 0.7)");
  expect(out.color).toBe("rgb(var(--c-accent) / 0.95)");
  expect(out.fontSize).toBe("15px");
  expect(out.padding).toBe("3px 16px");
  expect(out.minWidth).toBe("72px");
  expect(out["&:hover"]).toEqual({ background: "rgb(var(--c-accent) / 0.28)" });
});

test("ghost/subtle are transparent until hover; base keys survive the merge", () => {
  const ghost = buttonRecipe({ variant: "ghost" });
  expect(ghost.background).toBe("transparent");
  expect(ghost.borderColor).toBe("transparent");
  expect(ghost["&:hover"]).toMatchObject({ background: "rgb(var(--c-accent) / 0.1)" });
  expect(ghost.display).toBe("inline-flex"); // base survives
  expect(buttonRecipe({ variant: "subtle" }).background).toBe("transparent");
});

test("link is an accent inline link; mini/help carry their own geometry", () => {
  const link = buttonRecipe({ variant: "link" });
  expect(link.color).toBe("rgb(var(--c-accent))");
  expect(link.padding).toBe("0");
  expect(link["&:hover"]).toMatchObject({ textDecoration: "underline" });
  expect(buttonRecipe({ variant: "mini" }).fontSize).toBe("11px");
  expect(buttonRecipe({ variant: "help" }).borderRadius).toBe("50%");
});

test("every variant resolves token-only (no hex)", () => {
  const variants = ["default", "primary", "subtle", "ghost", "link", "toolbar", "mini", "iconOnly", "help"];
  for (const variant of variants) {
    const s = buttonRecipe({ variant });
    for (const [, v] of Object.entries(s)) {
      if (typeof v === "string") expect(v).not.toMatch(/#[0-9a-f]{3,}/i);
    }
  }
});
