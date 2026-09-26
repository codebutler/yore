import { describe, expect, test } from "bun:test";
import {
  snap,
  absoluteRect,
  flowIndex,
  flowInsertion,
  dropTarget,
  hitItem,
  isWithin,
  parentsOf,
  hitHandle,
  applyResize,
  marqueeHits,
  clampMove,
  clampSharedDelta,
  nudge,
  alignLeft,
  alignRight,
  alignTop,
  alignBottom,
  alignCenterH,
  alignCenterV,
  alignToGrid,
  sameWidth,
  sameHeight,
  sameBoth,
  sizeToGrid,
  distributeH,
  distributeV,
  increaseSpacingH,
  increaseSpacingV,
  decreaseSpacingH,
  decreaseSpacingV,
  removeSpacingH,
  removeSpacingV,
  centerInSurface,
  type DesignItem,
  type DesignHandle,
} from "./design-surface-geom.ts";

const item = (id: string, patch: Partial<DesignItem> = {}): DesignItem =>
  Object.freeze({ id, x: 20, y: 30, width: 40, height: 20, ...patch });
const bounds = { x: 0, y: 0, width: 200, height: 150 };
const options = { min: 5, bounds, snap: 0 };

test("snap rounds to nearest, handles negatives and bypasses disabled grids", () => {
  expect([snap(14, 10), snap(16, 10), snap(15, 10)]).toEqual([10, 20, 20]);
  expect([snap(-16, 10), snap(-14, 10), snap(-15, 10)]).toEqual([-20, -10, -10]);
  expect(snap(-1, 10)).toBe(0);
  expect(snap(1.26, 0.5)).toBe(1.5);
  expect(snap(-12.5, 0)).toBe(-12.5);
  expect(snap(12.5, -1)).toBe(12.5);
  expect(Object.is(snap(-1, 10), 0)).toBe(true);
  expect(Object.is(snap(-5, 10), 0)).toBe(true);
  expect(Number.isNaN(snap(Number.NaN, 10))).toBe(true);
  expect(Number.isNaN(snap(Number.NaN, 0))).toBe(true);
});

const handles: [DesignHandle, number, number][] = [
  ["nw", 20, 30],
  ["n", 40, 30],
  ["ne", 60, 30],
  ["e", 60, 40],
  ["se", 60, 50],
  ["s", 40, 50],
  ["sw", 20, 50],
  ["w", 20, 40],
];
for (const [handle, x, y] of handles) {
  test(`hitHandle ${handle} uses caller tolerance`, () => {
    expect(hitHandle(item("a"), x, y, 0)).toBe(handle);
    expect(hitHandle(item("a"), x + 3, y + 3, 2)).toBeNull();
    expect(hitHandle(item("a"), x + 3, y + 3, 4)).toBe(handle);
  });
}

test("handle hits are deterministic for zero-size rects and negative coordinates", () => {
  expect(hitHandle(item("a", { x: -5, y: -6, width: 0, height: 0 }), -5, -6, 4)).toBe("nw");
  expect(hitHandle(item("a"), 40, 40, 2)).toBeNull();
  expect(hitHandle(item("a"), 20, 30, -1)).toBeNull();
});

const resized: [DesignHandle, number, number, number, number][] = [
  ["nw", 23, 34, 37, 16],
  ["n", 20, 34, 40, 16],
  ["ne", 20, 34, 43, 16],
  ["e", 20, 30, 43, 20],
  ["se", 20, 30, 43, 24],
  ["s", 20, 30, 40, 24],
  ["sw", 23, 30, 37, 24],
  ["w", 23, 30, 37, 20],
];
for (const [handle, x, y, width, height] of resized) {
  test(`resize ${handle} anchors the opposite edge`, () => {
    expect(applyResize(handle, item("a"), 3, 4, options)).toEqual(
      item("a", { x, y, width, height }),
    );
  });
}

test("resize clamps crossing edges at minima and never flips", () => {
  const a = item("a", { minWidth: 12, minHeight: 8 });
  expect(applyResize("nw", a, 100, 100, options)).toEqual({
    ...a,
    x: 48,
    y: 42,
    width: 12,
    height: 8,
  });
  expect(applyResize("se", a, -100, -100, options)).toEqual({ ...a, width: 12, height: 8 });
  expect(applyResize("nw", a, -100, -100, options)).toEqual({
    ...a,
    x: 0,
    y: 0,
    width: 60,
    height: 50,
  });
  expect(applyResize("se", a, 1000, 1000, options)).toEqual({ ...a, width: 180, height: 120 });
});

test("resize snaps edges to nearest before constraints, with negative bounds", () => {
  const a = item("a", { x: -23, y: -17 });
  const result = applyResize("nw", a, -3, -9, {
    ...options,
    snap: 10,
    bounds: { x: -100, y: -100, width: 200, height: 200 },
  });
  expect(result).toEqual({ ...a, x: -30, y: -30, width: 47, height: 33 });
  const b = item("b", { x: 3, y: 7 });
  expect(
    applyResize("se", b, 3, 0, { ...options, snap: 10, bounds: { ...bounds, width: 48 } }),
  ).toEqual({ ...b, width: 45, height: 23 });
});

test("zero motion preserves identity without normalizing off-grid or oversized items", () => {
  const a = item("a", { x: -3, width: 300 });
  expect(applyResize("se", a, 0, 0, { ...options, snap: 10 })).toBe(a);
  expect(applyResize("e", a, 0, 10, options)).toBe(a);
  expect(clampMove([a], 0, 0, bounds)[0]).toBe(a);
  const zero = item("z", { width: 0, height: 0 });
  expect(applyResize("se", zero, 0, 0, options)).toBe(zero);
  expect(applyResize("se", zero, 3, 2, { ...options, aspectLocked: true })).toMatchObject({
    width: 5,
    height: 5,
  });
});

test("resize preserves minima when the surface is smaller than the item", () => {
  const a = item("a", { x: 0, y: 0, minWidth: 30, minHeight: 20 });
  expect(
    applyResize("se", a, 20, 20, { ...options, bounds: { x: 0, y: 0, width: 10, height: 10 } }),
  ).toEqual({ ...a, width: 30 });
});

test("aspect resize handles corners, side centering, bounds, minima and crossing", () => {
  const a = item("a");
  const locked = { ...options, aspectLocked: true };
  expect(applyResize("se", a, 20, 1, locked)).toEqual({ ...a, width: 60, height: 30 });
  expect(applyResize("nw", a, 20, 1, locked)).toEqual({
    ...a,
    x: 40,
    y: 40,
    width: 20,
    height: 10,
  });
  expect(applyResize("e", a, 20, 0, locked)).toEqual({ ...a, y: 25, width: 60, height: 30 });
  expect(applyResize("n", a, 0, -10, locked)).toEqual({
    ...a,
    x: 10,
    y: 20,
    width: 60,
    height: 30,
  });
  expect(applyResize("se", a, 1000, 1, locked)).toEqual({ ...a, width: 180, height: 90 });
  expect(applyResize("nw", a, 1000, 1000, locked)).toEqual({
    ...a,
    x: 50,
    y: 45,
    width: 10,
    height: 5,
  });
  expect(applyResize("se", item("b", { minHeight: 40 }), -10, -10, locked)).toMatchObject({
    width: 80,
    height: 40,
  });
});

test("marquee normalizes reverse drags, includes edge contact and locked items, retains references", () => {
  const a = item("a"),
    locked = item("l", { locked: true }),
    hidden = item("h", { selectable: false });
  const hits = marqueeHits([a, locked, hidden], { x: 25, y: 35, width: -5, height: -5 });
  expect(hits).toEqual([a, locked]);
  expect(hits[0]).toBe(a);
  expect(hits[1]).toBe(locked);
  expect(marqueeHits([a], { x: 0, y: 0, width: 0, height: 100 })).toEqual([]);
  expect(marqueeHits([a], { x: -20, y: -20, width: 10, height: 10 })).toEqual([]);
});

test("multi-move clamps the union with a single delta and skips ineligible entries", () => {
  const a = item("a"),
    b = item("b", { x: 130, y: 100 });
  const locked = item("l", { x: -300, locked: true });
  const hidden = item("h", { y: -300, selectable: false });
  const result = clampMove([a, b, locked, hidden], 100, 100, bounds);
  expect(result).toEqual([{ ...a, x: 50, y: 60 }, { ...b, x: 160, y: 130 }, locked, hidden]);
  expect(result[2]).toBe(locked);
  expect(result[3]).toBe(hidden);
  expect(clampMove([a, b], -100, -100, bounds)).toEqual([
    { ...a, x: 0, y: 0 },
    { ...b, x: 110, y: 70 },
  ]);
  expect(clampMove([item("wide", { width: 300 })], 100, 10, bounds)[0]).toMatchObject({
    x: 20,
    y: 40,
  });
  const edge = item("edge", { x: 160 });
  expect(clampMove([edge], 10, 0, bounds)[0]).toBe(edge);
});

test("a shared delta across frames uses each item's own bounds", () => {
  const child = item("child", { x: 70, y: 10, width: 20, height: 20 });
  const loose = item("loose", { x: 160, y: 10, width: 30, height: 20 });
  const frame = { x: 0, y: 0, width: 100, height: 80 };
  // Unioned into the frame, the loose item's x makes the box wider than the
  // frame, which would freeze the drag. Each frame still has 10px of room.
  expect(
    clampSharedDelta(
      [
        { item: child, bounds: frame },
        { item: loose, bounds },
      ],
      20,
      0,
    ),
  ).toEqual({ dx: 10, dy: 0 });
  expect(
    clampSharedDelta(
      [
        { item: child, bounds: frame },
        { item: loose, bounds },
      ],
      -20,
      0,
    ),
  ).toEqual({ dx: -20, dy: 0 });
  // No common delta: one item must move right to re-enter, the other is flush.
  expect(
    clampSharedDelta(
      [
        { item: item("out", { x: -10, width: 20 }), bounds: frame },
        { item: item("stuck", { x: 170, width: 30 }), bounds },
      ],
      5,
      0,
    ),
  ).toEqual({ dx: 0, dy: 0 });
  expect(clampSharedDelta([{ item: item("wide", { width: 300 }), bounds: frame }], 10, 4)).toEqual({
    dx: 0,
    dy: 4,
  });
  const locked = item("locked", { locked: true, x: 400 });
  expect(clampSharedDelta([{ item: locked, bounds: frame }], 10, 0)).toEqual({ dx: 0, dy: 0 });
  expect(clampSharedDelta([{ item: child, bounds: frame }], 0, 0)).toEqual({ dx: 0, dy: 0 });
});

test("nudge uses grid steps, Ctrl pixels and Shift sizing without snapping the original offset", () => {
  const a = item("a", { x: 23, y: 31 });
  const opts = { ...options, snap: 10 };
  expect(nudge([a], 1, -1, opts)).toEqual([{ ...a, x: 33, y: 21 }]);
  expect(nudge([a], 1, -1, { ...opts, ctrl: true })).toEqual([{ ...a, x: 24, y: 30 }]);
  expect(nudge([a], 1, -1, { ...opts, shift: true })).toEqual([{ ...a, width: 50, height: 10 }]);
  expect(nudge([a], 1, -1, { ...opts, shift: true, ctrl: true })).toEqual([
    { ...a, width: 41, height: 19 },
  ]);
});

for (const [name, fn, expected] of [
  ["left", alignLeft, { x: 20, y: 70 }],
  ["right", alignRight, { x: 50, y: 70 }],
  ["top", alignTop, { x: 80, y: 30 }],
  ["bottom", alignBottom, { x: 80, y: 40 }],
  ["centerH", alignCenterH, { x: 35, y: 70 }],
  ["centerV", alignCenterV, { x: 80, y: 35 }],
] as const) {
  test(`align ${name} uses first eligible anchor and retains it`, () => {
    const a = item("a"),
      b = item("b", { x: 80, y: 70, width: 10, height: 10 });
    const locked = item("l", { x: -100, locked: true });
    const result = fn([locked, a, b]);
    expect(result[0]).toBe(locked);
    expect(result[1]).toBe(a);
    expect(result[2]).toEqual({ ...b, ...expected });
    expect(fn(result)[2]).toBe(result[2]);
  });
}

test("grid alignment and same-size preserve unaffected fields and respect minima", () => {
  const a = item("a"),
    b = item("b", { x: -16, y: 14, width: 17, height: 31 });
  expect(alignToGrid([a, b], 10)).toEqual([a, { ...b, x: -20, y: 10 }]);
  expect(alignToGrid([a], 10)[0]).toBe(a);
  expect(sameWidth([a, b])[1]).toEqual({ ...b, width: 40 });
  expect(sameHeight([a, b])[1]).toEqual({ ...b, height: 20 });
  expect(sameBoth([a, b])[1]).toEqual({ ...b, width: 40, height: 20 });
  expect(sameBoth([a, item("min", { minWidth: 60, minHeight: 50 })])[1]).toMatchObject({
    width: 60,
    height: 50,
  });
  expect(sizeToGrid([b], 10)[0]).toEqual({ ...b, width: 20, height: 30 });
  expect(
    sizeToGrid([item("min", { width: 4, height: 4, minWidth: 6, minHeight: 7 })], 10)[0],
  ).toMatchObject({ width: 6, height: 7 });
});

for (const [axis, distribute, increase, decrease, remove] of [
  ["x", distributeH, increaseSpacingH, decreaseSpacingH, removeSpacingH],
  ["y", distributeV, increaseSpacingV, decreaseSpacingV, removeSpacingV],
] as const) {
  test(`spacing on ${axis} uses edge gaps, sorted geometry and original output order`, () => {
    const a = item("a", { [axis]: -10, width: 10, height: 10 });
    const b = item("b", { [axis]: 20, width: 20, height: 20 });
    const c = item("c", { [axis]: 100, width: 30, height: 30 });
    const input = [c, a, b];
    const equal = distribute(input);
    expect(equal.map((v) => v[axis])).toEqual([100, -10, 40]);
    expect(equal[0]).toBe(c);
    expect(equal[1]).toBe(a);
    expect(increase(input, 5).map((v) => v[axis])).toEqual([110, -10, 25]);
    expect(decrease(input, 30).map((v) => v[axis])).toEqual([50, -10, 0]);
    expect(remove(input).map((v) => v[axis])).toEqual([20, -10, 0]);
    expect(distribute([c, a])[0]).toBe(c);
    expect(increase(input, 0)[2]).toBe(b);
    const touching = remove(input);
    expect(remove(touching)[0]).toBe(touching[0]);
  });
}

test("equal spacing supports overlap and centerInSurface keeps the group rigid", () => {
  const a = item("a", { x: 0 }),
    b = item("b", { x: 5 }),
    c = item("c", { x: 20 });
  expect(distributeH([a, b, c])[1]).toEqual({ ...b, x: 10 });
  expect(centerInSurface([a, c], bounds)).toEqual([
    { ...a, x: 70, y: 65 },
    { ...c, x: 90, y: 65 },
  ]);
  expect(centerInSurface([a, c], bounds, "horizontal")[0]).toEqual({ ...a, x: 70 });
  expect(centerInSurface([a, c], bounds, "vertical")[0]).toEqual({ ...a, y: 65 });
  const centered = centerInSurface([a, c], bounds);
  expect(centerInSurface(centered, bounds)[0]).toBe(centered[0]);
});

const edits = [
  (items: readonly DesignItem[]) => clampMove(items, 1, 2, bounds),
  (items: readonly DesignItem[]) => nudge(items, 1, 1, options),
  (items: readonly DesignItem[]) => nudge(items, 1, 1, { ...options, shift: true }),
  alignLeft,
  alignRight,
  alignTop,
  alignBottom,
  alignCenterH,
  alignCenterV,
  (items: readonly DesignItem[]) => alignToGrid(items, 10),
  sameWidth,
  sameHeight,
  sameBoth,
  (items: readonly DesignItem[]) => sizeToGrid(items, 10),
  distributeH,
  distributeV,
  (items: readonly DesignItem[]) => increaseSpacingH(items, 10),
  (items: readonly DesignItem[]) => increaseSpacingV(items, 10),
  (items: readonly DesignItem[]) => decreaseSpacingH(items, 10),
  (items: readonly DesignItem[]) => decreaseSpacingV(items, 10),
  removeSpacingH,
  removeSpacingV,
  (items: readonly DesignItem[]) => centerInSurface(items, bounds),
];

test("every edit accepts empty selection and preserves locked/unselectable identity in mixed selections", () => {
  const locked = item("l", { locked: true }),
    hidden = item("h", { selectable: false });
  for (const edit of edits) {
    expect(edit([])).toEqual([]);
    const result = edit([locked, item("a"), hidden, item("b", { x: 100 })]);
    expect(result[0]).toBe(locked);
    expect(result[2]).toBe(hidden);
    expect(edit([locked, hidden])).toEqual([locked, hidden]);
  }
  for (const a of [locked, hidden, item("fixed", { resizable: false })]) {
    expect(applyResize("se", a, 10, 10, options)).toBe(a);
  }
});

test("resizable:false permits movement and selection but skips every size command", () => {
  const a = item("fixed", { resizable: false, width: 23 }),
    b = item("b");
  expect(clampMove([a], 1, 0, bounds)[0]).toEqual({ ...a, x: 21 });
  expect(marqueeHits([a], bounds)[0]).toBe(a);
  for (const result of [
    sameWidth([a, b]),
    sameHeight([a, b]),
    sameBoth([a, b]),
    sizeToGrid([a, b], 10),
    nudge([a, b], 1, 1, { ...options, shift: true }),
  ])
    expect(result[0]).toBe(a);
});

test("single-axis sizing does not normalize the untouched dimension", () => {
  const a = item("a"),
    b = item("b", { width: 2, height: 3, minWidth: 10, minHeight: 10 });
  expect(sameWidth([a, b])[1]).toEqual({ ...b, width: 40 });
  expect(sameHeight([a, b])[1]).toEqual({ ...b, height: 20 });
});

describe("nesting", () => {
  const frame = { id: "frame", x: 100, y: 50, width: 200, height: 150, container: true };
  const inner = {
    id: "inner",
    x: 20,
    y: 30,
    width: 100,
    height: 80,
    container: true,
    parent: "frame",
  };
  const button = { id: "button", x: 10, y: 10, width: 40, height: 20, parent: "inner" };
  const loose = { id: "loose", x: 0, y: 0, width: 50, height: 50 };
  const items = [loose, frame, inner, button];

  test("parentsOf lifts unknown, self and cyclic parents to the surface", () => {
    const parents = parentsOf([
      { id: "a", x: 0, y: 0, width: 1, height: 1, parent: "b" },
      { id: "b", x: 0, y: 0, width: 1, height: 1, parent: "a" },
      { id: "c", x: 0, y: 0, width: 1, height: 1, parent: "c" },
      { id: "d", x: 0, y: 0, width: 1, height: 1, parent: "gone" },
      { id: "e", x: 0, y: 0, width: 1, height: 1, parent: "d" },
    ]);
    expect(parents.get("a")).toBeNull();
    expect(parents.get("b")).toBe("a");
    expect(parents.get("c")).toBeNull();
    expect(parents.get("d")).toBeNull();
    expect(parents.get("e")).toBe("d");
    expect(isWithin(parents, "b", "a")).toBe(true);
    expect(isWithin(parents, "a", "b")).toBe(false);
  });

  test("absoluteRect sums the parent chain", () => {
    expect(absoluteRect(items, "button")).toEqual({ x: 130, y: 90, width: 40, height: 20 });
    expect(absoluteRect(items, "frame")).toEqual({ x: 100, y: 50, width: 200, height: 150 });
    expect(absoluteRect(items, "nope")).toBeNull();
    // A preview moves a container: its children follow.
    expect(
      absoluteRect(items, "button", (item) => (item.id === "frame" ? { ...item, x: 0 } : item)),
    ).toEqual({ x: 30, y: 90, width: 40, height: 20 });
  });

  test("hitItem finds the innermost topmost item; children are clipped to their container", () => {
    expect(hitItem(items, 135, 95)?.id).toBe("button");
    expect(hitItem(items, 125, 140)?.id).toBe("inner");
    expect(hitItem(items, 290, 60)?.id).toBe("frame");
    expect(hitItem(items, 10, 10)?.id).toBe("loose");
    // A child hanging outside its container is not reachable there.
    const hanging = { ...button, id: "hang", x: 90, parent: "inner" };
    expect(hitItem([...items, hanging], 225, 95)?.id).toBe("frame");
    // A hidden container hides its subtree.
    expect(hitItem([loose, { ...frame, hidden: true }, inner, button], 135, 95)).toBeUndefined();
  });

  test("dropTarget is the innermost container not moving and not inside a moving one", () => {
    expect(dropTarget(items, 135, 95)?.id).toBe("inner");
    expect(dropTarget(items, 290, 60)?.id).toBe("frame");
    expect(dropTarget(items, 10, 10)).toBeNull();
    expect(dropTarget(items, 135, 95, new Set(["inner"]))?.id).toBe("frame");
    expect(dropTarget(items, 135, 95, new Set(["frame"]))).toBeNull();
  });
});

describe("flow", () => {
  const flow = {
    direction: "row" as const,
    gap: 10,
    padding: 5,
    justify: "start" as const,
    align: "start" as const,
  };
  const rects = [
    { x: 5, y: 5, width: 40, height: 20 },
    { x: 55, y: 5, width: 40, height: 20 },
    { x: 105, y: 5, width: 40, height: 20 },
  ];
  test("flowIndex counts the children whose middle is before the point", () => {
    expect(flowIndex(rects, "row", { x: 0, y: 0 })).toBe(0);
    expect(flowIndex(rects, "row", { x: 30, y: 0 })).toBe(1);
    expect(flowIndex(rects, "row", { x: 80, y: 0 })).toBe(2);
    expect(flowIndex(rects, "row", { x: 500, y: 0 })).toBe(3);
    expect(flowIndex(rects, "column", { x: 0, y: 10 })).toBe(0);
    expect(flowIndex([], "row", { x: 99, y: 0 })).toBe(0);
  });
  test("flowInsertion draws in the gap across the content", () => {
    expect(flowInsertion(rects, flow, { width: 200, height: 30 }, 1)).toEqual({
      x: 49,
      y: 5,
      width: 2,
      height: 20,
    });
    expect(flowInsertion(rects, flow, { width: 200, height: 30 }, 3).x).toBe(149);
    expect(
      flowInsertion([], { ...flow, direction: "column" }, { width: 100, height: 80 }, 0),
    ).toEqual({
      x: 5,
      y: 4,
      width: 90,
      height: 2,
    });
  });
});
