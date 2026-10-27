import { expect, test } from "bun:test";
import { Box } from "../../gui/internal/widgets/box.ts";
import { PaintExtentIndex } from "./paint-extent-index.ts";
import { RetainedScene } from "./retained-scene.ts";
import type { PaintExtent } from "./paint-extent.ts";
import type { Rect, WidgetId } from "./types.ts";

const rect = (left: number, top: number, width: number, height: number): Rect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

test("a paint cull queries intersecting siblings without scanning the child list", () => {
  const a = new Box(),
    b = new Box(),
    c = new Box();
  const root = new Box().children([a, b, c]);
  const scene = new RetainedScene(root.snapshot());
  const extents = new Map<WidgetId, PaintExtent>([
    [root.id, rect(0, 0, 400, 400)],
    [a.id, rect(0, 0, 40, 40)],
    [b.id, rect(25, 25, 40, 40)],
    [c.id, rect(250, 250, 40, 40)],
  ]);
  const index = new PaintExtentIndex(scene, extents);
  try {
    expect(index.children(scene, root.id, rect(30, 30, 10, 10))).toEqual([a.id, b.id]);
    expect(index.children(scene, root.id, rect(100, 100, 10, 10))).toEqual([]);
    scene.apply([{ type: "layout", id: a.id, changes: { zIndex: 2 } }]);
    expect(index.children(scene, root.id, rect(30, 30, 10, 10))).toEqual([b.id, a.id]);
    extents.set(a.id, rect(180, 180, 40, 40));
    index.update(a.id, root.id, extents.get(a.id));
    expect(index.children(scene, root.id, rect(30, 30, 10, 10))).toEqual([b.id]);
    index.remove(b.id);
    extents.delete(b.id);
    expect(index.children(scene, root.id, rect(30, 30, 10, 10))).toEqual([]);
  } finally {
    scene.dispose();
  }
});

test("moving and disposing a subtree updates only its spatial buckets", () => {
  const leaf = new Box(),
    left = new Box().child(leaf),
    right = new Box();
  const root = new Box().children([left, right]);
  const scene = new RetainedScene(root.snapshot());
  const extents = new Map<WidgetId, PaintExtent>([
    [root.id, rect(0, 0, 400, 100)],
    [left.id, rect(0, 0, 100, 100)],
    [right.id, rect(200, 0, 100, 100)],
    [leaf.id, rect(20, 20, 20, 20)],
  ]);
  const index = new PaintExtentIndex(scene, extents);
  try {
    expect(index.children(scene, left.id, rect(20, 20, 20, 20))).toEqual([leaf.id]);
    scene.apply([
      { type: "children", id: left.id, children: [] },
      { type: "children", id: right.id, children: [leaf.snapshot()] },
    ]);
    index.updateChildren(left.id, scene.get(left.id).children);
    index.updateChildren(right.id, scene.get(right.id).children);
    extents.set(leaf.id, rect(220, 20, 20, 20));
    index.update(leaf.id, right.id, extents.get(leaf.id));
    expect(index.children(scene, left.id, rect(20, 20, 20, 20))).toEqual([]);
    expect(index.children(scene, right.id, rect(220, 20, 20, 20))).toEqual([leaf.id]);
    index.forget(leaf.id);
    extents.delete(leaf.id);
    expect(index.children(scene, right.id, rect(220, 20, 20, 20))).toEqual([]);
    index.forget(right.id);
    expect(index.children(scene, right.id, rect(220, 20, 20, 20))).toBeNull();
    expect(
      index.canUpdateChildren(
        root.id,
        Array.from({ length: 129 }, (_, id) => id),
      ),
    ).toBe(false);
  } finally {
    scene.dispose();
  }
});
