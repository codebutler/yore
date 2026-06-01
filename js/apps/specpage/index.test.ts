// Spec-output assertions for the Spec Page app (Phase 1 Task 10).
//
// The page is a pure pc-ui composition returning an inert ElementSpec tree —
// asserted here without a DOM (the Phase-0 inert-spec model). The visual half is
// the Playwright smoke (scripts/visual/specpage-e2e.mjs).
import { test, expect } from "bun:test";
import type { ElementSpec } from "pc-ui";
import { App } from "./index.tsx";

function isSpec(v: unknown): v is ElementSpec {
  return typeof v === "object" && v !== null && (v as { _pcui?: string })._pcui === "el";
}
function flatten(node: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const c of node) flatten(c, out);
    return out;
  }
  out.push(node);
  if (isSpec(node)) flatten(node.children, out);
  return out;
}

test("App() returns a singleton Window spec (inert, never a DOM node)", () => {
  const spec = App();
  expect(isSpec(spec)).toBe(true);
  // Real Window: carries the window-manager key + the standard frame class hook.
  expect((spec.attrs as Record<string, unknown> | undefined)?.["data-wm-key"]).toBe("singleton:About pc-ui");
  expect(typeof spec.class === "string" && spec.class.includes("cb-window")).toBe(true);
});

test("the page carries its real prose + section headings", () => {
  const text = flatten(App()).filter((n) => typeof n === "string").join(" \n ");
  expect(text).toContain("pc-ui v2");
  expect(text).toContain("What it is");
  expect(text).toContain("Foundation (Phase 1)");
  expect(text).toContain("Design rules");
  expect(text).toContain("Explore");
  // Real content, not a toy greeting.
  expect(text).toContain("SES compartment");
  expect(text).toContain("Widget Spec app");
});

test("section glyphs are masked px-* spans, never text/emoji", () => {
  const icons = flatten(App()).filter(
    (n): n is ElementSpec => isSpec(n) && typeof n.class === "string" && n.class.startsWith("px-icon px-"),
  );
  expect(icons.length).toBeGreaterThanOrEqual(4);
  for (const ic of icons) expect(ic.children == null).toBe(true);
});

test("no realized DOM node leaks into the tree", () => {
  for (const leaf of flatten(App())) {
    expect(leaf == null || typeof leaf !== "object" || isSpec(leaf)).toBe(true);
  }
});
