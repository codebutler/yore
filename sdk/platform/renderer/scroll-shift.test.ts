import { expect, test } from "bun:test";
import { carriedDamage, edgeBand, edgeOverlap, planScrollCopy } from "./scroll-shift.ts";
import type { Rect } from "./types.ts";

function rect(left: number, top: number, right: number, bottom: number): Rect {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

const ORIGIN = { left: 0, top: 0 };

test("a scroll down copies what stays in view up and exposes the bottom", () => {
  const plan = planScrollCopy(rect(10, 20, 110, 220), { dx: 0, dy: -12 }, ORIGIN, 2);
  expect(plan?.copy).toEqual({
    from: { left: 20, top: 64, right: 220, bottom: 440 },
    dx: 0,
    dy: -24,
  });
  expect(plan?.exposed).toEqual([rect(10, 208, 110, 220)]);
});

test("a scroll up copies down and exposes the top", () => {
  const plan = planScrollCopy(rect(0, 0, 100, 100), { dx: 0, dy: 10 }, ORIGIN, 1);
  expect(plan?.copy).toEqual({ from: { left: 0, top: 0, right: 100, bottom: 90 }, dx: 0, dy: 10 });
  expect(plan?.exposed).toEqual([rect(0, 0, 100, 10)]);
});

test("a move of part of a backing pixel cannot be copied", () => {
  expect(planScrollCopy(rect(0, 0, 100, 100), { dx: 0, dy: -11.2 }, ORIGIN, 2)).toBeNull();
  // 11.2 at 2.5 is 28 whole pixels.
  expect(planScrollCopy(rect(0, 0, 100, 100), { dx: 0, dy: -11.2 }, ORIGIN, 2.5)).not.toBeNull();
});

test("a viewport edge between backing pixels is repainted, not copied", () => {
  // At 1.5 the top edge 0.5 lands on pixel 0.75: the copy starts at pixel 1.
  const plan = planScrollCopy(rect(0, 0.5, 100, 100.5), { dx: 0, dy: -2 }, ORIGIN, 1.5);
  expect(plan?.copy?.from.top).toBe(4);
  expect(plan?.copy?.dy).toBe(-3);
  const exposed = plan?.exposed ?? [];
  // The top fringe and the strip that scrolled in at the bottom.
  expect(exposed[0]?.top).toBe(0.5);
  expect(exposed[0]?.bottom).toBeCloseTo(1 / 1.5);
  expect(exposed[1]?.bottom).toBe(100.5);
  expect(exposed[1]?.top).toBeLessThanOrEqual(100.5 - 2);
});

test("a scroll past the whole viewport copies nothing", () => {
  const view = rect(0, 0, 100, 50);
  expect(planScrollCopy(view, { dx: 0, dy: -80 }, ORIGIN, 1)).toEqual({
    copy: null,
    exposed: [view],
  });
});

test("the raster's origin offsets the copy", () => {
  const plan = planScrollCopy(
    rect(100, 100, 200, 200),
    { dx: -5, dy: 0 },
    { left: 90, top: 80 },
    1,
  );
  expect(plan?.copy).toEqual({
    from: { left: 15, top: 20, right: 110, bottom: 120 },
    dx: -5,
    dy: 0,
  });
  expect(plan?.exposed).toEqual([rect(195, 100, 200, 200)]);
});

test("an edge band lies inside the box, within the viewport", () => {
  expect(edgeBand(rect(0, 0, 100, 100), 3, rect(0, 0, 100, 50))).toEqual([
    rect(0, 0, 100, 3),
    rect(0, 0, 3, 50),
    rect(97, 0, 100, 50),
  ]);
  expect(edgeBand(rect(0, 0, 100, 100), 0, rect(0, 0, 100, 100))).toEqual([]);
});

test("a neighbour over one whole edge is a band kept out of the copy", () => {
  const view = { left: 161, top: 62, right: 623, bottom: 514, width: 462, height: 452 };
  // A split pane's extent one pixel into the viewport's left edge.
  expect(
    edgeOverlap(view, { left: -1, top: 60, right: 162, bottom: 516, width: 163, height: 456 }),
  ).toEqual({
    overlap: { left: 161, top: 62, right: 162, bottom: 514, width: 1, height: 452 },
    rest: { left: 162, top: 62, right: 623, bottom: 514, width: 461, height: 452 },
  });
  // Over the bottom edge.
  expect(
    edgeOverlap(view, { left: 100, top: 500, right: 700, bottom: 600, width: 600, height: 100 })
      ?.rest,
  ).toEqual({ left: 161, top: 62, right: 623, bottom: 500, width: 462, height: 438 });
  // In the middle, or along only part of an edge: not a band.
  expect(
    edgeOverlap(view, { left: 300, top: 100, right: 320, bottom: 120, width: 20, height: 20 }),
  ).toBeNull();
  expect(
    edgeOverlap(view, { left: 0, top: 100, right: 170, bottom: 200, width: 170, height: 100 }),
  ).toBeNull();
  // Covering the whole view.
  expect(edgeOverlap(view, { ...view, left: 0, right: 700, width: 700 })).toBeNull();
});

test("a copy carries the old pixels of what changed in the view along with it", () => {
  const view = rect(10, 20, 110, 220);
  // An overlay over the view, now gone: its old pixels land 12 up.
  expect(carriedDamage([rect(30, 60, 80, 90)], view, { dx: 0, dy: -12 })).toEqual([
    rect(30, 48, 80, 78),
  ]);
  // Only the part inside the view moves, and lands within it.
  expect(carriedDamage([rect(0, 25, 40, 40)], view, { dx: 0, dy: -12 })).toEqual([
    rect(10, 20, 40, 28),
  ]);
  // Outside the view nothing is carried.
  expect(carriedDamage([rect(120, 60, 140, 90)], view, { dx: 0, dy: -12 })).toEqual([]);
});
