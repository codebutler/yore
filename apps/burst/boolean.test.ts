import { test, expect } from "bun:test";
import { newDoc, createRect, createPolygon, addObject, bbox } from "./model.ts";
import { flatten, canBoolean, booleanOp } from "./boolean.ts";

test("flatten turns a rect into a closed ring", () => {
  const doc = newDoc();
  const r = createRect(doc, 0, 0, 10, 10);
  const geom = flatten(r);
  expect(geom).toHaveLength(1); // one ring
  expect(geom[0][0]).toEqual([0, 0]);
  expect(geom[0].at(-1)).toEqual([0, 0]); // closed
});

test("canBoolean accepts shapes, rejects text/line", () => {
  const doc = newDoc();
  expect(canBoolean(createRect(doc, 0, 0, 5, 5))).toBe(true);
  expect(canBoolean({ kind: "text" })).toBe(false);
  expect(canBoolean({ kind: "line" })).toBe(false);
});

test("union of two overlapping rects yields one outer ring covering both", () => {
  const doc = newDoc();
  const a = addObject(doc, createRect(doc, 0, 0, 20, 20));
  const b = addObject(doc, createRect(doc, 10, 10, 20, 20));
  const out = booleanOp(doc, [a, b], "union");
  expect(out.kind).toBe("path");
  expect(out.subpaths.length).toBe(1);
  expect(bbox(out)).toEqual({ x: 0, y: 0, w: 30, h: 30 });
});

test("intersect of two overlapping rects yields the overlap box", () => {
  const doc = newDoc();
  const a = createRect(doc, 0, 0, 20, 20);
  const b = createRect(doc, 10, 10, 20, 20);
  const out = booleanOp(doc, [a, b], "intersect");
  expect(bbox(out)).toEqual({ x: 10, y: 10, w: 10, h: 10 });
});

test("subtract a fully-enclosed rect makes a hole (two rings)", () => {
  const doc = newDoc();
  const outer = createRect(doc, 0, 0, 30, 30);
  const inner = createRect(doc, 10, 10, 10, 10);
  const out = booleanOp(doc, [outer, inner], "subtract");
  expect(out.subpaths.length).toBe(2); // outer ring + hole
  expect(bbox(out)).toEqual({ x: 0, y: 0, w: 30, h: 30 });
});

test("booleanOp needs ≥2 inputs", () => {
  const doc = newDoc();
  const a = createRect(doc, 0, 0, 10, 10);
  expect(booleanOp(doc, [], "union")).toBeNull();
  expect(booleanOp(doc, [a], "union")).toBeNull();
});

test("booleanOp retains unknown-operation and empty-intersection results", () => {
  const doc = newDoc();
  const a = createRect(doc, 0, 0, 10, 10);
  const b = createRect(doc, 20, 20, 10, 10);
  expect(booleanOp(doc, [a, b], "unknown")).toBeNull();
  expect(booleanOp(doc, [a, b], "intersect")).toBeNull();
});

test("polygons and stars participate in boolean operations", () => {
  const doc = newDoc();
  const star = createPolygon(doc, 0, 0, 40, 40, 5, true, 0.45);
  const rect = createRect(doc, 20, 0, 40, 40);
  expect(canBoolean(star)).toBe(true);
  expect(flatten(star)?.[0]).toHaveLength(11);
  const out = booleanOp(doc, [star, rect], "union");
  expect(out).not.toBeNull();
  expect(out?.subpaths.length).toBeGreaterThanOrEqual(1);
});
