import { expect, test } from "bun:test";
import { tic80InputPoint } from "./tic80-worker-host.ts";

test("TIC-80 input coordinates preserve normalized and pixel payloads", () => {
  expect(tic80InputPoint({ fx: 0.5, fy: 0.25 }, 240, 136)).toEqual({ x: 120, y: 34 });
  expect(tic80InputPoint({ x: 17, y: 23 }, 240, 136)).toEqual({ x: 17, y: 23 });
  expect(tic80InputPoint({}, 240, 136)).toEqual({ x: 0, y: 0 });
});
