// Spec-output assertions for the Widget Spec app.
//
// Each entry is a pure pc-ui composition returning an inert ElementSpec tree —
// asserted here without a DOM (the inert-spec model). This is the bun half of
// the per-widget test surface: it proves each entry builds a well-formed spec
// (right tag, carries children, never a DOM node) and renders the documented
// matrix breadth; the visual half is the Playwright smoke
// (scripts/visual/widget-spec-e2e.mjs).
import { test, expect } from "bun:test";
import type { ElementSpec } from "pc-ui";
import {
  App, PrimitivesEntry, StackEntry, LabelEntry, ButtonEntry, IconEntry, TooltipEntry, WindowEntry,
} from "./index.tsx";

function isSpec(v: unknown): v is ElementSpec {
  return typeof v === "object" && v !== null && "_pcui" in v && v._pcui === "el";
}

// Flatten a spec tree's children into a leaf list.
function flatten(node: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const c of node) flatten(c, out);
    return out;
  }
  out.push(node);
  if (isSpec(node)) flatten(node.children, out);
  return out;
}

function countText(node: unknown, text: string): number {
  return flatten(node).filter((n) => typeof n === "string" && n === text).length;
}

const ENTRIES: Array<[string, () => ElementSpec]> = [
  ["primitives", PrimitivesEntry],
  ["stack", StackEntry],
  ["label", LabelEntry],
  ["button", ButtonEntry],
  ["icon", IconEntry],
  ["tooltip", TooltipEntry],
  ["window", WindowEntry],
];

test("every entry returns an inert ElementSpec (never a DOM node)", () => {
  for (const [name, entry] of ENTRIES) {
    const spec = entry();
    expect(isSpec(spec), `${name} returns a spec`).toBe(true);
    for (const leaf of flatten(spec)) {
      expect(leaf == null || typeof leaf !== "object" || isSpec(leaf), `${name} leaf is spec/leaf`).toBe(true);
    }
  }
});

test("App() returns a singleton Window spec carrying every entry section", () => {
  const spec = App();
  expect(isSpec(spec)).toBe(true);
  const text = flatten(spec).filter((n) => typeof n === "string").join(" | ");
  expect(text).toContain("Primitives");
  expect(text).toContain("Label — 8 variants");
  expect(text).toContain("Button — 9 variants");
  expect(text).toContain("Icon — px-* SVG masks");
  expect(text).toContain("Tooltip — declarative wrapper");
  expect(text).toContain("Window / AppRoot chrome");
});

test("Label entry renders all 8 variants × 3 sizes (24 swatches)", () => {
  const samples = ["Default text", "Muted text", "Caption", "Heading", "code()", "A link", "1,234.50", "Error text"];
  let total = 0;
  for (const s of samples) total += countText(LabelEntry(), s);
  expect(total).toBe(24);
});

test("Button entry renders all 9 variants × 3 sizes (+ a 6-swatch states row)", () => {
  const buttons = flatten(ButtonEntry()).filter(
    (n): n is ElementSpec => isSpec(n) && n.attrs?.["role"] === "button",
  );
  expect(buttons.length).toBe(27 + 6);
});

test("Icon entry renders masked SVG glyphs only (no text glyph)", () => {
  // The v2 Icon widget emits emotion-masked spans (style.mask = url(<svg>)), NOT
  // a px-* class and NEVER a text character — the glyph is an SVG mask.
  const icons = flatten(IconEntry()).filter((n): n is ElementSpec => {
    if (!isSpec(n)) return false;
    const m = n.style?.["mask"];
    return typeof m === "string" && m.includes("url(");
  });
  // 10 names × 3 sizes = 30, plus the 3 color-tint icons = 33.
  expect(icons.length).toBe(33);
  for (const ic of icons) expect(ic.children == null).toBe(true);
});

test("Tooltip entry carries host.tooltip text, never a native title", () => {
  // The v2 Tooltip widget carries its text on the typed host channel
  // (spec.host.tooltip = { text }), NOT a data-tooltip attribute (which can't
  // cross the shadow boundary the system tooltip manager scrapes).
  const tips = flatten(TooltipEntry()).filter(
    (n): n is ElementSpec => isSpec(n) && n.host?.tooltip != null,
  );
  expect(tips.length).toBeGreaterThanOrEqual(3);
  for (const t of tips) {
    expect(t.host?.tooltip?.text).toBeTruthy();
    expect(t.attrs?.["title"]).toBeUndefined();
    expect(t.attrs?.["data-tooltip"]).toBeUndefined();
  }
});

test("Window entry stays inert — chrome mockups + one AppRoot theme override", () => {
  const appRoots = flatten(WindowEntry()).filter(
    (n): n is ElementSpec => isSpec(n) && !!n.attrs && "data-app-root" in n.attrs,
  );
  expect(appRoots.length).toBe(1);
});
