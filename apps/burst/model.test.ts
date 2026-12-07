import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { test, expect } from "bun:test";
import {
  objectStepName,
  objectsStepName,
  reorderStepName,
  newDoc,
  allocId,
  allObjects,
  bbox,
  unionBox,
  snapPx,
  hitBox,
  createRect,
  createEllipse,
  createPolygon,
  polygonVertices,
  createLine,
  createPath,
  createText,
  createBitmap,
  makeLinearFill,
  convertFill,
  makeEffect,
  addEffect,
  removeEffect,
  moveEffect,
  styleFromObject,
  applyStyle,
  addStyle,
  alignInDoc,
  groupObjects,
  ungroupObject,
  addLayer,
  removeLayer,
  moveLayer,
  addSlice,
  removeSlice,
  createSymbolFromSelection,
  createInstance,
  findSymbol,
  boxesIntersect,
  objectsInRect,
  alignObjects,
  distributeObjects,
  normalizeBox,
  constrainBox,
  constrainLineAngle,
  constrainResizeBox,
  computeSnapGuides,
  cloneObject,
  flipObjects,
  sampleColorAt,
  topmostDeepAt,
  syncAncestors,
  addObject,
  findById,
  removeById,
  topmostAt,
  moveObj,
  setBox,
  reorder,
  DOC_VERSION,
} from "./model.ts";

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

test("shape factories allocate ids and carry fill/stroke defaults", () => {
  const doc = newDoc();
  const r = createRect(doc, 1, 2, 3, 4, 2);
  expect(r.kind).toBe("rect");
  expect(r.rx).toBe(2);
  expect(r.fill.type).toBe("solid");
  expect(r.stroke.width).toBe(1);
  const e = createEllipse(doc, 0, 0, 5, 5);
  expect(e.id).toBe(r.id + 1);
  const l = createLine(doc, 10, 10, 4, 2);
  expect(l.fill).toBeNull();
  expect(bbox(l)).toEqual({ x: 4, y: 2, w: 6, h: 8 });
});

test("normalizeBox produces positive extents from any drag direction", () => {
  expect(normalizeBox(10, 10, 4, 2)).toEqual({ x: 4, y: 2, w: 6, h: 8 });
});

test("addObject / findById / removeById round-trip", () => {
  const doc = newDoc();
  const r = addObject(doc, createRect(doc, 0, 0, 10, 10));
  expect(findById(doc, r.id)?.obj).toBe(r);
  expect(removeById(doc, r.id)).toBe(true);
  expect(findById(doc, r.id)).toBeNull();
});

test("topmostAt returns the front-most hit and skips hidden layers", () => {
  const doc = newDoc();
  const a = addObject(doc, createRect(doc, 0, 0, 20, 20));
  const b = addObject(doc, createRect(doc, 5, 5, 20, 20));
  expect(topmostAt(doc, 10, 10)).toBe(b); // b drawn later → on top
  expect(topmostAt(doc, 2, 2)).toBe(a); // only a covers this point
  expect(topmostAt(doc, 100, 100)).toBeNull();
  doc.layers[0].visible = false;
  expect(topmostAt(doc, 10, 10)).toBeNull();
});

test("moveObj shifts boxes and line endpoints", () => {
  const doc = newDoc();
  const l = createLine(doc, 0, 0, 10, 4);
  moveObj(l, 3, 5);
  expect([l.x, l.y, l.x2, l.y2]).toEqual([3, 5, 13, 9]);
});

test("setBox maps line endpoints proportionally", () => {
  const doc = newDoc();
  const l = createLine(doc, 0, 0, 10, 10);
  setBox(l, { x: 0, y: 0, w: 20, h: 20 });
  expect([l.x2, l.y2]).toEqual([20, 20]);
});

test("createPath derives its bbox from points and moves/scales them", () => {
  const doc = newDoc();
  const p = createPath(doc, [
    { x: 10, y: 10 },
    { x: 30, y: 50 },
    { x: 20, y: 40 },
  ]);
  expect(bbox(p)).toEqual({ x: 10, y: 10, w: 20, h: 40 });
  moveObj(p, 5, 5);
  expect(p.points[0]).toEqual({ x: 15, y: 15 });
  setBox(p, { x: 15, y: 15, w: 40, h: 80 }); // double size
  expect(p.points[1]).toEqual({ x: 55, y: 95 });
});

test("path bézier handles move + scale with the path", () => {
  const doc = newDoc();
  const p = createPath(doc, [
    { x: 0, y: 0, h2: [10, 0] },
    { x: 20, y: 0, h1: [10, 0] },
  ]);
  expect(p.points[0].h2).toEqual([10, 0]);
  moveObj(p, 5, 5);
  expect(p.points[0].h2).toEqual([15, 5]);
  expect(p.points[1].h1).toEqual([15, 5]);
});

test("createText carries text + font defaults", () => {
  const doc = newDoc();
  const t = createText(doc, 5, 5, "hi", 24);
  expect(t.kind).toBe("text");
  expect(t.text).toBe("hi");
  expect(t.size).toBe(24);
  expect(t.fill.type).toBe("solid");
  expect(t.stroke).toBeNull();
});

test("createBitmap embeds a src and has no fill/stroke", () => {
  const doc = newDoc();
  const b = createBitmap(doc, 0, 0, 32, 32, "data:image/png;base64,AAAA");
  expect(b.kind).toBe("bitmap");
  expect(b.src).toContain("base64");
  expect(b.fill).toBeNull();
});

test("convertFill preserves a representative color across types", () => {
  const solid = { type: "solid", color: "#ff0000" };
  const lin = convertFill(solid, "linear");
  expect(lin.type).toBe("linear");
  if (lin.type === "solid") throw new Error("linear-fill fixture must have gradient stops");
  expect(lin.stops[0].color).toBe("#ff0000");
  const back = convertFill(lin, "solid");
  expect(back).toEqual({ type: "solid", color: "#ff0000" });
  expect(makeLinearFill().stops).toHaveLength(2);
});

test("effect stack: add / move / remove", () => {
  const doc = newDoc();
  const r = createRect(doc, 0, 0, 10, 10);
  addEffect(r, "shadow");
  addEffect(r, "blur");
  expect(r.effects.map((e) => e.type)).toEqual(["shadow", "blur"]);
  moveEffect(r, 0, 1);
  expect(r.effects.map((e) => e.type)).toEqual(["blur", "shadow"]);
  moveEffect(r, 0, -1); // already top → no-op
  expect(r.effects.map((e) => e.type)).toEqual(["blur", "shadow"]);
  removeEffect(r, 0);
  expect(r.effects.map((e) => e.type)).toEqual(["shadow"]);
  expect(makeEffect("glow").color).toBeDefined();
});

test("styles: capture, register (dedup by name), and apply", () => {
  const doc = newDoc();
  const a = createRect(doc, 0, 0, 10, 10);
  a.fill = { type: "solid", color: "#abcdef" };
  addEffect(a, "glow");
  const style = addStyle(doc, styleFromObject("Pop", a));
  expect(doc.styles).toHaveLength(1);
  addStyle(doc, styleFromObject("Pop", a)); // same name replaces
  expect(doc.styles).toHaveLength(1);

  const b = createEllipse(doc, 0, 0, 5, 5);
  applyStyle(b, style);
  expect(b.fill.color).toBe("#abcdef");
  expect(b.effects).toHaveLength(1);
  expect(b.styleRef).toBe("Pop");
  // Deep clone — mutating b must not touch the stored style.
  b.fill.color = "#000000";
  expect(doc.styles[0].fill.color).toBe("#abcdef");
});

test("alignInDoc positions an object against the document bounds", () => {
  const doc = newDoc(200, 100);
  const r = createRect(doc, 10, 10, 40, 20);
  alignInDoc(r, doc, "right");
  expect(bbox(r).x).toBe(160); // 200 - 40
  alignInDoc(r, doc, "hcenter");
  expect(bbox(r).x).toBe(80); // (200-40)/2
  alignInDoc(r, doc, "bottom");
  expect(bbox(r).y).toBe(80); // 100 - 20
  // Lines move by delta (geometry preserved, not boxed).
  const l = createLine(doc, 0, 0, 30, 10);
  alignInDoc(l, doc, "right");
  expect([l.x, l.x2]).toEqual([170, 200]);
});

test("boxesIntersect + objectsInRect select overlapping objects", () => {
  expect(boxesIntersect({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 })).toBe(true);
  expect(boxesIntersect({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 0, w: 5, h: 5 })).toBe(false);
  const doc = newDoc();
  const a = addObject(doc, createRect(doc, 0, 0, 20, 20));
  addObject(doc, createRect(doc, 100, 100, 20, 20));
  const hit = objectsInRect(doc, { x: -5, y: -5, w: 30, h: 30 });
  expect(hit).toEqual([a]);
});

test("alignObjects aligns the group to its union", () => {
  const doc = newDoc();
  const a = createRect(doc, 0, 0, 10, 10);
  const b = createRect(doc, 40, 20, 20, 20);
  alignObjects([a, b], "left");
  expect(bbox(a).x).toBe(0);
  expect(bbox(b).x).toBe(0);
  alignObjects([a, b], "top");
  expect(bbox(a).y).toBe(0);
  expect(bbox(b).y).toBe(0);
});

test("distributeObjects equalizes horizontal gaps", () => {
  const doc = newDoc();
  const a = createRect(doc, 0, 0, 10, 10); // ends at 10
  const b = createRect(doc, 15, 0, 10, 10); // middle, will move
  const c = createRect(doc, 100, 0, 10, 10); // starts at 100
  distributeObjects([a, b, c], "h");
  // gap = (100 - 10 - 10) / 2 = 40 → b sits at x = 10 + 40 = 50
  expect(bbox(b).x).toBe(50);
  // outermost untouched
  expect(bbox(a).x).toBe(0);
  expect(bbox(c).x).toBe(100);
});

test("group / ungroup wraps and unwraps objects, box is the union", () => {
  const doc = newDoc();
  const a = addObject(doc, createRect(doc, 0, 0, 20, 20));
  const b = addObject(doc, createRect(doc, 40, 30, 20, 20));
  const g = groupObjects(doc, [a, b]);
  expect(g.kind).toBe("group");
  expect(bbox(g)).toEqual({ x: 0, y: 0, w: 60, h: 50 });
  // The group replaced its members at the top level.
  expect(doc.layers[0].objects).toEqual([g]);
  // Moving the group moves the children (absolute coords).
  moveObj(g, 10, 5);
  expect(a.x).toBe(10);
  expect(b.y).toBe(35);
  // Ungroup restores the children in place.
  const ids = ungroupObject(doc, g.id);
  expect(ids).toEqual([a.id, b.id]);
  expect(doc.layers[0].objects).toEqual([a, b]);
});

test("groupObjects refuses fewer than two objects", () => {
  const doc = newDoc();
  const a = addObject(doc, createRect(doc, 0, 0, 10, 10));
  expect(groupObjects(doc, [a])).toBeNull();
});

test("setBox scales a group's children proportionally", () => {
  const doc = newDoc();
  const a = addObject(doc, createRect(doc, 0, 0, 20, 20));
  const b = addObject(doc, createRect(doc, 20, 0, 20, 20));
  const g = groupObjects(doc, [a, b]); // box 0,0,40,20
  setBox(g, { x: 0, y: 0, w: 80, h: 20 }); // double width
  expect(b.x).toBe(40);
  expect(b.w).toBe(40);
});

test("layers: add / move / remove (never the last)", () => {
  const doc = newDoc();
  const l2 = addLayer(doc);
  expect(doc.layers).toHaveLength(2);
  expect(doc.layers[1]).toBe(l2);
  expect(moveLayer(doc, l2.id, -1)).toBe(true); // l2 down to index 0
  expect(doc.layers[0]).toBe(l2);
  expect(removeLayer(doc, l2.id)).toBe(true);
  expect(doc.layers).toHaveLength(1);
  expect(removeLayer(doc, doc.layers[0].id)).toBe(false); // can't remove last
});

test("slices: add (rounded) + remove", () => {
  const doc = newDoc();
  const s = addSlice(doc, { x: 1.4, y: 2.6, w: 10.2, h: 20.8 }, "Hero");
  expect(s.name).toBe("Hero");
  expect([s.x, s.y, s.w, s.h]).toEqual([1, 3, 10, 21]);
  expect(doc.slices).toHaveLength(1);
  expect(removeSlice(doc, s.id)).toBe(true);
  expect(doc.slices).toHaveLength(0);
});

test("createSymbolFromSelection normalizes children to origin + makes an instance", () => {
  const doc = newDoc();
  const a = createRect(doc, 30, 40, 20, 20);
  const b = createRect(doc, 60, 50, 20, 20); // union: x30 y40 w50 h30
  const { symbol, instance } = requiredFixtureValue(
    createSymbolFromSelection(doc, [a, b], "Btn"),
    "two rectangles create a symbol",
  );
  expect(symbol.name).toBe("Btn");
  expect(symbol.w).toBe(50);
  expect(symbol.h).toBe(30);
  // children offset to origin: first rect was at (30,40) → (0,0)
  expect(symbol.children[0].x).toBe(0);
  expect(symbol.children[0].y).toBe(0);
  expect(symbol.children[1].x).toBe(30);
  // instance sits where the selection was, references the symbol
  expect(instance.kind).toBe("instance");
  expect(instance.symbolId).toBe(symbol.id);
  expect(bbox(instance)).toEqual({ x: 30, y: 40, w: 50, h: 30 });
  expect(findSymbol(doc, symbol.id)).toBe(symbol);
});

test("createInstance is a box-shaped object", () => {
  const doc = newDoc();
  const inst = createInstance(doc, 99, 5, 6, 40, 30);
  expect(bbox(inst)).toEqual({ x: 5, y: 6, w: 40, h: 30 });
  moveObj(inst, 10, 0);
  expect(inst.x).toBe(15);
});

test("reorder moves an object within its layer", () => {
  const doc = newDoc();
  const a = addObject(doc, createRect(doc, 0, 0, 1, 1));
  const b = addObject(doc, createRect(doc, 0, 0, 1, 1));
  reorder(doc, a.id, "front");
  expect(doc.layers[0].objects[1]).toBe(a);
  reorder(doc, a.id, "back");
  expect(doc.layers[0].objects[0]).toBe(a);
  expect(doc.layers[0].objects[1]).toBe(b);
});

test("history step names for objects and z-order", () => {
  expect(objectStepName({ kind: "rect" })).toBe("Rectangle");
  expect(objectStepName({ kind: "rect", name: "Logo" })).toBe("Logo");
  expect(objectStepName({ kind: "polygon" })).toBe("Polygon");
  expect(objectStepName({ kind: "bitmap" })).toBe("Image");
  expect(objectStepName({ kind: "mystery" })).toBe("Object");
  expect(objectsStepName([{ kind: "ellipse" }])).toBe("Ellipse");
  expect(objectsStepName([{ kind: "ellipse" }, { kind: "text" }])).toBe("2 objects");
  expect(reorderStepName("front")).toBe("Bring to Front");
  expect(reorderStepName("down")).toBe("Send Backward");
});

test("bevel, inner-shadow and contrast adjust effects have sane defaults", () => {
  const bevel = makeEffect("bevel");
  expect(bevel).toEqual({ type: "bevel", mode: "inner", depth: 4, soft: 2, angle: 135 });
  const inner = makeEffect("inner-shadow");
  expect(inner).toMatchObject({ type: "shadow", inner: true });
  const adjust = makeEffect("adjust");
  expect(adjust).toEqual({ type: "adjust", brightness: 1, contrast: 1, saturation: 1 });
});

test("createPolygon builds stars and regular polygons with expected vertex counts", () => {
  const doc = newDoc();
  const star = createPolygon(doc, 0, 0, 100, 100, 5, true, 0.5);
  expect(star.kind).toBe("polygon");
  expect(polygonVertices(star)).toHaveLength(10);
  const hex = createPolygon(doc, 0, 0, 80, 80, 6, false);
  expect(polygonVertices(hex)).toHaveLength(6);
});

test("subselect finds nested group children and syncs parent bounds", () => {
  const doc = newDoc();
  const a = addObject(doc, createRect(doc, 10, 10, 20, 20));
  const b = addObject(doc, createRect(doc, 40, 10, 20, 20));
  const g = requiredFixtureValue(groupObjects(doc, [a, b]), "group");
  expect(topmostDeepAt(doc, 15, 15)).toBe(a);
  const found = requiredFixtureValue(findById(doc, a.id), "nested child");
  expect(found.parents).toEqual([g]);
  moveObj(a, -10, 0);
  syncAncestors(found.parents);
  expect(g.x).toBe(0);
  expect(g.w).toBe(60);
});

test("sampleColorAt reads solid fills, gradient stops, strokes and canvas bg", () => {
  const doc = newDoc(100, 100);
  doc.bg = "#fefefe";
  const r = addObject(doc, createRect(doc, 10, 10, 20, 20));
  r.fill = { type: "solid", color: "#cc3300" };
  const l = addObject(doc, createLine(doc, 50, 10, 80, 10));
  l.stroke = { color: "#112233", width: 2 };
  expect(sampleColorAt(doc, 15, 15)).toEqual({ color: "#cc3300", source: "Rectangle" });
  expect(sampleColorAt(doc, 60, 10)).toEqual({ color: "#112233", source: "Line" });
  expect(sampleColorAt(doc, 95, 95)).toEqual({ color: "#fefefe", source: "Canvas" });
});

test("cloneObject allocates fresh ids for nested children and shifts coordinates", () => {
  const doc = newDoc();
  const a = addObject(doc, createRect(doc, 0, 0, 10, 10));
  const b = addObject(doc, createRect(doc, 20, 0, 10, 10));
  const g = requiredFixtureValue(groupObjects(doc, [a, b]), "group");
  const copy = cloneObject(doc, g, 15, 5);
  expect(copy.id).not.toBe(g.id);
  expect(copy.children?.[0]?.id).not.toBe(a.id);
  expect(copy.children?.[0]?.x).toBe(15);
  expect(copy.children?.[0]?.y).toBe(5);
});

test("flipObjects mirrors objects horizontally and vertically", () => {
  const doc = newDoc();
  const a = createRect(doc, 0, 0, 10, 10);
  const b = createRect(doc, 30, 0, 10, 10);
  flipObjects([a, b], "h");
  expect(a.x).toBe(30);
  expect(b.x).toBe(0);
  const line = createLine(doc, 0, 0, 10, 20);
  flipObjects([line], "v");
  expect([line.y, line.y2]).toEqual([20, 0]);
});

test("constrain helpers and smart snap guides compute exact geometry", () => {
  expect(constrainBox(10, 10, 30, 60)).toEqual({ x: 10, y: 10, w: 50, h: 50 });
  const diag = constrainLineAngle(0, 0, 100, 10);
  expect(Math.round(diag.y)).toBe(0);
  const resized = constrainResizeBox({ x: 0, y: 0, w: 40, h: 20 }, "se", {
    x: 0,
    y: 0,
    w: 80,
    h: 25,
  });
  expect(resized).toEqual({ x: 0, y: 0, w: 80, h: 40 });

  const doc = newDoc(200, 100);
  const stationary = addObject(doc, createRect(doc, 40, 20, 40, 20));
  const moving = addObject(doc, createRect(doc, 42, 60, 40, 20));
  const snap = computeSnapGuides(doc, new Set([moving.id]), bbox(moving), 5);
  expect(snap.dx).toBe(-2); // aligns left edge to stationary.x = 40
  expect(snap.guides.some((g) => g.axis === "x" && g.at === stationary.x)).toBe(true);
});
