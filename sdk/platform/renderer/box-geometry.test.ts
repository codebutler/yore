import { expect, test } from "bun:test";
import { roundedBox, roundedBoxContains } from "./box-geometry.ts";
import type { PaintState, Rect } from "./types.ts";

const rect: Rect = {
  left: 0,
  top: 0,
  right: 100,
  bottom: 40,
  width: 100,
  height: 40,
};

test("named corner radii normalize proportionally and scalar radii remain equivalent", () => {
  expect(roundedBox(rect, { radius: 12 }, "border")).toEqual(
    roundedBox(
      rect,
      {
        radius: { topLeft: 12, topRight: 12, bottomRight: 12, bottomLeft: 12 },
      },
      "border",
    ),
  );
  expect(
    roundedBox(
      { ...rect, bottom: 100, height: 100 },
      {
        radius: { topLeft: 80, topRight: 40, bottomRight: 20, bottomLeft: 60 },
      },
      "border",
    ).radii,
  ).toEqual([80 / 1.4, 80 / 1.4, 40 / 1.4, 40 / 1.4, 20 / 1.4, 20 / 1.4, 60 / 1.4, 60 / 1.4]);
});

test("padding radii renormalize after unequal per-edge border subtraction", () => {
  const tall = { ...rect, bottom: 100, height: 100 };
  const paint: PaintState = {
    radius: { topLeft: 60, topRight: 40, bottomRight: 0, bottomLeft: 0 },
    border: {
      width: 0,
      pattern: "solid",
      color: { rgb: [0, 0, 0], opacity: 1 },
    },
    borderLeft: {
      width: 70,
      pattern: "solid",
      color: { rgb: [0, 0, 0], opacity: 1 },
    },
  };
  const inner = roundedBox(tall, paint, "padding");
  expect(inner.rect).toEqual({
    left: 70,
    top: 0,
    right: 100,
    bottom: 100,
    width: 30,
    height: 100,
  });
  expect(inner.radii).toEqual([0, 45, 30, 30, 0, 0, 0, 0]);
  expect(roundedBoxContains(inner, { x: 71, y: 1 })).toBe(true);
  expect(roundedBoxContains(inner, { x: 99, y: 1 })).toBe(false);
});

test("padding geometry clamps borders thicker than the box", () => {
  const small = {
    left: 0,
    top: 0,
    right: 40,
    bottom: 30,
    width: 40,
    height: 30,
  };
  const thick = {
    width: 70,
    pattern: "solid" as const,
    color: { rgb: [0, 0, 0], opacity: 1 },
  };
  expect(roundedBox(small, { borderLeft: thick }, "padding").rect).toEqual({
    left: 40,
    top: 0,
    right: 40,
    bottom: 30,
    width: 0,
    height: 30,
  });
  expect(
    roundedBox(
      small,
      {
        borderTop: thick,
        borderRight: thick,
        borderBottom: thick,
        borderLeft: thick,
      },
      "padding",
    ).rect,
  ).toEqual({ left: 40, top: 30, right: 40, bottom: 30, width: 0, height: 0 });
});

test("a percentage radius is an ellipse of the box's width and height", () => {
  expect(roundedBox(rect, { radius: { percent: [50, 22] } }, "border").radii).toEqual([
    50, 8.8, 50, 8.8, 50, 8.8, 50, 8.8,
  ]);
});
