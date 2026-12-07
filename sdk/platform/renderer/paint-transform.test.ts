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
  expect(() => paintTransform({ scaleX: NaN }, rect, lengths)).toThrow(
    "Invalid Skia paint transform",
  );
  expect(() => paintTransform({ rotateYDegrees: NaN }, rect, lengths)).toThrow(
    "Invalid Skia paint transform",
  );
});

test("static rotateYDegrees projects orthogonally in CSS transform order", () => {
  // 60 degrees foreshortens X by 0.5 about the default centered origin (20, 25).
  const sixty = paintTransform({ rotateYDegrees: 60 }, rect, lengths);
  const topLeft = point(sixty, 10, 20);
  expect(topLeft.x).toBeCloseTo(15);
  expect(topLeft.y).toBeCloseTo(20);
  expect(point(sixty, 20, 25)).toEqual({ x: 20, y: 25 });
  const roundtrip = requireFixture(
    inverseTransformPoint(sixty, topLeft),
    "expected inverse of 60-degree rotateY",
  );
  expect(roundtrip.x).toBeCloseTo(10);
  expect(roundtrip.y).toBeCloseTo(20);

  // 180 degrees reflects horizontally around the pivot; 90/270 degrees are edge-on singular.
  const flipped = paintTransform({ rotateYDegrees: 180 }, rect, lengths);
  expect(point(flipped, 10, 20)).toEqual({ x: 30, y: 20 });
  expect(inverseTransformPoint(flipped, { x: 30, y: 20 })).toEqual({ x: 10, y: 20 });
  for (const deg of [90, 270, -90]) {
    const edgeOn = paintTransform({ rotateYDegrees: deg }, rect, lengths);
    expect(point(edgeOn, 10, 20)).toEqual({ x: 20, y: 20 });
    expect(inverseTransformPoint(edgeOn, { x: 20, y: 20 })).toBeNull();
  }

  // Combined translate * scale * rotate * rotateY matches CSS order around origin.
  const combined = paintTransform(
    {
      translateX: 5,
      scaleX: 2,
      scaleY: 3,
      rotateDegrees: 90,
      rotateYDegrees: 60,
      originX: "left",
      originY: "top",
    },
    rect,
    lengths,
  );
  const projected = point(combined, 12, 21);
  expect(projected.x).toBeCloseTo(13);
  expect(projected.y).toBeCloseTo(23);
  const back = requireFixture(
    inverseTransformPoint(combined, projected),
    "expected inverse of combined rotateY transform",
  );
  expect(back.x).toBeCloseTo(12);
  expect(back.y).toBeCloseTo(21);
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
