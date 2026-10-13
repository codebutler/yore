import { expect, test } from "bun:test";
import { tessellatePatches } from "./mesh-geometry.ts";

test("an arbitrary flat patch tessellates with unit normals and valid triangle indices", () => {
  const points: number[] = [];
  for (let row = 0; row < 4; row++)
    for (let col = 0; col < 4; col++) points.push(col / 3, 0, row / 3);
  const mesh = tessellatePatches(
    points,
    Array.from({ length: 16 }, (_, i) => i + 1),
    4,
  );
  expect(mesh.positions).toHaveLength(25 * 3);
  expect(mesh.indices).toHaveLength(16 * 6);
  expect(Array.from(mesh.indices).every((i) => i >= 0 && i < 25)).toBe(true);
  for (let i = 0; i < mesh.normals.length; i += 3) {
    expect(mesh.normals[i]).toBeCloseTo(0);
    expect(Math.abs(mesh.normals[i + 1]!)).toBeCloseTo(1);
    expect(mesh.normals[i + 2]).toBeCloseTo(0);
  }
});

test("a fully collapsed patch keeps finite normals", () => {
  const mesh = tessellatePatches([0, 0, 0], Array(16).fill(1), 2);
  expect(Array.from(mesh.normals).every(Number.isFinite)).toBe(true);
});
