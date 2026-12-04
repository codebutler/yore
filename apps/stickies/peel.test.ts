import { describe, expect, test } from "bun:test";
import {
  DOG_EAR,
  blendPose,
  peelAt,
  place,
  poseParts,
  restingPointer,
  restingPose,
  showsBack,
  tears,
  tornPose,
  type Peel,
  type Point,
} from "./peel.ts";

function fold(w: number, h: number, p: Point): Peel {
  const peel = peelAt(w, h, p);
  if (!peel) throw new Error("expected a fold");
  return peel;
}

/** Where the flap carries the page point `q` (which must be a lifted point). */
function carried(peel: Peel, q: Point): Point | undefined {
  return peel.flap[peel.lifted.findIndex((l) => l.x === q.x && l.y === q.y)];
}

describe("peelAt", () => {
  test("the resting dog-ear folds a small triangle off the corner", () => {
    const peel = fold(200, 160, restingPointer(160, DOG_EAR));
    // Triangle: the corner and the two cuts on the left and bottom edges.
    expect(peel.lifted).toHaveLength(3);
    expect(peel.lifted).toContainEqual({ x: 0, y: 160 });
    for (const q of peel.fold) {
      expect(q.x === 0 || Math.abs(q.y - 160) < 1e-9).toBe(true);
    }
    // The flap's corner lands on the pointer.
    const tip = carried(peel, { x: 0, y: 160 });
    expect(tip?.x).toBeCloseTo(DOG_EAR);
    expect(tip?.y).toBeCloseTo(160 - DOG_EAR);
  });

  test("the fold points stay put when reflected", () => {
    const peel = fold(200, 160, { x: 120, y: 40 });
    for (const f of peel.fold) {
      const q = carried(peel, f);
      expect(q?.x).toBeCloseTo(f.x);
      expect(q?.y).toBeCloseTo(f.y);
    }
  });

  test("no fold with the pointer on the corner", () => {
    expect(peelAt(200, 160, { x: 0, y: 160 })).toBeNull();
  });
});

describe("tears", () => {
  test("a short pull springs back", () => {
    expect(tears(200, 160, { x: 40, y: 120 })).toBe(false);
  });
  test("past the middle tears", () => {
    expect(tears(200, 160, { x: 150, y: 40 })).toBe(true);
  });
  test("out of the page tears", () => {
    expect(tears(200, 160, { x: 30, y: 200 })).toBe(true);
  });
});

describe("the flip", () => {
  const origin = { x: 100, y: 50 };
  test("the torn sheet carries the corner to the pointer, back up", () => {
    const pose = tornPose(160, { x: 120, y: 40 }, origin);
    if (!pose) throw new Error("expected a pose");
    const tip = place(pose, { x: 0, y: 160 });
    expect(tip.x).toBeCloseTo(220);
    expect(tip.y).toBeCloseTo(90);
    expect(showsBack(pose)).toBe(true);
  });
  test("it ends face up on the new note", () => {
    const pose = restingPose(200, 160, { x: 300, y: 200, w: 198, h: 145 });
    expect(place(pose, { x: 200, y: 160 })).toEqual({ x: 498, y: 345 });
    expect(showsBack(pose)).toBe(false);
  });
  test("halfway it turns over", () => {
    const from = tornPose(160, { x: 120, y: 40 }, origin);
    if (!from) throw new Error("expected a pose");
    const to = restingPose(200, 160, { x: 300, y: 200, w: 200, h: 160 });
    expect(showsBack(blendPose(from, to, 0.3))).toBe(true);
    expect(showsBack(blendPose(from, to, 0.7))).toBe(false);
  });
});

describe("poseParts", () => {
  test("rotate · scale · rotate rebuilds every pose of a flip", () => {
    const from = tornPose(160, { x: 120, y: 40 }, { x: 100, y: 50 });
    if (!from) throw new Error("expected a pose");
    const to = restingPose(200, 160, { x: 300, y: 200, w: 198, h: 145 });
    for (const t of [0, 0.2, 0.5, 0.8, 1]) {
      const pose = blendPose(from, to, t);
      const { outer, scaleX, scaleY, inner } = poseParts(pose);
      const rot = (r: number, x: number, y: number) => ({
        x: Math.cos(r) * x - Math.sin(r) * y,
        y: Math.sin(r) * x + Math.cos(r) * y,
      });
      for (const q of [
        { x: 200, y: 0 },
        { x: 0, y: 160 },
        { x: 37, y: 91 },
      ]) {
        const a = rot(inner, q.x, q.y);
        const b = rot(outer, a.x * scaleX, a.y * scaleY);
        const want = place(pose, q);
        expect(b.x + pose.e).toBeCloseTo(want.x, 6);
        expect(b.y + pose.f).toBeCloseTo(want.y, 6);
      }
    }
  });
});
