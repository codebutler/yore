import { test, expect } from "bun:test";
import {
  newDoc,
  allocId,
  allObjects,
  bbox,
  unionBox,
  snapPx,
  hitBox,
  DOC_VERSION,
} from "./model.js";

test("newDoc creates a versioned blank doc with one layer", () => {
  const doc = newDoc(200, 100);
  expect(doc.version).toBe(DOC_VERSION);
  expect(doc.width).toBe(200);
  expect(doc.height).toBe(100);
  expect(doc.layers).toHaveLength(1);
  expect(doc.layers[0].objects).toHaveLength(0);
});

test("newDoc clamps and rounds dimensions", () => {
  const doc = newDoc(0, 10.6);
  expect(doc.width).toBe(1);
  expect(doc.height).toBe(11);
});

test("allocId hands out monotonic ids and advances nextId", () => {
  const doc = newDoc();
  const a = allocId(doc);
  const b = allocId(doc);
  expect(b).toBe(a + 1);
  expect(doc.nextId).toBe(b + 1);
});

test("allObjects walks groups depth-first, bottom-to-top", () => {
  const doc = newDoc();
  const child = { id: 10, kind: "rect", x: 0, y: 0, w: 5, h: 5 };
  const group = { id: 11, kind: "group", x: 0, y: 0, w: 5, h: 5, children: [child] };
  doc.layers[0].objects.push(group);
  const ids = allObjects(doc).map((o) => o.id);
  expect(ids).toEqual([11, 10]);
});

test("bbox of a rect is its box; of a line is the normalized span", () => {
  expect(bbox({ kind: "rect", x: 3, y: 4, w: 10, h: 6 })).toEqual({ x: 3, y: 4, w: 10, h: 6 });
  expect(bbox({ kind: "line", x: 10, y: 20, x2: 4, y2: 5 })).toEqual({ x: 4, y: 5, w: 6, h: 15 });
});

test("unionBox covers all members and is null for empty", () => {
  expect(unionBox([])).toBeNull();
  const u = unionBox([
    { kind: "rect", x: 0, y: 0, w: 10, h: 10 },
    { kind: "rect", x: 20, y: 5, w: 10, h: 10 },
  ]);
  expect(u).toEqual({ x: 0, y: 0, w: 30, h: 15 });
});

test("snapPx rounds to the integer grid", () => {
  expect(snapPx(4.4)).toBe(4);
  expect(snapPx(4.6)).toBe(5);
});

test("hitBox respects padding", () => {
  const box = { x: 0, y: 0, w: 10, h: 10 };
  expect(hitBox(box, 5, 5)).toBe(true);
  expect(hitBox(box, 11, 5)).toBe(false);
  expect(hitBox(box, 11, 5, 2)).toBe(true);
});
