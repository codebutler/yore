import { test, expect } from "bun:test";
import { ToolButton } from "./tool-button.tsx";

// Spec-output tests: ToolButton composes Button(variant:"toolbar") into an
// icon-forward, borderless toolbar button. Assert tag/role (inherited from
// Button's Box), the icon-only geometry, the hover/active/disabled emotion
// branches, the [data-active] state hook, title attr, onClick passthrough,
// token-only colors, and no class.

test("ToolButton → role=button Box, icon-only geometry, transparent until hover", () => {
  const t = ToolButton({ icon: "trash" });
  expect(t.tag).toBe("div");
  expect(t.attrs).toMatchObject({ role: "button" });
  expect(t.style).toMatchObject({
    width: "24px",
    height: "22px",
    padding: "0",
    background: "transparent",
    borderColor: "transparent",
  });
});

test("hover gives an accent border + accent tint (nested selector, token-only)", () => {
  const s = ToolButton({ icon: "trash" }).style!;
  expect(s["&:hover"]).toMatchObject({
    borderColor: "rgb(var(--c-accent) / 0.55)",
    color: "rgb(var(--c-accent))",
  });
});

test("active shows via [data-active] attr hook + the &[data-active] emotion branch", () => {
  const t = ToolButton({ icon: "trash", active: true });
  expect(t.attrs!["data-active"]).toBe("");
  const branch = t.style!["&[data-active]"] as Record<string, unknown>;
  expect(branch).toMatchObject({
    background: "rgb(var(--c-accent) / 0.22)",
    borderColor: "rgb(var(--c-accent) / 0.7)",
  });
});

test("inactive does NOT stamp the data-active hook", () => {
  expect(ToolButton({ icon: "trash" }).attrs!["data-active"]).toBeUndefined();
});

test("icon renders as the Icon child (emotion mask glyph, no px-* class)", () => {
  const t = ToolButton({ icon: "trash" });
  const kids = t.children as unknown[];
  expect(Array.isArray(kids)).toBe(true);
  const iconChild = kids[0] as { tag: string; style?: { mask?: string }; class?: string };
  expect(iconChild.tag).toBe("span");
  expect(iconChild.class).toBeUndefined();
  expect(String(iconChild.style!.mask)).toContain("img/icons/hackernoon/regular/trash.svg");
});

test("title rides the host.tooltip channel (never a native title attr)", () => {
  const t = ToolButton({ icon: "trash", title: "Delete" });
  expect(t.host!.tooltip!.text).toBe("Delete");
  expect(t.attrs?.title).toBeUndefined();
});

test("onClick passes through to the underlying Button", () => {
  const onClick = () => {};
  expect(ToolButton({ icon: "trash", onClick }).on!.click).toBe(onClick);
});

test("disabled suppresses onClick, dims + locks, and untabs (inherited from Button)", () => {
  const onClick = () => {};
  const t = ToolButton({ icon: "trash", onClick, disabled: true });
  expect(t.on?.click).toBeUndefined();
  expect(t.style).toMatchObject({ opacity: 0.45, pointerEvents: "none", cursor: "var(--cursor-not-allowed)" });
  expect(t.attrs!.tabIndex).toBe(-1);
});

test("label children render after the icon", () => {
  const t = ToolButton({ icon: "trash", children: "Delete" });
  const kids = t.children as unknown[];
  expect(kids[1]).toBe("Delete");
});

test("call-site style wins over the icon-button base", () => {
  const t = ToolButton({ icon: "trash", style: { width: "40px", background: "var(--bg-button)" } });
  expect(t.style!.width).toBe("40px");
  expect(t.style!.background).toBe("var(--bg-button)");
});

test("no class (emotion-only); colors token-only (no hex)", () => {
  const t = ToolButton({ icon: "trash", active: true });
  expect(t.class).toBeUndefined();
  const json = JSON.stringify(t.style);
  expect(json).not.toMatch(/#[0-9a-f]{3,}/i);
});
