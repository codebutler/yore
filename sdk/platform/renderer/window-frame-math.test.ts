import { expect, test } from "bun:test";
import { snapWithElastic, windowDragPosition } from "./window-frame-math.ts";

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

test("the clamp's answer lands on the device grid as well", () => {
  const clamp = (left: number, top: number) => ({ left: Math.min(left, 120.3), top });
  expect(windowDragPosition(frame, 40, 0, false, clamp, 2)).toEqual({ left: 120.5, top: 50 });
});
