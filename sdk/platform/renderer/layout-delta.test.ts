import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type LaidOutNode, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { diffLaidOut, scrollShift, shiftLaidOut } from "./layout-delta.ts";
import { plainEqual } from "./plain-equal.ts";
import type { Rect, WidgetId } from "./types.ts";

const environment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 320,
    viewportHeight: 480,
    containingWidth: 320,
    containingHeight: 480,
    fontSize: 20,
    characterWidth: 10,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 20 },
  measureText: (text, style, width) => ({
    width: Math.min(width ?? Infinity, (text.length * Number(style.size)) / 2),
    height: Number(style.size),
  }),
  inlineParagraph: (value, style, width, _styled, ranges) => ({
    height: Number(style.size),
    ranges: ranges.map(({ start, end }) => [
      {
        left: (start * Number(style.size)) / 2,
        top: 0,
        width: ((end - start) * Number(style.size)) / 2,
        height: Number(style.size),
      },
    ]),
    placeholders: [],
  }),
};

const rect = (left: number, top: number, width: number, height: number): Rect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

function laidOut(scene: RetainedScene, layout: SceneLayout): Map<WidgetId, LaidOutNode> {
  const out = new Map<WidgetId, LaidOutNode>();
  scene.walk((node) => out.set(node.id, layout.get(node.id)));
  return out;
}

test("a delta carries new and changed nodes, removed ids and moved viewports", () => {
  const base = { transform: [1, 0, 0, 1, 0, 0] } as unknown as LaidOutNode;
  const a = { ...base, id: 1, rect: rect(0, 0, 10, 10) } as LaidOutNode;
  const b = { ...base, id: 2, rect: rect(0, 10, 10, 10) } as LaidOutNode;
  const c = { ...base, id: 3, rect: rect(0, 20, 10, 10) } as LaidOutNode;
  const delta = diffLaidOut(
    new Map([
      [1, a],
      [2, b],
    ]),
    new Map([
      [1, { ...a }],
      [3, c],
    ]),
    new Map([[9, rect(0, 0, 5, 5)]]),
    new Map([[9, rect(0, 0, 6, 5)]]),
  );
  expect(delta.changed.map((node) => node.id)).toEqual([3]);
  expect(delta.removed).toEqual([2]);
  expect(delta.viewports).toEqual([[9, rect(0, 0, 6, 5)]]);
  expect(delta.removedViewports).toEqual([]);
});

test("a shifted node keeps its paint transform's origin on its box", () => {
  const node = {
    id: 1,
    rect: rect(10, 20, 100, 50),
    contentRect: rect(12, 22, 96, 46),
    textRect: rect(12, 22, 40, 20),
    transform: [2, 0, 0, 2, -60, -45],
  } as unknown as LaidOutNode;
  const moved = shiftLaidOut(node, 5, -40);
  expect(moved.rect).toEqual(rect(15, -20, 100, 50));
  expect(moved.contentRect).toEqual(rect(17, -18, 96, 46));
  expect(moved.textRect).toEqual(rect(17, -18, 40, 20));
  // A scale about the box's centre: the centre moved by (5, -40).
  const [a, , , d, e, f] = moved.transform;
  const cx = 15 + 50,
    cy = -20 + 25;
  expect(a * cx + e).toBeCloseTo(cx);
  expect(d * cy + f).toBeCloseTo(cy);
  expect(shiftLaidOut(node, 0, 0)).toBe(node);
});

test("a node moves with every strict ancestor's scroll, not its own", () => {
  const parents = new Map<WidgetId, WidgetId | null>([
    [1, null],
    [2, 1],
    [3, 2],
  ]);
  const offsets = new Map([
    [1, { left: 0, top: 30 }],
    [3, { left: 7, top: 7 }],
  ]);
  const shift = (id: WidgetId) =>
    scrollShift(
      id,
      (current) => parents.get(current) ?? null,
      (current) => offsets.get(current),
    );
  expect(shift(1)).toEqual({ dx: 0, dy: 0 });
  expect(shift(3)).toEqual({ dx: 0, dy: -30 });
});

test("layout at a scroll offset is the scroll-free layout shifted (the threaded identity)", () => {
  // Nested scrollers, a transformed child and inline runs: what a layout
  // worker relies on to lay out scroll-free while main scrolls (#1974).
  const transformed = new Box().w(40).h(40);
  const inner = new Box()
    .h(80)
    .scrollY()
    .children(Array.from({ length: 6 }, (_, i) => new Text(`inner row ${String(i)}`)));
  const inline = new Box().children([
    new Text("one").style("inline"),
    new Text("two").style("inline"),
  ]);
  const outer = new Box()
    .w(300)
    .h(200)
    .scrollY()
    .children([
      ...Array.from({ length: 10 }, (_, i) => new Text(`row ${String(i)}`)),
      transformed,
      inner,
      inline,
    ]);
  const root = new Box().w(320).h(480).child(outer);
  const scene = new RetainedScene(root.snapshot());
  scene.apply([{ type: "paint", id: transformed.id, changes: { transform: { scaleX: 2 } } }]);
  const offsets = new Map([
    [outer.id, { left: 0, top: 120 }],
    [inner.id, { left: 0, top: 25 }],
  ]);
  const free = new SceneLayout();
  const scrolled = new SceneLayout();
  try {
    free.flush(scene, environment);
    scrolled.flush(scene, { ...environment, scrollOffset: (id) => offsets.get(id) });
    const parent = (id: WidgetId) => (scene.has(id) ? scene.get(id).parent : null);
    const freeNodes = laidOut(scene, free);
    let compared = 0;
    for (const [id, node] of laidOut(scene, scrolled)) {
      const { dx, dy } = scrollShift(id, parent, (current) => offsets.get(current));
      const placed = shiftLaidOut(
        requireFixture(freeNodes.get(id), "layout-delta.test.ts:157: expected freeNodes.get(id)"),
        dx,
        dy,
      );
      expect(plainEqual(placed, node)).toBe(true);
      compared++;
    }
    expect(compared).toBe(scene.size);
    // It moved something: the identity is not vacuous.
    expect(scrolled.get(transformed.id).rect.top).toBe(free.get(transformed.id).rect.top - 120);
  } finally {
    free.dispose();
    scrolled.dispose();
  }
});
