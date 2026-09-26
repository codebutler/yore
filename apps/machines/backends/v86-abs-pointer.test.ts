import { expect, test } from "bun:test";
import { v86AbsPayload } from "./v86-abs-pointer.ts";

const rect = { left: 100, top: 50, width: 640, height: 480 };

test("maps a pointer inside the canvas to a canvas-relative offset + dims", () => {
  expect(v86AbsPayload(100, 50, rect)).toEqual([0, 0, 640, 480]); // top-left corner
  expect(v86AbsPayload(420, 290, rect)).toEqual([320, 240, 640, 480]); // centre
  expect(v86AbsPayload(740, 530, rect)).toEqual([640, 480, 640, 480]); // bottom-right corner
});

test("clamps a pointer outside the canvas to the nearest edge", () => {
  expect(v86AbsPayload(0, 0, rect)).toEqual([0, 0, 640, 480]); // above-left of the canvas
  expect(v86AbsPayload(9999, 9999, rect)).toEqual([640, 480, 640, 480]); // far below-right
  expect(v86AbsPayload(420, -100, rect)).toEqual([320, 0, 640, 480]); // above only
});

test("coerces a degenerate 0-size rect to 1 so the guest-side divide stays finite", () => {
  expect(v86AbsPayload(0, 0, { left: 0, top: 0, width: 0, height: 0 })).toEqual([0, 0, 1, 1]);
});
