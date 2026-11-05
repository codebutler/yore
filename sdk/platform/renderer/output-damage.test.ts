import { describe, expect, test } from "bun:test";
import {
  FULL_DAMAGE,
  NO_DAMAGE,
  OUTPUT_DAMAGE_AA_OUTSET,
  OUTPUT_DAMAGE_MAX_RECTS,
  bounds,
  clipRegion,
  diffRoots,
  isEmpty,
  occludeContent,
  regionFor,
  subtractOpaque,
  toDevice,
  toDeviceInner,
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
    opaque: null,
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

  test("roll-up damages old ∪ new window bounds", () => {
    // A rolling-up window reuses its picture (no content damage) while its cut,
    // and so its bounds' bottom edge, moves. Narrowing to the cut band is
    // deferred (Ruling R7): the whole old and new bounds are damaged.
    const frame = (bottom: number) =>
      root(1, { bounds: r(100, 100, 500, bottom), content: NO_DAMAGE });
    const d = diffRoots([frame(400)], [frame(340)]);
    expect(rectsOf(d)).toEqual([r(100, 100, 500, 400), r(100, 100, 500, 340)]);
    expect(covers(d, r(100, 100, 500, 400))).toBe(true);
    expect(bounds(d)).toEqual(r(100, 100, 500, 400));
    expect(untouched(d, r(0, 0, 100, 1000))).toBe(true);
    expect(untouched(d, r(100, 400, 500, 1000))).toBe(true);
    // A stationary frame damages nothing.
    expect(isEmpty(diffRoots([frame(340)], [frame(340)]))).toBe(true);
  });

  test("non-finite bounds are full damage", () => {
    const nan = r(0, 0, Number.NaN, 10);
    const inf = r(0, 0, Number.POSITIVE_INFINITY, 10);
    const ok = root(1);
    expect(diffRoots([], [root(1, { bounds: nan })])).toBe(FULL_DAMAGE);
    expect(diffRoots([root(1, { bounds: inf })], [])).toBe(FULL_DAMAGE);
    expect(diffRoots([ok], [root(1, { bounds: nan })])).toBe(FULL_DAMAGE);
    expect(diffRoots([root(1, { bounds: nan })], [ok])).toBe(FULL_DAMAGE);
    // A non-finite content rect is unknown content.
    expect(diffRoots([ok], [root(1, { content: { kind: "rects", rects: [nan] } })])).toBe(
      FULL_DAMAGE,
    );
    expect(unionDamage({ kind: "rects", rects: [nan] }, NO_DAMAGE, area)).toBe(FULL_DAMAGE);
    // toDevice does not drop an unknown rect: it is the whole surface.
    const surface = { width: 120, height: 90 };
    expect(toDevice(nan, 1, surface)).toEqual(r(0, 0, 120, 90));
    expect(toDevice(inf, 1, surface)).toEqual(r(0, 0, 120, 90));
    expect(toDevice(r(0, 0, 10, 10), Number.NaN, surface)).toEqual(r(0, 0, 120, 90));
  });

  test("stack flip with one side null bounds is full", () => {
    const a = (z: number) => root(1, { bounds: null, stack: [0, z] });
    const b = (z: number) => root(2, { bounds: r(0, 0, 50, 50), stack: [0, z] });
    expect(diffRoots([a(1), b(2)], [a(3), b(2)])).toBe(FULL_DAMAGE);
  });

  test("a stack flip with opacity < 1 damages the overlap", () => {
    const a = (z: number) => root(1, { bounds: r(0, 0, 300, 300), opacity: 0.92, stack: [0, z] });
    const b = (z: number) => root(2, { bounds: r(200, 200, 500, 500), stack: [0, z] });
    const d = diffRoots([a(1), b(2)], [a(5), b(2)]);
    expect(rectsOf(d)).toEqual([r(200, 200, 300, 300)]);
  });

  test("a flip's overlap in only the old or only the new frame is damaged", () => {
    // b moves away from a while a is raised above it: they overlapped only
    // in the old frame, and the moved root damages old and new bounds anyway.
    const a = (z: number) => root(1, { bounds: r(0, 0, 100, 100), stack: [0, z] });
    const bOld = root(2, { bounds: r(50, 50, 150, 150), stack: [0, 2] });
    const bNew = root(2, { bounds: r(500, 500, 600, 600), stack: [0, 2] });
    const old = diffRoots([a(1), bOld], [a(5), bNew]);
    expect(covers(old, r(50, 50, 100, 100))).toBe(true);
    expect(covers(old, r(500, 500, 600, 600))).toBe(true);
    // Overlap only in the new frame.
    const gain = diffRoots([a(1), bNew], [a(5), bOld]);
    expect(covers(gain, r(50, 50, 100, 100))).toBe(true);
    expect(covers(gain, r(500, 500, 600, 600))).toBe(true);
  });

  test("showing and hiding a root damages its bounds", () => {
    const shown = root(1, { bounds: r(10, 10, 60, 60) });
    const hidden = root(1, { bounds: r(10, 10, 60, 60), visible: false });
    expect(rectsOf(diffRoots([hidden], [shown]))).toEqual([r(10, 10, 60, 60)]);
    expect(rectsOf(diffRoots([shown], [hidden]))).toEqual([r(10, 10, 60, 60)]);
    // Hidden before and after: even a content change shows nothing.
    const hiddenChanged = {
      ...hidden,
      content: { kind: "rects", rects: [r(10, 10, 20, 20)] } as OutputDamage,
    };
    expect(isEmpty(diffRoots([hidden], [hiddenChanged]))).toBe(true);
  });

  test("adding or removing an invisible root damages nothing", () => {
    const ghost = root(9, { visible: false });
    const other = root(1, { bounds: r(300, 300, 400, 400) });
    expect(isEmpty(diffRoots([other], [other, ghost]))).toBe(true);
    expect(isEmpty(diffRoots([other, ghost], [other]))).toBe(true);
    // Even with unknown bounds: nothing was painted.
    const unboundedGhost = root(9, { visible: false, bounds: null });
    expect(isEmpty(diffRoots([other], [other, unboundedGhost]))).toBe(true);
  });

  test("toDevice handles negative and fractional rects at scale 1.25", () => {
    // -10.5*1.25 = -13.125 -> floor -14 -> outset -15 -> clamped 0
    // 20.3*1.25 = 25.375 -> ceil 26 -> outset 27; 8.7*1.25 = 10.875 -> floor 10 -> 9
    // 40.9*1.25 = 51.125 -> ceil 52 -> 53
    expect(toDevice(r(-10.5, 8.7, 20.3, 40.9), 1.25, { width: 200, height: 200 })).toEqual(
      r(0, 9, 27, 53),
    );
    // Fully negative: the outset cannot rescue it.
    expect(toDevice(r(-40, -40, -20, -20), 1.25, { width: 200, height: 200 })).toBeNull();
    // Fractional interior.
    expect(toDevice(r(1.1, 1.1, 2.2, 2.2), 1.25, { width: 200, height: 200 })).toEqual(
      r(0, 0, 4, 4),
    );
  });

  test("union keeps abutting rects separate and does not count them twice", () => {
    const left: OutputDamage = { kind: "rects", rects: [r(0, 0, 100, 100)] };
    const right: OutputDamage = { kind: "rects", rects: [r(100, 0, 200, 100)] };
    expect(rectsOf(unionDamage(left, right, area))).toEqual([
      r(0, 0, 100, 100),
      r(100, 0, 200, 100),
    ]);
    // Two abutting halves of exactly half the area are not past half.
    const top: OutputDamage = { kind: "rects", rects: [r(0, 0, 1000, 250)] };
    const mid: OutputDamage = { kind: "rects", rects: [r(0, 250, 1000, 500)] };
    expect(unionDamage(top, mid, area).kind).toBe("rects");
  });
});

describe("clipRegion", () => {
  test("full damage and a single rect are unchanged", () => {
    expect(clipRegion(FULL_DAMAGE)).toBe(FULL_DAMAGE);
    const one: OutputDamage = { kind: "rects", rects: [r(0, 0, 10, 10)] };
    expect(clipRegion(one)).toBe(one);
    expect(clipRegion(NO_DAMAGE)).toBe(NO_DAMAGE);
  });

  test("close rects compose their bounding box", () => {
    // Two adjacent rows: box 20x22 = 440 <= 1.5 x 400.
    const rows: OutputDamage = { kind: "rects", rects: [r(0, 0, 20, 10), r(0, 12, 20, 22)] };
    expect(clipRegion(rows)).toEqual({ kind: "rects", rects: [r(0, 0, 20, 22)] });
  });

  test("distant rects stay separate", () => {
    // A row and the far corner: box 1000x1000 against 200 + 100 px.
    const far: OutputDamage = { kind: "rects", rects: [r(0, 0, 20, 10), r(990, 990, 1000, 1000)] };
    expect(clipRegion(far)).toBe(far);
  });

  test("the slack is inclusive at 1.5", () => {
    // Box 30x10 = 300 = 1.5 x (100 + 100).
    const edge: OutputDamage = { kind: "rects", rects: [r(0, 0, 10, 10), r(20, 0, 30, 10)] };
    expect(clipRegion(edge)).toEqual({ kind: "rects", rects: [r(0, 0, 30, 10)] });
  });
});

describe("subtractOpaque", () => {
  const cover = (d: OutputDamage, x: number, y: number) =>
    d.kind === "full" ||
    d.rects.some((q) => x >= q.left && x < q.right && y >= q.top && y < q.bottom);
  const disjoint = (rects: readonly Rect[]) =>
    rects.every((a, i) =>
      rects.every(
        (b, j) =>
          i === j ||
          a.right <= b.left ||
          b.right <= a.left ||
          a.bottom <= b.top ||
          b.bottom <= a.top,
      ),
    );

  test("subtractOpaque splits a rect around a covering rect", () => {
    const region: OutputDamage = { kind: "rects", rects: [r(0, 0, 100, 100)] };
    const out = subtractOpaque(region, [r(20, 30, 60, 70)]);
    expect(out.kind).toBe("rects");
    const rects = out.kind === "rects" ? out.rects : [];
    expect(disjoint(rects)).toBe(true);
    // Exactly the frame around the hole: 100*100 - 40*40.
    expect(rects.reduce((sum, q) => sum + q.width * q.height, 0)).toBe(10000 - 1600);
    for (const [x, y] of [
      [0, 0],
      [99, 99],
      [19, 50],
      [60, 50],
      [40, 29],
      [40, 70],
    ] as const)
      expect(cover(out, x, y)).toBe(true);
    for (const [x, y] of [
      [20, 30],
      [59, 69],
      [40, 50],
    ] as const)
      expect(cover(out, x, y)).toBe(false);
  });

  test("a rect wholly covered leaves nothing; one outside is untouched", () => {
    const region: OutputDamage = {
      kind: "rects",
      rects: [r(10, 10, 20, 20), r(500, 500, 510, 510)],
    };
    const out = subtractOpaque(region, [r(0, 0, 100, 100)]);
    expect(out).toEqual({ kind: "rects", rects: [r(500, 500, 510, 510)] });
    expect(isEmpty(subtractOpaque(region, [r(0, 0, 100, 100), r(400, 400, 600, 600)]))).toBe(true);
    expect(subtractOpaque(region, [])).toBe(region);
  });

  test("full damage and non-finite opaque rects pass through", () => {
    expect(subtractOpaque(FULL_DAMAGE, [r(0, 0, 10, 10)])).toBe(FULL_DAMAGE);
    const region: OutputDamage = { kind: "rects", rects: [r(0, 0, 10, 10)] };
    // An unknown opaque rect covers nothing.
    expect(subtractOpaque(region, [r(NaN, 0, 10, 10)])).toEqual(region);
  });

  test("many holes keep at most OUTPUT_DAMAGE_MAX_RECTS disjoint rects covering the rest", () => {
    const region: OutputDamage = { kind: "rects", rects: [r(0, 0, 1000, 100)] };
    const holes = Array.from({ length: 12 }, (_, i) => r(i * 80 + 10, 20, i * 80 + 60, 80));
    const out = subtractOpaque(region, holes);
    const rects = out.kind === "rects" ? out.rects : [];
    expect(rects.length).toBeLessThanOrEqual(OUTPUT_DAMAGE_MAX_RECTS);
    expect(disjoint(rects)).toBe(true);
    // Never less than the region minus the holes: every uncovered pixel stays.
    for (let x = 0; x < 1000; x += 7)
      for (let y = 0; y < 100; y += 7) {
        const inHole = holes.some((h) => x >= h.left && x < h.right && y >= h.top && y < h.bottom);
        if (!inHole) expect(cover(out, x, y)).toBe(true);
      }
    // And never outside the region.
    for (const q of rects) {
      expect(q.left).toBeGreaterThanOrEqual(0);
      expect(q.right).toBeLessThanOrEqual(1000);
      expect(q.bottom).toBeLessThanOrEqual(100);
    }
  });
});

describe("toDeviceInner", () => {
  test("rounds inward and insets, the opposite of toDevice", () => {
    // 10.4..50.6 at scale 1.5: 15.6..75.9 -> 16..75, then 1 px in.
    expect(toDeviceInner(r(10.4, 10.4, 50.6, 50.6), 1.5, { width: 200, height: 200 })).toEqual(
      r(17, 17, 74, 74),
    );
    // Clamped to the surface.
    expect(toDeviceInner(r(-10, -10, 300, 300), 1, { width: 200, height: 200 })).toEqual(
      r(0, 0, 200, 200),
    );
  });

  test("an empty or unknown rect has no inner pixels", () => {
    expect(toDeviceInner(r(10, 10, 11, 11), 1, { width: 200, height: 200 })).toBeNull();
    expect(toDeviceInner(r(NaN, 0, 10, 10), 1, { width: 200, height: 200 })).toBeNull();
    expect(toDeviceInner(r(0, 0, 10, 10), NaN, { width: 200, height: 200 })).toBeNull();
  });
});

describe("occludeContent", () => {
  test("a change under an opaque root above damages nothing; one above it still does", () => {
    const lower = root(1, {
      bounds: r(0, 0, 100, 100),
      content: { kind: "rects", rects: [r(40, 40, 50, 50)] },
    });
    const upper = root(2, { bounds: r(20, 20, 200, 200), opaque: r(30, 30, 190, 190) });
    const before = [root(1), root(2, { bounds: r(20, 20, 200, 200) })];
    expect(isEmpty(diffRoots(before, occludeContent([lower, upper])))).toBe(true);
    // The other way round: the opaque root is below, so nothing is removed.
    const swapped = occludeContent([
      { ...upper, stack: [0, 1] },
      { ...lower, stack: [0, 2] },
    ]);
    expect(swapped[1]!.content).toEqual(lower.content);
    // A translucent (null opaque) root above removes nothing.
    expect(occludeContent([lower, { ...upper, opaque: null }])[0]!.content).toEqual(lower.content);
  });

  test("full content keeps the uncovered part of the bounds; hidden roots never cover", () => {
    const lower = root(1, { bounds: r(0, 0, 100, 100), content: FULL_DAMAGE });
    const upper = root(2, { bounds: r(0, 0, 100, 50), opaque: r(0, 0, 100, 50) });
    const [out] = occludeContent([lower, upper]);
    expect(out!.content).toEqual({ kind: "rects", rects: [r(0, 50, 100, 100)] });
    const [kept] = occludeContent([lower, { ...upper, visible: false }]);
    expect(kept!.content).toBe(FULL_DAMAGE);
  });
});
