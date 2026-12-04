import { describe, expect, test } from "bun:test";
import { DOG_EAR, peelAt, restingPointer, tears, type Peel, type Point } from "./peel.ts";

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
