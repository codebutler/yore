// Unit coverage for drag-reorder.ts's pure applyReorder helper. The DOM
// wiring (Widget.reorderable) is exercised visually via the terminal tab strip;
// this file pins the list-math contract headless.

import { test, expect } from "bun:test";
import { applyReorder } from "./drag-reorder.ts";

type Item = { id: string; n: number };

const getId = (i: Item) => i.id;

function items(...ids: string[]): Item[] {
  return ids.map((id, i) => ({ id, n: i + 1 }));
}

test("applyReorder: move before a later target", () => {
  const a = { id: "a", n: 1 };
  const b = { id: "b", n: 2 };
  const c = { id: "c", n: 3 };
  const out = applyReorder([a, b, c], getId, "a", "c", false);
  expect(out.map((i) => i.id)).toEqual(["b", "a", "c"]);
  // Stable identity — same object refs, just reordered.
  expect(out[1]).toBe(a);
  expect(out[0]).toBe(b);
  expect(out[2]).toBe(c);
});

test("applyReorder: move after a later target (far-end reachable)", () => {
  const src = items("a", "b", "c");
  const out = applyReorder(src, getId, "a", "c", true);
  expect(out.map((i) => i.id)).toEqual(["b", "c", "a"]);
});

test("applyReorder: move before an earlier target", () => {
  const out = applyReorder(items("a", "b", "c"), getId, "c", "a", false);
  expect(out.map((i) => i.id)).toEqual(["c", "a", "b"]);
});

test("applyReorder: move after an earlier target", () => {
  const out = applyReorder(items("a", "b", "c"), getId, "c", "a", true);
  expect(out.map((i) => i.id)).toEqual(["a", "c", "b"]);
});

test("applyReorder: src === target is a no-op copy", () => {
  const src = items("a", "b");
  const out = applyReorder(src, getId, "a", "a", true);
  expect(out.map((i) => i.id)).toEqual(["a", "b"]);
  expect(out).not.toBe(src);
  expect(out[0]).toBe(src[0]);
});

test("applyReorder: missing src leaves order unchanged", () => {
  const out = applyReorder(items("a", "b"), getId, "z", "a", false);
  expect(out.map((i) => i.id)).toEqual(["a", "b"]);
});

test("applyReorder: missing target leaves order unchanged", () => {
  const out = applyReorder(items("a", "b"), getId, "a", "z", true);
  expect(out.map((i) => i.id)).toEqual(["a", "b"]);
});

test("applyReorder: two-item swap via after", () => {
  const out = applyReorder(items("a", "b"), getId, "a", "b", true);
  expect(out.map((i) => i.id)).toEqual(["b", "a"]);
});
