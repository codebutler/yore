import { test, expect } from "bun:test";
import { Sidebar, SidebarSection, SidebarItem } from "./sidebar.tsx";
import { sidebarRecipe } from "../recipes/sidebar.ts";

// Spec-output tests: the Sidebar trio are emotion-styled <div>s (data-* hooks,
// no cb-*/tag classes) composing the sidebar recipe. Assert tags, data-attr
// hooks, recipe values, the variant/density matrix, selection-as-data-attr,
// onSelect wiring, children/prop forward, and token-only colors.

test("Sidebar → div with [data-sidebar], navigation role, recipe base, children forward", () => {
  const t = Sidebar({ children: "rail" });
  expect(t.kind).toBe("div");
  expect(t.attrs).toMatchObject({ "data-sidebar": "", role: "navigation" });
  expect(t.style).toMatchObject({
    display: "flex",
    flexDirection: "column",
    overflowY: "auto",
    background: "rgb(var(--c-accent) / 0.03)",
    borderRight: "1px solid rgb(var(--c-accent) / 0.3)",
  });
  expect(t.children).toBe("rail");
});

test("default variant/density carry no descendant tweaks", () => {
  const { style = {} } = Sidebar();
  expect(style["& [data-sidebar-section][data-header]::before"]).toBeUndefined();
  expect(style["& [data-sidebar-item]"]).toBeUndefined();
});

test("compact variant hides section headers via a descendant rule", () => {
  const { style = {} } = Sidebar({ variant: "compact" });
  expect(style["& [data-sidebar-section][data-header]::before"]).toMatchObject({
    display: "none",
  });
});

test("tight density trims item vertical padding via a descendant rule", () => {
  const { style = {} } = Sidebar({ density: "tight" });
  expect(style["& [data-sidebar-item]"]).toMatchObject({
    paddingTop: "1px",
    paddingBottom: "1px",
  });
});

test("variant + density compose (both descendant rules present)", () => {
  const { style = {} } = Sidebar({ variant: "compact", density: "tight" });
  expect(style["& [data-sidebar-section][data-header]::before"]).toMatchObject({
    display: "none",
  });
  expect(style["& [data-sidebar-item]"]).toMatchObject({ paddingTop: "1px" });
});

test("Sidebar composes the recipe output verbatim (default)", () => {
  expect(Sidebar().style).toMatchObject(sidebarRecipe({ variant: "default", size: "default" }));
});

test("call-site style wins over the recipe base", () => {
  const { style = {} } = Sidebar({ style: { padding: "0", background: "transparent" } });
  expect(style.padding).toBe("0");
  expect(style.background).toBe("transparent");
});

test("SidebarSection → div with [data-sidebar-section], group role, no header", () => {
  const t = SidebarSection({ children: "items" });
  expect(t.kind).toBe("div");
  expect(t.attrs).toMatchObject({ "data-sidebar-section": "", role: "group" });
  const attrs = t.attrs ?? {};
  expect(attrs["data-header"]).toBeUndefined();
  expect(t.children).toBe("items");
});

test("SidebarSection header → data-header attr + ::before content from it", () => {
  const t = SidebarSection({ header: "Pixelarticons" });
  const attrs = t.attrs ?? {};
  expect(attrs["data-header"]).toBe("Pixelarticons");
  const { style = {} } = t;
  // v1-matching heading: attr-driven content, 11px uppercase muted label.
  // StyleValue for a nested selector is a StyleObject (plain object) — pass
  // directly to toMatchObject which accepts unknown; no cast needed.
  expect(style["&[data-header]::before"]).toMatchObject({
    content: "attr(data-header)",
    fontSize: "11px",
    textTransform: "uppercase",
    letterSpacing: "0.06em",
    color: "rgb(var(--c-fg) / 0.55)",
    padding: "8px 12px 2px",
  });
});

test("SidebarItem → div with [data-sidebar-item], button role, focusable, data-value", () => {
  const t = SidebarItem({ value: "px", children: "v2" });
  expect(t.kind).toBe("div");
  expect(t.attrs).toMatchObject({
    "data-sidebar-item": "",
    "data-value": "px",
    role: "button",
    tabIndex: 0,
  });
  expect(t.children).toBe("v2");
  // base row styling (v1 :host(cb-sidebar-item)).
  expect(t.style).toMatchObject({
    display: "flex",
    justifyContent: "space-between",
    padding: "3px 12px",
    cursor: "var(--cursor-pointer)",
    color: "rgb(var(--c-fg) / 0.85)",
    fontSize: "13px",
  });
});

test("SidebarItem hover/focus tints are inline emotion nested selectors", () => {
  const { style = {} } = SidebarItem({ value: "x" });
  expect(style["&:hover"]).toMatchObject({ background: "rgb(var(--c-accent) / 0.08)" });
  expect(style["&:focus-visible"]).toMatchObject({
    outline: "1px dotted rgb(var(--c-accent) / 0.85)",
    outlineOffset: "-3px",
  });
});

test("active marks [data-selected] (NOT .is-selected) + accent-tint selected style", () => {
  const t = SidebarItem({ value: "px", active: true });
  const attrs = t.attrs ?? {};
  expect(attrs["data-selected"]).toBe("");
  expect(t.class).toBeUndefined();
  const { style = {} } = t;
  // StyleValue for a nested selector is a StyleObject — toMatchObject accepts
  // unknown, so no cast needed; the match fails loudly if the value is missing.
  expect(style["&[data-selected]"]).toMatchObject({
    background: "rgb(var(--c-accent) / 0.22)",
    color: "rgb(var(--c-fg))",
    fontWeight: 600,
  });
});

test("inactive item has no data-selected", () => {
  const attrs = SidebarItem({ value: "px" }).attrs ?? {};
  expect(attrs["data-selected"]).toBeUndefined();
});

test("onSelect fires onClick with the item value", () => {
  let got: string | null = null;
  const t = SidebarItem({ value: "folders", onSelect: (v) => (got = v) });
  const on = t.on ?? {};
  expect(typeof on.click).toBe("function");
  // EventHandler is (...args: unknown[]) => void — callable with no args.
  on.click?.();
  expect(got).toBe("folders");
});

test("no onSelect → no click handler", () => {
  expect(SidebarItem({ value: "x" }).on).toBeUndefined();
});

test("SidebarItem call-site style wins over the base", () => {
  const { style = {} } = SidebarItem({ value: "x", style: { padding: "0", fontSize: "16px" } });
  expect(style.padding).toBe("0");
  expect(style.fontSize).toBe("16px");
});

test("no class anywhere (emotion-only); colors token-only (no hex)", () => {
  const specs = [
    Sidebar({ variant: "compact", density: "tight", children: "x" }),
    SidebarSection({ header: "H", children: "x" }),
    SidebarItem({ value: "v", active: true, children: "x" }),
  ];
  for (const t of specs) {
    expect(t.class).toBeUndefined();
    expect(JSON.stringify(t.style)).not.toMatch(/#[0-9a-f]{3,}/i);
  }
});
