import { expect, test } from "bun:test";
import { expandRectForShadow, shadowPad } from "./dom/compositor.ts";
import {
  dockScaleTransform,
  forgetMinimizedSnapshots,
  minimizeSnapshotTargets,
  restoreAnimationMembers,
  restoreOverlayBox,
  revealPlacement,
} from "./dom/dom-window-effects.ts";

const size = { width: 200, height: 300 };

test("a skipped host parked at 0,0 uses the authored cascade box", () => {
  const live = { left: 0, top: 0, ...size };
  const authored = { left: 80, top: 60, ...size };
  expect(revealPlacement(live, authored)).toEqual(authored);
});

test("a live box that already has a screen position wins", () => {
  const live = { left: 80, top: 60, ...size };
  const authored = { left: 0, top: 0, ...size };
  expect(revealPlacement(live, authored)).toEqual(live);
});

test("a window that really opens at the origin keeps 0,0", () => {
  const atOrigin = { left: 0, top: 0, ...size };
  expect(revealPlacement(atOrigin, atOrigin)).toEqual(atOrigin);
});

test("empty boxes are ignored", () => {
  expect(
    revealPlacement(
      { left: 0, top: 0, width: 0, height: 0 },
      { left: 0, top: 0, width: 0, height: 0 },
    ),
  ).toBeNull();
});

test("the 2px offset frame shadow expands the overlay down-right", () => {
  const shadow = { dx: 2, dy: 2, blur: 0, spread: 0 };
  expect(shadowPad(shadow)).toEqual({ left: 0, top: 0, right: 2, bottom: 2 });
  expect(expandRectForShadow({ left: 120, top: 80, width: 202, height: 291 }, shadow)).toEqual({
    left: 120,
    top: 80,
    width: 204,
    height: 293,
  });
});

test("a shadow that hangs left/up also pads those sides", () => {
  const shadow = { dx: -3, dy: -1, blur: 2, spread: 0 };
  expect(shadowPad(shadow)).toEqual({ left: 5, top: 3, right: 0, bottom: 1 });
});

test("restore lands on the live box when the window moved while minimized", () => {
  const snapshot = { left: 10, top: 20, width: 200, height: 100 };
  const live = { left: 400, top: 80, width: 240, height: 160 };
  const target = { left: 500, top: 700, width: 40, height: 30 };
  const box = restoreOverlayBox(live, snapshot);
  expect(box).toEqual(live);
  expect(dockScaleTransform(box, target)).not.toBe(dockScaleTransform(snapshot, target));
  expect(restoreOverlayBox(null, snapshot)).toEqual(snapshot);
  expect(restoreOverlayBox({ left: 0, top: 0, width: 0, height: 0 }, snapshot)).toEqual(snapshot);
});

test("restore prefers the authored box when the host is still parked at the origin", () => {
  const parked = { left: 0, top: 0, width: 200, height: 100 };
  const authored = { left: 320, top: 40, width: 200, height: 100 };
  const snapshot = { left: 10, top: 20, width: 180, height: 90 };
  expect(restoreOverlayBox(revealPlacement(parked, authored), snapshot)).toEqual(authored);
});

test("genie minimize snapshots every cluster member, and restore forgets them all", () => {
  const lead = {};
  const other = {};
  expect(minimizeSnapshotTargets(lead, [lead, other])).toEqual([lead, other]);
  const store = new Map([
    [lead, "lead"],
    [other, "other"],
  ]);
  forgetMinimizedSnapshots(store, [lead, other]);
  expect(store.size).toBe(0);
});

test("a restore companion with no snapshot stays on the live frame", () => {
  const lead = {};
  const other = {};
  const { animated, live } = restoreAnimationMembers([lead, other], (member) => member === lead);
  expect(animated).toEqual([lead]);
  expect(live).toEqual([other]);
});
