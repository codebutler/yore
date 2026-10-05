import { expect, test } from "bun:test";
import { projectiveCoordinates, type PlanePoint } from "./projective-coordinates.ts";

test("editor coordinates invert perspective for offscreen text as well as the viewport", () => {
  const points = [
    { x: 0, y: 0 },
    { x: 64, y: 0 },
    { x: 0, y: 64 },
    { x: 64, y: 64 },
  ];
  // Translation, rotation about X, perspective, and a nonzero transform origin.
  const project = ({ x, y }: PlanePoint) => {
    const w = 1 + (y * Math.sin(0.15)) / 1200;
    return { x: 420 + (x - 300) / w, y: 80 + (y * Math.cos(0.15)) / w };
  };
  const inverse = projectiveCoordinates(points.map(project), points);
  for (const point of [...points, { x: 1250, y: 1950 }, { x: -300, y: -150 }]) {
    const result = inverse(project(point));
    expect(result.x).toBeCloseTo(point.x, 6);
    expect(result.y).toBeCloseTo(point.y, 6);
  }
});

test("singular presentation is rejected rather than producing invalid scroll offsets", () => {
  const points = Array.from({ length: 4 }, () => ({ x: 0, y: 0 }));
  expect(() => projectiveCoordinates(points, points)).toThrow("singular");
});
