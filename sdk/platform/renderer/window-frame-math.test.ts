import { expect, test } from "bun:test";
import {
  snapWithElastic,
  windowDragPosition,
  windowDragEndPosition,
  windowDragSettlePosition,
} from "./window-frame-math.ts";

const frame = { left: 100, top: 50, width: 200, height: 120 };

// A dragged window sits on the device-pixel grid at every step. The elastic
// snap's quadratic offset (0.2, 0.8, 1.8, 3.2 CSS px from the cell) and a
// fractional pointer delta (a trackpad, dpr 1.5) used to land it between
// device pixels, so each step changed its raster's sampling phase and the
// renderer re-recorded the window (docs/perf/2026-11-skia-output-damage.md,
// "Drag diagnosis").
test("a dragged window lands on whole device pixels", () => {
  // Snap on: elastic offsets 0.2, 0.8, 1.8 round to the device grid.
  expect(windowDragPosition(frame, 1, 1, true, null, 1)).toEqual({ left: 100, top: 50 });
  expect(windowDragPosition(frame, 3, 2, true, null, 1)).toEqual({ left: 102, top: 51 });
  // Scale 2: 0.8 CSS px is 1.6 device px, so 2 device px = 1 CSS px.
  expect(windowDragPosition(frame, 2, 3, true, null, 2)).toEqual({ left: 101, top: 52 });
  // Scale 1.5: 1.8 CSS px is 2.7 device px → 3 device px = 2 CSS px.
  const odd = windowDragPosition(frame, 3, 0, true, null, 1.5);
  expect(odd.left * 1.5).toBeCloseTo(153, 9);
  // Snap off: a fractional pointer delta rounds to the device grid too.
  expect(windowDragPosition(frame, 0.3, -0.2, false, null, 2)).toEqual({ left: 100.5, top: 50 });
  for (const scale of [1, 1.25, 1.5, 2])
    for (let dx = -12; dx <= 12; dx += 0.37) {
      const next = windowDragPosition(frame, dx, dx / 2, true, null, scale);
      expect(Math.abs(next.left * scale - Math.round(next.left * scale))).toBeLessThan(1e-9);
      expect(Math.abs(next.top * scale - Math.round(next.top * scale))).toBeLessThan(1e-9);
      // Never further than half a device pixel from the unrounded policy.
      const raw = frame.left + snapWithElastic(dx, 10).eased;
      expect(Math.abs(next.left - raw)).toBeLessThanOrEqual(0.5 / scale + 1e-9);
    }
});

test("the clamp's answer lands on the device grid inside the clamp", () => {
  // Rounding 120.3 to the nearest device pixel (120.5) would leave the
  // clamp; the window stops at the last device pixel inside it.
  const upper = (left: number, top: number) => ({ left: Math.min(left, 120.3), top });
  expect(windowDragPosition(frame, 40, 0, false, upper, 2)).toEqual({ left: 120, top: 50 });
  const lower = (left: number, top: number) => ({ left, top: Math.max(top, 20.2) });
  expect(windowDragPosition(frame, 0, -40, false, lower, 2)).toEqual({ left: 100, top: 20.5 });
  for (const scale of [1, 1.25, 1.5, 2])
    for (let dx = -60; dx <= 60; dx += 0.37) {
      const bounds = (left: number, top: number) => ({
        left: Math.max(70.3, Math.min(130.7, left)),
        top: Math.max(30.6, Math.min(70.2, top)),
      });
      const next = windowDragPosition(frame, dx, dx / 2, true, bounds, scale);
      expect(bounds(next.left, next.top)).toEqual(next);
      expect(Math.abs(next.left * scale - Math.round(next.left * scale))).toBeLessThan(1e-9);
      expect(Math.abs(next.top * scale - Math.round(next.top * scale))).toBeLessThan(1e-9);
    }
});

test("a drag settles on the grid cell with snap, on whole CSS px without", () => {
  const at = { left: 101.333, top: 49.667, width: 200, height: 120 };
  expect(windowDragSettlePosition(at, true, null)).toEqual({ left: 100, top: 50 });
  expect(windowDragSettlePosition(at, false, null)).toEqual({ left: 101, top: 50 });
  // Inside the clamp, rounding toward its interior.
  const clamp = (left: number, top: number) => ({
    left: Math.min(left, 101.4),
    top: Math.max(top, 49.6),
  });
  expect(windowDragSettlePosition(at, false, clamp)).toEqual({ left: 101, top: 50 });
  const tight = (left: number, top: number) => ({
    left: Math.min(left, 101.2),
    top: Math.max(top, 49.7),
  });
  expect(windowDragSettlePosition({ ...at, left: 101.2, top: 49.7 }, false, tight)).toEqual({
    left: 101,
    top: 50,
  });
  const edge = (left: number, top: number) => ({ left: Math.min(left, 100.6), top });
  expect(windowDragSettlePosition({ ...at, left: 100.6 }, false, edge).left).toBe(100);
});

// Every drag end goes through one decision, pointer or remote, DOM or Skia:
// the snap cell only for a release with snapping on (#b5: a remote drag's
// end never snapped).
test("a drag end snaps only when it is a release with snapping on", () => {
  const at = { left: 101.333, top: 49.667, width: 200, height: 120 };
  expect(windowDragEndPosition(at, "release", true, null)).toEqual({ left: 100, top: 50 });
  expect(windowDragEndPosition(at, "release", false, null)).toEqual({ left: 101, top: 50 });
  expect(windowDragEndPosition(at, "cancel", true, null)).toEqual({ left: 101, top: 50 });
  expect(windowDragEndPosition(at, "cancel", false, null)).toEqual({ left: 101, top: 50 });
  // A cancel settles inside the clamp, as any unsnapped end does.
  const clamp = (left: number, top: number) => ({ left: Math.min(left, 100.6), top });
  expect(windowDragEndPosition({ ...at, left: 100.6 }, "cancel", true, clamp).left).toBe(100);
});
