import { test, expect } from "bun:test";
import { Statusbar } from "./statusbar.tsx";

// Spec-output tests: Statusbar is an emotion-styled <div> (data-statusbar hook,
// no cb-* tag/class) composing the statusbar recipe. Assert tag/hook, the base
// style, density, selectable, children forward, and call-site override.

test("Statusbar → div with [data-statusbar], base footer style, children forward", () => {
  const t = Statusbar({ children: "42 items" });
  expect(t.tag).toBe("div");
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
  expect(Statusbar({ density: "compact" }).style!.minHeight).toBe("20px");
});

test("selectable opts inner text into user-select", () => {
  expect(Statusbar({ selectable: true }).style!.userSelect).toBe("text");
  expect(Statusbar().style!.userSelect).toBeUndefined();
});

test("call-site style wins over the recipe base", () => {
  const t = Statusbar({ style: { minHeight: "40px", background: "transparent" } });
  expect(t.style!.minHeight).toBe("40px");
  expect(t.style!.background).toBe("transparent");
});

test("no class (emotion-only); colors token-only (no hex)", () => {
  const t = Statusbar({ children: "x" });
  expect(t.class).toBeUndefined();
  const json = JSON.stringify(t.style);
  expect(json).not.toMatch(/#[0-9a-f]{3,}/i);
});
