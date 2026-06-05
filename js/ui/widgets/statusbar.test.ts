import { test, expect } from "bun:test";
import { Statusbar } from "./statusbar.tsx";
import type { ElementSpec, StyleObject } from "../types.ts";

// Spec-output tests: Statusbar is an emotion-styled <div> (data-statusbar hook,
// no cb-* tag/class) composing the statusbar recipe. Assert tag/hook, the base
// style, density, selectable, children forward, and call-site override.

// Statusbar always constructs a StyleObject (the spread in statusbar.tsx is
// unconditional). ElementSpec.style is typed optional, so this guard turns a
// wrong-production assertion into a descriptive throw rather than a silent
// undefined dereference.
function requireStyle(spec: ElementSpec, ctx = "Statusbar"): StyleObject {
  if (spec.style == null) throw new Error(`${ctx}: expected style to be defined`);
  return spec.style;
}

test("Statusbar → div with [data-statusbar], base footer style, children forward", () => {
  const t = Statusbar({ children: "42 items" });
  expect(t.kind).toBe("div");
  expect(t.attrs).toMatchObject({ "data-statusbar": "" });
  expect(t.style).toMatchObject({
    display: "flex",
    minHeight: "26px",
    color: "rgb(var(--c-fg) / 0.5)",
    background: "rgb(var(--c-accent) / 0.06)",
  });
  expect(t.children).toBe("42 items");
});

test("compact density trims the footer", () => {
  const s = requireStyle(Statusbar({ density: "compact" }), "compact");
  expect(s.minHeight).toBe("20px");
});

test("selectable opts inner text into user-select", () => {
  expect(requireStyle(Statusbar({ selectable: true }), "selectable").userSelect).toBe("text");
  expect(requireStyle(Statusbar(), "default").userSelect).toBeUndefined();
});

test("call-site style wins over the recipe base", () => {
  const s = requireStyle(
    Statusbar({ style: { minHeight: "40px", background: "transparent" } }),
    "override",
  );
  expect(s.minHeight).toBe("40px");
  expect(s.background).toBe("transparent");
});

test("no class (emotion-only); colors token-only (no hex)", () => {
  const t = Statusbar({ children: "x" });
  expect(t.class).toBeUndefined();
  const json = JSON.stringify(t.style);
  expect(json).not.toMatch(/#[0-9a-f]{3,}/i);
});
