// Spec-output assertions for the Spec Page app.
//
// The page is a pure pc-ui composition returning an inert ElementSpec tree —
// asserted here without a DOM (the inert-spec model). The visual half is
// the Playwright smoke (scripts/visual/specpage-e2e.mjs).
import { test, expect } from "bun:test";
import type { ElementSpec } from "pc-ui";
import { App } from "./index.tsx";

function isSpec(v: unknown): v is ElementSpec {
  return typeof v === "object" && v !== null && "_pcui" in v && v._pcui === "el";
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
  // Real Window: carries the window-manager key + the app identity (v2 frames
  // are emotion-styled — identity is the data-* hooks, not a `cb-window` class).
  expect(spec.attrs?.["data-wm-key"]).toBe("singleton:About pc-ui");
  expect(spec.attrs?.["data-app"]).toBe("About pc-ui");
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

test("section glyphs are masked SVG spans, never text/emoji", () => {
  // Icon glyphs are emotion-masked spans (style.mask = url(<svg>)), NOT px-* classes
  // and NOT text characters — the v2 Icon widget emits `style:{ mask }`.
  const icons = flatten(App()).filter((n): n is ElementSpec => {
    if (!isSpec(n)) return false;
    const m = n.style?.["mask"];
    return typeof m === "string" && m.includes("url(");
  });
  expect(icons.length).toBeGreaterThanOrEqual(4);
  for (const ic of icons) expect(ic.children == null).toBe(true);
});

test("no realized DOM node leaks into the tree", () => {
  for (const leaf of flatten(App())) {
    expect(leaf == null || typeof leaf !== "object" || isSpec(leaf)).toBe(true);
  }
});
