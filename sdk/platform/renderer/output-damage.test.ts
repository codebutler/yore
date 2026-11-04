import { describe, expect, test } from "bun:test";
import {
  FULL_DAMAGE,
  NO_DAMAGE,
  OUTPUT_DAMAGE_AA_OUTSET,
  OUTPUT_DAMAGE_MAX_RECTS,
  bounds,
  diffRoots,
  isEmpty,
  regionFor,
  toDevice,
  unionDamage,
  type OutputDamage,
  type RootPresentation,
} from "./output-damage.ts";
import type { Rect } from "./types.ts";

const r = (left: number, top: number, right: number, bottom: number): Rect => ({
  left,
  top,
  right,
  bottom,
  width: right - left,
  height: bottom - top,
});
const area = { width: 1000, height: 1000 };

function root(id: number, over: Partial<RootPresentation> = {}): RootPresentation {
  return {
    id,
    bounds: r(0, 0, 100, 100),
    opacity: 1,
    stack: [0, id],
    visible: true,
    content: NO_DAMAGE,
    ...over,
  };
}

function rectsOf(d: OutputDamage): readonly Rect[] {
  if (d.kind !== "rects") throw new Error("expected rects");
  return d.rects;
}

/** True when some single rect of the damage contains `target`. */
function covers(d: OutputDamage, target: Rect): boolean {
  if (d.kind === "full") return true;
  return d.rects.some(
    (x) =>
      x.left <= target.left &&
      x.top <= target.top &&
      x.right >= target.right &&
      x.bottom >= target.bottom,
  );
}

/** True when `target` is left entirely untouched by the damage. */
function untouched(d: OutputDamage, target: Rect): boolean {
  if (d.kind === "full") return false;
  return d.rects.every(
    (x) =>
      x.right <= target.left ||
      x.left >= target.right ||
      x.bottom <= target.top ||
      x.top >= target.bottom,
  );
}

describe("output damage", () => {
  test("regionFor age 1 returns current; age 0 and age 2 return full", () => {
    const current: OutputDamage = { kind: "rects", rects: [r(1, 2, 3, 4)] };
    expect(regionFor(current, 1)).toBe(current);
    expect(regionFor(current, 0)).toBe(FULL_DAMAGE);
    expect(regionFor(current, 2)).toBe(FULL_DAMAGE);
  });

  test("union caps at 8 rects with least added area", () => {
    // Nine small disjoint squares along a row; the 5th and 6th are the closest pair.
    const squares = [0, 50, 100, 150, 200, 215, 300, 350, 400].map((x) => r(x, 0, x + 10, 10));
    const a: OutputDamage = { kind: "rects", rects: squares.slice(0, 5) };
    const b: OutputDamage = { kind: "rects", rects: squares.slice(5) };
    const u = unionDamage(a, b, { width: 10000, height: 10000 });
    const list = rectsOf(u);
    expect(list.length).toBe(OUTPUT_DAMAGE_MAX_RECTS);
    expect(list).toContainEqual(r(200, 0, 225, 10));
    // The other seven squares are untouched.
    expect(list.filter((x) => x.right - x.left === 10).length).toBe(7);
  });

  test("union past half the area is full", () => {
    const half: OutputDamage = { kind: "rects", rects: [r(0, 0, 1000, 500)] };
    const more: OutputDamage = { kind: "rects", rects: [r(0, 600, 1000, 601)] };
    expect(unionDamage(half, NO_DAMAGE, area)).toEqual(half);
    expect(unionDamage(half, more, area)).toBe(FULL_DAMAGE);
    expect(unionDamage(NO_DAMAGE, FULL_DAMAGE, area)).toBe(FULL_DAMAGE);
    // Overlapping rects merge instead of double counting.
    const overlapping = unionDamage(
      { kind: "rects", rects: [r(0, 0, 100, 100)] },
      { kind: "rects", rects: [r(50, 50, 150, 150)] },
      area,
    );
    expect(rectsOf(overlapping)).toEqual([r(0, 0, 150, 150)]);
  });

  test("toDevice rounds outward at scale 1.5, adds the outset, clamps to the surface", () => {
    expect(OUTPUT_DAMAGE_AA_OUTSET).toBe(1);
    // 15.3, 30.75, 45.6, 60.15 -> floor/ceil 15, 30, 46, 61 -> outset 14, 29, 47, 62
    expect(toDevice(r(10.2, 20.5, 30.4, 40.1), 1.5, { width: 100, height: 100 })).toEqual(
      r(14, 29, 47, 62),
    );
    // Clamped at every edge to the surface's real size (not geometry x scale).
    expect(toDevice(r(-5, -5, 1000, 1000), 1.5, { width: 120, height: 90 })).toEqual(
      r(0, 0, 120, 90),
    );
    // Entirely off the surface.
    expect(toDevice(r(500, 500, 600, 600), 1, { width: 100, height: 100 })).toBeNull();
    // Empty input stays empty even with the outset: zero-area off-surface.
    expect(toDevice(r(-50, 10, -40, 20), 1, { width: 100, height: 100 })).toBeNull();
  });

  test("bounds and isEmpty", () => {
    expect(isEmpty(NO_DAMAGE)).toBe(true);
    expect(isEmpty(FULL_DAMAGE)).toBe(false);
    expect(bounds(FULL_DAMAGE)).toBeNull();
    expect(bounds(NO_DAMAGE)).toBeNull();
    expect(bounds({ kind: "rects", rects: [r(0, 0, 10, 10), r(20, 5, 30, 40)] })).toEqual(
      r(0, 0, 30, 40),
    );
  });

  test("moved root damages old and new bounds", () => {
    const d = diffRoots([root(1)], [root(1, { bounds: r(37, 0, 137, 100) })]);
    expect(covers(d, r(0, 0, 100, 100))).toBe(true);
    expect(covers(d, r(37, 0, 137, 100))).toBe(true);
    expect(bounds(d)).toEqual(r(0, 0, 137, 100));
  });

  test("opacity-only change damages the root's bounds", () => {
    const d = diffRoots([root(1)], [root(1, { opacity: 0.92 })]);
    expect(rectsOf(d)).toContainEqual(r(0, 0, 100, 100));
    expect(bounds(d)).toEqual(r(0, 0, 100, 100));
  });

  test("adding a popover damages only the popover, not the roots stacked after it", () => {
    const windowA = root(1, { bounds: r(0, 0, 400, 400), stack: [0, 1] });
    const windowB = root(2, { bounds: r(100, 100, 500, 500), stack: [0, 2] });
    const popover = root(3, { bounds: r(150, 150, 250, 200), stack: [10, 3] });
    // The popover is stacked between nothing it displaces: it sits above both.
    const d = diffRoots([windowA, windowB], [windowA, windowB, popover]);
    expect(rectsOf(d)).toEqual([r(150, 150, 250, 200)]);
    // Same when a root added in the middle of the stack leaves later roots in order.
    const mid = root(4, { bounds: r(0, 0, 30, 30), stack: [0, 1.5] });
    expect(rectsOf(diffRoots([windowA, windowB], [windowA, mid, windowB]))).toEqual([
      r(0, 0, 30, 30),
    ]);
  });

  test("removed root plus another root's content change damages both", () => {
    const a = root(1, { bounds: r(0, 0, 100, 100) });
    const b = root(2, { bounds: r(500, 500, 700, 700) });
    const bChanged = root(2, {
      bounds: r(500, 500, 700, 700),
      content: { kind: "rects", rects: [r(510, 510, 520, 520), r(0, 0, 10, 10)] },
    });
    const d = diffRoots([a, b], [bChanged]);
    expect(covers(d, r(0, 0, 100, 100))).toBe(true);
    // The content rect is clipped to b's bounds: the (0,0,10,10) part is dropped.
    expect(rectsOf(d)).toContainEqual(r(510, 510, 520, 520));
    expect(rectsOf(d).length).toBe(2);
    expect(untouched(d, r(600, 600, 700, 700))).toBe(true);
  });

  test("raising one window damages only its overlap with windows it passed", () => {
    const a = (z: number) => root(1, { bounds: r(0, 0, 300, 300), stack: [0, z] });
    const b = (z: number) => root(2, { bounds: r(200, 200, 500, 500), stack: [0, z] });
    const c = root(3, { bounds: r(800, 800, 900, 900), stack: [0, 3] });
    // a was below b; it is raised above b. c is far away and untouched.
    const d = diffRoots([a(1), b(2), c], [a(5), b(2), c]);
    expect(rectsOf(d)).toEqual([r(200, 200, 300, 300)]);
    expect(bounds(d)).toEqual(r(200, 200, 300, 300));
    // Raising past a window it does not overlap damages nothing.
    const far = diffRoots([a(1), c], [a(5), c]);
    expect(isEmpty(far)).toBe(true);
  });

  test("unbounded root that changed is full; unbounded root unchanged is not", () => {
    const wallpaper = root(1, { bounds: null, stack: [-1, 0] });
    const win = root(2, { bounds: r(0, 0, 100, 100) });
    // Unchanged, with a window's own content change elsewhere: not full.
    const winChanged = root(2, {
      content: { kind: "rects", rects: [r(5, 5, 15, 15)] },
    });
    expect(diffRoots([wallpaper, win], [wallpaper, winChanged])).toEqual({
      kind: "rects",
      rects: [r(5, 5, 15, 15)],
    });
    expect(isEmpty(diffRoots([wallpaper, win], [wallpaper, win]))).toBe(true);
    // Changed: content, opacity, added, removed and shown/hidden are all full.
    const contentChanged = root(1, {
      bounds: null,
      stack: [-1, 0],
      content: { kind: "rects", rects: [r(0, 0, 1, 1)] },
    });
    expect(diffRoots([wallpaper], [contentChanged])).toEqual({
      kind: "rects",
      rects: [r(0, 0, 1, 1)],
    });
    expect(diffRoots([wallpaper], [{ ...wallpaper, content: FULL_DAMAGE }])).toBe(FULL_DAMAGE);
    expect(diffRoots([wallpaper], [{ ...wallpaper, opacity: 0.5 }])).toBe(FULL_DAMAGE);
    expect(diffRoots([wallpaper], [])).toBe(FULL_DAMAGE);
    expect(diffRoots([], [wallpaper])).toBe(FULL_DAMAGE);
    expect(diffRoots([wallpaper], [{ ...wallpaper, visible: false }])).toBe(FULL_DAMAGE);
    expect(diffRoots([wallpaper], [{ ...wallpaper, bounds: r(0, 0, 5, 5) }])).toBe(FULL_DAMAGE);
  });

  test("roll-up moves only the cut edge", () => {
    // A rolling-up window reuses its picture (no content damage) while its
    // cut, and so its bounds' bottom edge, moves every frame.
    const frame = (bottom: number) =>
      root(1, { bounds: r(100, 100, 500, bottom), content: NO_DAMAGE });
    const d = diffRoots([frame(400)], [frame(340)]);
    // The band the edge swept is covered ...
    expect(covers(d, r(100, 340, 500, 400))).toBe(true);
    // ... and nothing outside the window's old extent is touched.
    expect(bounds(d)).toEqual(r(100, 100, 500, 400));
    expect(untouched(d, r(0, 0, 100, 1000))).toBe(true);
    expect(untouched(d, r(100, 400, 500, 1000))).toBe(true);
    // A stationary frame damages nothing.
    expect(isEmpty(diffRoots([frame(340)], [frame(340)]))).toBe(true);
  });
});
