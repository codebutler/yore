import { expect, test } from "bun:test";
import { clampBacking, freshSampleCount } from "./protocol.ts";

test("freshSampleCount is the samples one frame brings, within the window", () => {
  expect(freshSampleCount(1 / 60, 48000, 2048)).toBe(800);
  expect(freshSampleCount(1, 48000, 2048)).toBe(2048);
  expect(freshSampleCount(-1, 48000, 2048)).toBe(0);
  expect(freshSampleCount(Number.NaN, 48000, 2048)).toBe(0);
});

test("clampBacking scales, rounds and never gives an empty surface", () => {
  expect(clampBacking({ width: 0, height: 0 }, 2)).toEqual({ width: 1, height: 1 });
  expect(clampBacking({ width: 150.4, height: 60 }, 2)).toEqual({ width: 301, height: 120 });
});
