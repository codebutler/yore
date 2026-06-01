import { test, expect } from "bun:test";
import { Sidebar, SidebarSection, SidebarItem } from "./sidebar.tsx";
import { sidebarRecipe } from "../recipes/sidebar.ts";

// Spec-output tests: the Sidebar trio are emotion-styled <div>s (data-* hooks,
// no cb-*/tag classes) composing the sidebar recipe. Assert tags, data-attr
// hooks, recipe values, the variant/density matrix, selection-as-data-attr,
// onSelect wiring, children/prop forward, and token-only colors.

test("Sidebar → div with [data-sidebar], navigation role, recipe base, children forward", () => {
  const t = Sidebar({ children: "rail" });
  expect(t.tag).toBe("div");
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
  const t = Sidebar();
  expect(t.style!["& [data-sidebar-section][data-header]::before"]).toBeUndefined();
  expect(t.style!["& [data-sidebar-item]"]).toBeUndefined();
});

test("compact variant hides section headers via a descendant rule", () => {
  const t = Sidebar({ variant: "compact" });
  expect(t.style!["& [data-sidebar-section][data-header]::before"]).toMatchObject({
    display: "none",
  });
});

test("tight density trims item vertical padding via a descendant rule", () => {
  const t = Sidebar({ density: "tight" });
  expect(t.style!["& [data-sidebar-item]"]).toMatchObject({
    paddingTop: "1px",
    paddingBottom: "1px",
  });
});

test("variant + density compose (both descendant rules present)", () => {
  const t = Sidebar({ variant: "compact", density: "tight" });
  expect(t.style!["& [data-sidebar-section][data-header]::before"]).toMatchObject({
    display: "none",
  });
  expect(t.style!["& [data-sidebar-item]"]).toMatchObject({ paddingTop: "1px" });
});

test("Sidebar composes the recipe output verbatim (default)", () => {
  expect(Sidebar().style).toMatchObject(sidebarRecipe({ variant: "default", size: "default" }));
});

test("call-site style wins over the recipe base", () => {
  const t = Sidebar({ style: { padding: "0", background: "transparent" } });
  expect(t.style!.padding).toBe("0");
  expect(t.style!.background).toBe("transparent");
});

test("SidebarSection → div with [data-sidebar-section], group role, no header", () => {
  const t = SidebarSection({ children: "items" });
  expect(t.tag).toBe("div");
  expect(t.attrs).toMatchObject({ "data-sidebar-section": "", role: "group" });
  expect(t.attrs!["data-header"]).toBeUndefined();
  expect(t.children).toBe("items");
});

test("SidebarSection header → data-header attr + ::before content from it", () => {
  const t = SidebarSection({ header: "Pixelarticons" });
  expect(t.attrs!["data-header"]).toBe("Pixelarticons");
  const before = t.style!["&[data-header]::before"] as Record<string, unknown>;
  // v1-matching heading: attr-driven content, 11px uppercase muted label.
  expect(before).toMatchObject({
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
  expect(t.tag).toBe("div");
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
  const s = SidebarItem({ value: "x" }).style!;
  expect(s["&:hover"]).toMatchObject({ background: "rgb(var(--c-accent) / 0.08)" });
  expect(s["&:focus-visible"]).toMatchObject({
    outline: "1px dotted rgb(var(--c-accent) / 0.85)",
    outlineOffset: "-3px",
  });
});

test("active marks [data-selected] (NOT .is-selected) + accent-tint selected style", () => {
  const t = SidebarItem({ value: "px", active: true });
  expect(t.attrs!["data-selected"]).toBe("");
  expect(t.class).toBeUndefined();
  const selected = t.style!["&[data-selected]"] as Record<string, unknown>;
  expect(selected).toMatchObject({
    background: "rgb(var(--c-accent) / 0.22)",
    color: "rgb(var(--c-fg))",
    fontWeight: 600,
  });
});

test("inactive item has no data-selected", () => {
  const t = SidebarItem({ value: "px" });
  expect(t.attrs!["data-selected"]).toBeUndefined();
});

test("onSelect fires onClick with the item value", () => {
  let got: string | null = null;
  const t = SidebarItem({ value: "folders", onSelect: (v) => (got = v) });
  expect(typeof t.on!.click).toBe("function");
  (t.on!.click as () => void)();
  expect(got).toBe("folders");
});

test("no onSelect → no click handler", () => {
  expect(SidebarItem({ value: "x" }).on).toBeUndefined();
});

test("SidebarItem call-site style wins over the base", () => {
  const t = SidebarItem({ value: "x", style: { padding: "0", fontSize: "16px" } });
  expect(t.style!.padding).toBe("0");
  expect(t.style!.fontSize).toBe("16px");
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
