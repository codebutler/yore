import { test, expect } from "bun:test";
import { computeFlipTransform, flipTransformToCss } from "./window-flip.ts";

test("maps a window rect onto a smaller target (center delta + size ratio)", () => {
  // Window 400×300 at (100,100); target (task button) 80×24 at (10,760).
  const t = computeFlipTransform(
    { left: 100, top: 100, width: 400, height: 300 },
    { left: 10, top: 760, width: 80, height: 24 },
  );
  // center delta: target center (50,772) − window center (300,250).
  expect(t.dx).toBe(50 - 300);
  expect(t.dy).toBe(772 - 250);
  expect(t.scaleX).toBeCloseTo(80 / 400);
  expect(t.scaleY).toBeCloseTo(24 / 300);
});

test("identity when from === to (restore end-state)", () => {
  const r = { left: 100, top: 100, width: 400, height: 300 };
  const t = computeFlipTransform(r, r);
  expect(t).toEqual({ dx: 0, dy: 0, scaleX: 1, scaleY: 1 });
});

test("falls back to 0.1 scale for a zero-size window (no division by zero)", () => {
  const t = computeFlipTransform(
    { left: 0, top: 0, width: 0, height: 0 },
    { left: 10, top: 10, width: 80, height: 24 },
  );
  expect(t.scaleX).toBe(0.1);
  expect(t.scaleY).toBe(0.1);
});

test("flipTransformToCss formats translate + scale", () => {
  expect(flipTransformToCss({ dx: -250, dy: 522, scaleX: 0.2, scaleY: 0.08 }))
    .toBe("translate(-250px, 522px) scale(0.2, 0.08)");
});
