import { expect, test } from "bun:test";
import { interlaceReach, wipeExtent } from "./window-effects-crt-math.ts";

test("even rows lead odd rows", () => {
  expect(interlaceReach(0.5, 0)).toBeGreaterThan(interlaceReach(0.5, 1));
  expect(interlaceReach(1, 1)).toBe(1);
  expect(interlaceReach(0, 0)).toBe(0);
});

test("wipe collapses then shrinks", () => {
  expect(wipeExtent(0)).toEqual({ halfH: 1, halfW: 1, glow: 0, fade: 1 });
  const mid = wipeExtent(0.6);
  expect(mid.halfH).toBe(0);
  expect(mid.halfW).toBe(1);
  expect(wipeExtent(1).halfW).toBe(0);
  expect(wipeExtent(1).fade).toBe(0);
});
