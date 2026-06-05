import { test, expect } from "bun:test";
import { FormField } from "./form-field.tsx";
import { formFieldRecipe } from "../recipes/form-field.ts";
import { Input } from "../primitives.ts";
import type { ElementSpec, StyleObject, StyleValue, WidgetTree } from "../types.ts";

// Spec-output tests: FormField is an emotion-styled <div> (data-* hooks, no
// cb-*/tag classes) — a vertical stack composing the formField recipe, the Label
// widget for the field label + message, and the caller's control as the middle
// child. Assert the EXACT API, tag + data-attr hooks, recipe/emotion values,
// error-replaces-helper, the message variant routing (muted vs warn-token
// error), children/control forward, token-only colors, no class, and no invented
// affordance (no hover / cursor / outline / transition on the wrapper).

// A child spec is the `_pcui: "el"` shape; narrow + find them in the children.
function specs(children: WidgetTree | undefined): ElementSpec[] {
  if (!Array.isArray(children)) return [];
  return children.filter(
    (c): c is ElementSpec =>
      c != null && typeof c === "object" && "_pcui" in c && c._pcui === "el",
  );
}

// Narrows a StyleValue to StyleObject, throwing if it is not one. Used in tests
// that assert a nested selector block exists with specific properties — the throw
// makes the assertion failure explicit rather than silently passing undefined to
// toMatchObject.
function asStyleObject(v: StyleValue): StyleObject {
  if (v != null && typeof v === "object" && !Array.isArray(v)) return v;
  throw new Error(`expected StyleObject, got ${String(v)}`);
}

test("FormField → div with [data-form-field], recipe base (vertical stack)", () => {
  const t = FormField({ label: "Name", children: Input({ value: "x" }) });
  expect(t.kind).toBe("div");
  expect(t.attrs).toMatchObject({ "data-form-field": "" });
  expect(t.style).toMatchObject({
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  });
});

test("EXACT API: label/helper/error/style/children — label renders as a Label child first", () => {
  const t = FormField({ label: "Folder name", children: Input({ value: "Untitled" }) });
  const kids = specs(t.children);
  // first child is the field label (a <span> Label).
  const labelEl = kids[0];
  expect(labelEl.kind).toBe("span");
  expect(labelEl.children).toBe("Folder name");
  // field label uses the default Label variant → v1's body fg-at-0.9 (its own
  // inline style), and carries the [data-form-label] hook the recipe targets. The
  // form-field recipe's descendant rule (asserted below) pins the same 0.9.
  expect(labelEl.style).toMatchObject({ color: "rgb(var(--c-fg) / 0.9)" });
  expect(labelEl.attrs).toMatchObject({ "data-form-label": "" });
  // The recipe's descendant rule resolves the label to v1's exact label box:
  // `rgb(var(--c-fg) / 0.9)` at the browser-default `normal` line-height,
  // overriding the Label md variant's 1.4 line-height (a taller line-box that
  // would grow the centered field block and shift the whole stack vs v1).
  expect(t.style?.["& [data-form-label]"]).toMatchObject({
    color: "rgb(var(--c-fg) / 0.9)",
    lineHeight: "normal",
  });
});

test("control (children) is forwarded as the middle child verbatim", () => {
  const ctl = Input({ value: "abc" });
  const t = FormField({ label: "Name", children: ctl });
  // [label, control] when no message; children is always an array here.
  if (!Array.isArray(t.children)) throw new Error("expected children to be an array");
  const arr: WidgetTree[] = t.children;
  expect(arr[1]).toBe(ctl);
});

test("helper → muted small Label below the control, carrying [data-form-message]", () => {
  const t = FormField({
    label: "Name",
    helper: "Letters and numbers only.",
    children: Input({ value: "" }),
  });
  const kids = specs(t.children);
  const msg = kids[kids.length - 1];
  expect(msg.kind).toBe("span");
  expect(msg.children).toBe("Letters and numbers only.");
  expect(msg.attrs).toMatchObject({ "data-form-message": "" });
  // muted variant + sm size (a dim helper hint) — the Label's own inline style;
  // the v1-faithful muted alpha is 0.55, which the form-field recipe also pins.
  expect(msg.style).toMatchObject({ color: "rgb(var(--c-fg) / 0.55)", fontSize: "12px" });
  // not in error state.
  expect(t.attrs?.["data-error"]).toBeUndefined();
  // The recipe's descendant rule resolves the helper to v1's exact dim secondary
  // text — `rgb(var(--c-fg) / 0.55)` at the browser-default `normal` line-height,
  // overriding the Label muted variant's 0.6 / sm 1.3 line-height.
  expect(t.style?.["& [data-form-message]"]).toMatchObject({
    color: "rgb(var(--c-fg) / 0.55)",
    lineHeight: "normal",
  });
});

test("error REPLACES helper, flips error state, and recolors the message to the warn token", () => {
  const t = FormField({
    label: "Name",
    helper: "Letters and numbers only.",
    error: "That name is taken.",
    children: Input({ value: "x" }),
  });
  const kids = specs(t.children);
  const msg = kids[kids.length - 1];
  // error text shown, helper text gone.
  expect(msg.children).toBe("That name is taken.");
  expect(JSON.stringify(t.children)).not.toContain("Letters and numbers only.");
  // error Label variant → the destructive --c-alert red (the Label's own inline
  // style). The form-field recipe still recolors the rendered slot to --c-warn
  // via its descendant rule (asserted below), which wins over the inline.
  expect(msg.style).toMatchObject({ color: "rgb(var(--c-alert))" });
  expect(msg.attrs).toMatchObject({ "data-form-message": "" });
  // root carries the error state hook + the recipe recolors the message slot.
  expect(t.attrs).toMatchObject({ "data-error": "" });
  expect(t.style?.["& [data-form-message]"]).toMatchObject({ color: "rgb(var(--c-warn))" });
});

test("no helper and no error → no message element (just label + control)", () => {
  const ctl = Input({ value: "x" });
  const t = FormField({ label: "Name", children: ctl });
  const kids = specs(t.children);
  // only the field label is a spec child; the control is also a spec, so 2.
  expect(kids.length).toBe(2);
  expect(kids.some((k) => k.attrs?.["data-form-message"] === "")).toBe(false);
});

test("empty-string error is treated as no error (helper still shows, default state)", () => {
  const t = FormField({
    label: "Name",
    helper: "hint",
    error: "",
    children: Input({ value: "x" }),
  });
  const kids = specs(t.children);
  const msg = kids[kids.length - 1];
  expect(msg.children).toBe("hint");
  expect(msg.style).toMatchObject({ color: "rgb(var(--c-fg) / 0.55)" });
  expect(t.attrs?.["data-error"]).toBeUndefined();
});

test("FormField composes the recipe output verbatim (default + error)", () => {
  expect(FormField({ label: "L", children: Input({}) }).style).toMatchObject(
    formFieldRecipe({ variant: "default" }),
  );
  // error wrapper carries the recipe's error-state descendant rule.
  const e = FormField({ label: "L", error: "bad", children: Input({}) });
  // formFieldRecipe returns a StyleObject; its nested selector value is also a
  // StyleObject — asStyleObject narrows StyleValue to StyleObject without a cast.
  expect(e.style?.["& [data-form-message]"]).toMatchObject(
    asStyleObject(formFieldRecipe({ variant: "error" })["& [data-form-message]"]),
  );
});

test("call-site style wins over the recipe base", () => {
  const t = FormField({ label: "L", style: { gap: "12px", padding: "8px" }, children: Input({}) });
  expect(t.style?.gap).toBe("12px");
  expect(t.style?.padding).toBe("8px");
});

test("no class anywhere (emotion-only)", () => {
  const specsList = [
    FormField({ label: "L", children: Input({}) }),
    FormField({ label: "L", helper: "h", children: Input({}) }),
    FormField({ label: "L", error: "e", children: Input({}) }),
  ];
  for (const t of specsList) {
    expect(t.class).toBeUndefined();
    for (const k of specs(t.children)) expect(k.class).toBeUndefined();
  }
});

test("token-only colors (no hex literal) on the wrapper and the message", () => {
  const t = FormField({ label: "L", error: "e", children: Input({}) });
  expect(JSON.stringify(t.style)).not.toMatch(/#[0-9a-f]{3,}/i);
  const msg = specs(t.children).find((k) => k.attrs?.["data-form-message"] === "");
  // The test is asserting the message element exists; a missing element is a test
  // failure, so throwing here is the right signal (not a silent undefined pass).
  if (msg == null) throw new Error("expected a [data-form-message] element");
  expect(JSON.stringify(msg.style)).not.toMatch(/#[0-9a-f]{3,}/i);
});

test("NO invented affordance: wrapper has no hover / cursor / outline / transition", () => {
  // v1's form layout carries none of these on the field wrapper; neither do we.
  const t = FormField({ label: "L", helper: "h", error: "e", children: Input({}) });
  const s = JSON.stringify(t.style);
  expect(s).not.toContain("&:hover");
  expect(s).not.toContain("cursor");
  expect(s).not.toContain("outline");
  expect(s).not.toContain("transition");
});

test("no event handlers on the wrapper (it is a passive layout shell)", () => {
  const t = FormField({ label: "L", children: Input({ value: "x" }) });
  expect(t.on).toBeUndefined();
});
