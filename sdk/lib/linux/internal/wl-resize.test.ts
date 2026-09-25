import { expect, test } from "bun:test";
import {
  computeResizeGeometry,
  RESIZE_TOP,
  RESIZE_BOTTOM,
  RESIZE_LEFT,
  RESIZE_RIGHT,
} from "../../sdk/platform/vendors/wayland/resize.ts";

const START = { left: 100, top: 80, w: 300, h: 200 };

test("right edge grows width, origin fixed", () => {
  expect(computeResizeGeometry(START, RESIZE_RIGHT, 50, 0)).toEqual({
    left: 100,
    top: 80,
    w: 350,
    h: 200,
  });
});

test("bottom edge grows height, origin fixed", () => {
  expect(computeResizeGeometry(START, RESIZE_BOTTOM, 0, 30)).toEqual({
    left: 100,
    top: 80,
    w: 300,
    h: 230,
  });
});

test("left edge: dragging right shrinks width and moves origin so the right edge stays put", () => {
  const r = computeResizeGeometry(START, RESIZE_LEFT, 40, 0);
  expect(r).toEqual({ left: 140, top: 80, w: 260, h: 200 });
  // right edge anchored: left + w === start.left + start.w
  expect(r.left + r.w).toBe(START.left + START.w);
});

test("top edge: dragging up grows height and moves origin so the bottom edge stays put", () => {
  const r = computeResizeGeometry(START, RESIZE_TOP, 0, -20);
  expect(r).toEqual({ left: 100, top: 60, w: 300, h: 220 });
  expect(r.top + r.h).toBe(START.top + START.h);
});

test("bottom-right corner grows both, origin fixed", () => {
  expect(computeResizeGeometry(START, RESIZE_BOTTOM | RESIZE_RIGHT, 25, 35)).toEqual({
    left: 100,
    top: 80,
    w: 325,
    h: 235,
  });
});

test("top-left corner: both edges anchored to the opposite corner", () => {
  const r = computeResizeGeometry(START, RESIZE_TOP | RESIZE_LEFT, 10, 10);
  expect(r).toEqual({ left: 110, top: 90, w: 290, h: 190 });
  expect(r.left + r.w).toBe(START.left + START.w); // right anchored
  expect(r.top + r.h).toBe(START.top + START.h); // bottom anchored
});

test("min clamp on a left-drag keeps the right edge anchored", () => {
  // Drag the left edge far past the right edge → width clamps to min, right edge stays.
  const r = computeResizeGeometry(START, RESIZE_LEFT, 1000, 0, 60);
  expect(r.w).toBe(60);
  expect(r.left + r.w).toBe(START.left + START.w);
});

test("min clamp on a bottom-drag floors the height", () => {
  const r = computeResizeGeometry(START, RESIZE_BOTTOM, 0, -1000, 60);
  expect(r.h).toBe(60);
  expect(r.top).toBe(80); // top edge fixed for a bottom drag
});

test("per-axis min and max clamp a guest's declared size", () => {
  const shrinking = computeResizeGeometry(
    START,
    RESIZE_RIGHT | RESIZE_BOTTOM,
    -1000,
    -1000,
    { w: 280, h: 190 },
    { w: 300, h: 200 },
  );
  expect(shrinking).toEqual({ left: 100, top: 80, w: 280, h: 190 });

  const growing = computeResizeGeometry(
    START,
    RESIZE_RIGHT | RESIZE_BOTTOM,
    1000,
    1000,
    { w: 280, h: 190 },
    { w: 340, h: 220 },
  );
  expect(growing).toEqual({ left: 100, top: 80, w: 340, h: 220 });
});

test("a zero max is unbounded", () => {
  const r = computeResizeGeometry(START, RESIZE_RIGHT, 500, 0, { w: 100, h: 100 }, { w: 0, h: 0 });
  expect(r.w).toBe(800);
});
