import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { inverseTransformPoint, paintTransform, type PaintTransform } from "./paint-transform.ts";

const rect = { left: 10, top: 20, right: 30, bottom: 30, width: 20, height: 10 };
const lengths = (value: { unit: string; value?: number }, axis: "x" | "y") => {
  if (value.unit !== "percent") throw new Error("Unexpected length");
  return (
    (requireFixture(value.value, "paint-transform.test.ts:7: expected value.value") *
      (axis === "x" ? rect.width : rect.height)) /
    100
  );
};
const point = (m: PaintTransform, x: number, y: number) => ({
  x: m[0] * x + m[2] * y + m[4],
  y: m[1] * x + m[3] * y + m[5],
});

test("transform percentages use own border dimensions and scale/rotate follow CSS order", () => {
  const matrix = paintTransform(
    {
      translateX: { unit: "percent", value: 50 },
      translateY: { unit: "percent", value: 100 },
      scaleX: 2,
      scaleY: 3,
      rotateDegrees: 90,
      originX: "left",
      originY: "top",
    },
    rect,
    lengths,
  );
  const actual = point(matrix, 12, 21);
  expect(actual.x).toBeCloseTo(18);
  expect(actual.y).toBeCloseTo(36);
  const original = requireFixture(
    inverseTransformPoint(matrix, actual),
    "paint-transform.test.ts:31: expected inverseTransformPoint(matrix, actual)",
  );
  expect(original.x).toBeCloseTo(12);
  expect(original.y).toBeCloseTo(21);
});

test("default centered origin, reflections, and singular transforms have explicit geometry", () => {
  const matrix = paintTransform({ scaleX: -1, scaleY: 2 }, rect, lengths);
  expect(point(matrix, 10, 20)).toEqual({ x: 30, y: 15 });
  expect(inverseTransformPoint(matrix, { x: 30, y: 15 })).toEqual({ x: 10, y: 20 });
  expect(
    inverseTransformPoint(paintTransform({ scaleX: 0 }, rect, lengths), { x: 10, y: 20 }),
  ).toBeNull();
  expect(() => paintTransform({ rotateYDegrees: 30 }, rect, lengths)).toThrow("3D transforms");
  expect(() => paintTransform({ scaleX: NaN }, rect, lengths)).toThrow(
    "Invalid Skia paint transform",
  );
});

test("fractional transform origins retain the authored pivot", () => {
  const matrix = paintTransform(
    { originX: 0.5, originY: 0.9, rotateDegrees: 35, scaleX: 1.2 },
    rect,
    lengths,
  );
  const pivot = { x: 20, y: 29 };
  expect(point(matrix, pivot.x, pivot.y).x).toBeCloseTo(pivot.x);
  expect(point(matrix, pivot.x, pivot.y).y).toBeCloseTo(pivot.y);
});
