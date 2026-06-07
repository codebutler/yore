import { test, expect } from "bun:test";
import { ToolButton } from "./tool-button.tsx";
import type { ElementSpec, StyleObject, StyleValue } from "../types.ts";

// Spec-output tests: ToolButton composes Button(variant:"toolbar") into an
// icon-forward, borderless toolbar button. Assert tag/role (inherited from
// Button's Box), the icon-only geometry, the hover/active/disabled emotion
// branches, the [data-active] state hook, title attr, onClick passthrough,
// token-only colors, and no class.

// Narrows a StyleValue to StyleObject (a nested emotion selector object).
// StyleValue is string | number | undefined | StyleObject | (() => ...).
// An object that is not null and not a function is the StyleObject branch.
function isStyleObject(v: StyleValue): v is StyleObject {
  return typeof v === "object" && v !== null;
}

// Narrows a WidgetTree member to ElementSpec via its _pcui discriminant.
// WidgetTree is a union that includes ElementSpec; _pcui:"el" is the tag.
function isElementSpec(v: unknown): v is ElementSpec {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return typeof v === "object" && v !== null && (v as { _pcui?: unknown })._pcui === "el";
}

test("ToolButton → role=button Box, icon-only geometry, transparent until hover", () => {
  const t = ToolButton({ icon: "trash" });
  expect(t.kind).toBe("div");
  expect(t.attrs).toMatchObject({ role: "button" });
  expect(t.style).toMatchObject({
    // square 22×22 toolbar button
    width: "22px",
    height: "22px",
    minWidth: "22px",
    minHeight: "22px",
    padding: "0",
    background: "transparent",
    borderColor: "transparent",
  });
});

test("hover gives an accent border + accent tint (nested selector, token-only)", () => {
  // ToolButton always merges TOOL_BUTTON_STYLE, so style is always defined;
  // fall back to {} to avoid a non-null assertion on the optional field.
  const s: StyleObject = ToolButton({ icon: "trash" }).style ?? {};
  expect(s["&:hover"]).toMatchObject({
    borderColor: "rgb(var(--c-accent) / 0.55)",
    color: "rgb(var(--c-accent))",
  });
});

test("active shows via [data-active] attr hook + the &[data-active] emotion branch", () => {
  const t = ToolButton({ icon: "trash", active: true });
  expect(t.attrs?.["data-active"]).toBe("");
  // StyleValue is a union; narrow to StyleObject (nested selector object) before
  // passing to toMatchObject so TS knows the shape without an unsafe cast.
  const style: StyleObject = t.style ?? {};
  const branch = style["&[data-active]"];
  expect(isStyleObject(branch)).toBe(true);
  if (isStyleObject(branch)) {
    expect(branch).toMatchObject({
      background: "rgb(var(--c-accent) / 0.22)",
      borderColor: "rgb(var(--c-accent) / 0.7)",
    });
  }
});

test("inactive does NOT stamp the data-active hook", () => {
  expect(ToolButton({ icon: "trash" }).attrs?.["data-active"]).toBeUndefined();
});

test("icon renders as the Icon child (emotion mask glyph, no px-* class)", () => {
  const t = ToolButton({ icon: "trash" });
  // children is WidgetTree; Array.isArray narrows it to WidgetTree[].
  const kids = t.children;
  expect(Array.isArray(kids)).toBe(true);
  if (!Array.isArray(kids)) return;
  // kids[0] is WidgetTree; narrow to ElementSpec via the _pcui discriminant.
  const first = kids[0];
  expect(isElementSpec(first)).toBe(true);
  if (!isElementSpec(first)) return;
  expect(first.kind).toBe("span");
  expect(first.class).toBeUndefined();
  // style.mask is StyleValue; String() handles string/number/undefined without cast.
  const iconStyle: StyleObject = first.style ?? {};
  expect(String(iconStyle.mask)).toContain("img/icons/hackernoon/regular/trash.svg");
});

test("title rides the host.tooltip channel (never a native title attr)", () => {
  const t = ToolButton({ icon: "trash", title: "Delete" });
  // host and tooltip are optional; guard via optional chaining then assert presence.
  const tooltipText = t.host?.tooltip?.text;
  expect(tooltipText).toBe("Delete");
  expect(t.attrs?.title).toBeUndefined();
});

test("onClick passes through to the underlying Button", () => {
  const onClick = () => {};
  // on is optional; optional chaining yields undefined when absent (test fails clearly).
  expect(ToolButton({ icon: "trash", onClick }).on?.click).toBe(onClick);
});

test("disabled suppresses onClick, dims + locks, and untabs (inherited from Button)", () => {
  const onClick = () => {};
  const t = ToolButton({ icon: "trash", onClick, disabled: true });
  expect(t.on?.click).toBeUndefined();
  expect(t.style).toMatchObject({ opacity: 0.45, pointerEvents: "none", cursor: "var(--cursor-not-allowed)" });
  // attrs is optional; tabIndex lives in the attrs bag (set by Button for disabled).
  expect(t.attrs?.tabIndex).toBe(-1);
});

test("label children render after the icon", () => {
  const t = ToolButton({ icon: "trash", children: "Delete" });
  // children is WidgetTree; Array.isArray narrows it to WidgetTree[].
  const kids = t.children;
  expect(Array.isArray(kids)).toBe(true);
  if (!Array.isArray(kids)) return;
  expect(kids[1]).toBe("Delete");
});

test("call-site style wins over the icon-button base", () => {
  const t = ToolButton({ icon: "trash", style: { width: "40px", background: "var(--bg-button)" } });
  // ToolButton always merges TOOL_BUTTON_STYLE so style is always defined here;
  // fall back to {} to avoid a non-null assertion on the optional field.
  const s: StyleObject = t.style ?? {};
  expect(s.width).toBe("40px");
  expect(s.background).toBe("var(--bg-button)");
});

test("no class (emotion-only); colors token-only (no hex)", () => {
  const t = ToolButton({ icon: "trash", active: true });
  expect(t.class).toBeUndefined();
  const json = JSON.stringify(t.style);
  expect(json).not.toMatch(/#[0-9a-f]{3,}/i);
});
