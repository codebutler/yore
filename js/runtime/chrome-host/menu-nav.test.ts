import { test, expect } from "bun:test";
import { createMenuNav, type NavRow } from "./menu-nav.ts";
import type { KeyEvent } from "/js/platform/contract/input.ts";

// Minimal KeyEvent factory — the nav policy reads only key + modifier flags.
function k(key: string, mods: Partial<KeyEvent> = {}): KeyEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods } as KeyEvent;
}

function harness(labels: string[]) {
  const log: string[] = [];
  let highlighted = -1;
  const rows: NavRow[] = labels.map((label) => ({
    label,
    activate: (): void => { log.push(`activate:${label}`); },
  }));
  const nav = createMenuNav(rows, {
    highlight: (i) => { highlighted = i; },
    onClose: () => { log.push("close"); },
  });
  return { nav, log, highlighted: () => highlighted, rows };
}

test("initial highlight is row 0; ArrowDown/Up wrap", () => {
  const h = harness(["A", "B", "C"]);
  expect(h.highlighted()).toBe(0);
  expect(h.nav.handleKey(k("ArrowDown"))).toBe(true);
  expect(h.highlighted()).toBe(1);
  h.nav.handleKey(k("ArrowUp"));
  h.nav.handleKey(k("ArrowUp")); // wrap past 0 → 2
  expect(h.highlighted()).toBe(2);
});

test("Home/End jump to ends", () => {
  const h = harness(["A", "B", "C"]);
  h.nav.handleKey(k("End"));
  expect(h.highlighted()).toBe(2);
  h.nav.handleKey(k("Home"));
  expect(h.highlighted()).toBe(0);
});

test("Enter activates the active row then closes; Escape/Tab close", () => {
  const h = harness(["A", "B"]);
  h.nav.handleKey(k("ArrowDown")); // → B
  h.nav.handleKey(k("Enter"));
  expect(h.log).toEqual(["activate:B", "close"]);
  h.nav.handleKey(k("Escape"));
  h.nav.handleKey(k("Tab"));
  expect(h.log).toEqual(["activate:B", "close", "close", "close"]);
});

test("a row whose activate returns false suppresses the close (submenu parent)", () => {
  const log: string[] = [];
  const rows: NavRow[] = [
    { label: "leaf", activate: (): void => { log.push("leaf"); } },
    { label: "parent", activate: (): false => { log.push("parent"); return false; }, expand: (): void => { log.push("expand"); } },
  ];
  const nav = createMenuNav(rows, { highlight: () => {}, onClose: () => { log.push("close"); } });
  nav.handleKey(k("ArrowDown")); // → parent
  nav.handleKey(k("Enter"));
  expect(log).toEqual(["parent"]); // activate fired, NO close (returned false)
});

test("ArrowRight expands a parent (consumed) but not a leaf (falls through); ArrowLeft routes onLeft", () => {
  const log: string[] = [];
  let left = 0;
  const rows: NavRow[] = [
    { label: "leaf", activate: () => {} },
    { label: "parent", activate: () => {}, expand: (): void => { log.push("expand"); } },
  ];
  const nav = createMenuNav(rows, { highlight: () => {}, onClose: () => {}, onLeft: () => { left++; } });
  expect(nav.handleKey(k("ArrowRight"))).toBe(false); // leaf: not consumed
  nav.handleKey(k("ArrowDown")); // → parent
  expect(nav.handleKey(k("ArrowRight"))).toBe(true); // parent: expands
  expect(log).toEqual(["expand"]);
  expect(nav.handleKey(k("ArrowLeft"))).toBe(true);
  expect(left).toBe(1);
});

test("typeahead jumps to the next label starting with the typed buffer", () => {
  const h = harness(["Save", "Settings", "Quit"]);
  expect(h.nav.handleKey(k("s"))).toBe(true); // from 0, next starting "s" → "Settings" (1)
  expect(h.highlighted()).toBe(1);
  h.nav.handleKey(k("e")); // buffer "se" → still "Settings"
  expect(h.highlighted()).toBe(1);
});

test("setActive (pointer hover) re-highlights only on change", () => {
  const h = harness(["A", "B", "C"]);
  h.nav.handleKey(k("ArrowDown")); // → 1
  h.nav.setActive(1); // no change
  expect(h.highlighted()).toBe(1);
  h.nav.setActive(2);
  expect(h.highlighted()).toBe(2);
  expect(h.nav.active()).toBe(2);
});
