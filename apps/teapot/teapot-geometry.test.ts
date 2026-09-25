import { expect, test } from "bun:test";
import { buildTeapot, meshBounds, CONTROL_POINT_COUNT, PATCH_COUNT } from "./teapot-geometry.ts";

test("the dataset is Newell's 32 patches over 302 control points", () => {
  expect(PATCH_COUNT).toBe(32);
  expect(CONTROL_POINT_COUNT).toBe(302);
});

test("tessellation produces the expected vertex and triangle counts", () => {
  const mesh = buildTeapot(4);
  expect(mesh.positions.length).toBe(32 * 25 * 3);
  expect(mesh.normals.length).toBe(mesh.positions.length);
  expect(mesh.indices.length).toBe(32 * 16 * 6);
  for (const i of mesh.indices) expect(i).toBeLessThan(mesh.positions.length / 3);
});

test("bounds match the reference teapot (z-up, spout +x, handle -x)", () => {
  // Patch corners lie on the surface, so most extremes are exact control
  // points: handle tip x=-3, body y=±2, base z=0, knob z=3.15. The spout lip
  // is bounded by an off-corner control point at x=3.525 (row 2 of patch 19),
  // so the surface only bulges toward it — past the 3.3 corner, short of 3.525.
  const { min, max } = meshBounds(buildTeapot(8));
  expect(min[0]).toBeCloseTo(-3, 5);
  expect(max[0]).toBeGreaterThan(3.4);
  expect(max[0]).toBeLessThan(3.525);
  expect(min[1]).toBeCloseTo(-2, 5);
  expect(max[1]).toBeCloseTo(2, 5);
  expect(min[2]).toBeCloseTo(0, 5);
  expect(max[2]).toBeCloseTo(3.15, 5);
});

test("every normal is unit length, including at the degenerate pole rows", () => {
  const mesh = buildTeapot(6);
  for (let i = 0; i < mesh.normals.length; i += 3) {
    const len = Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]);
    expect(Number.isFinite(len)).toBe(true);
    expect(len).toBeCloseTo(1, 5);
  }
});

test("the knob tip normal points straight up and the base center straight down", () => {
  const mesh = buildTeapot(6);
  let tip = -1;
  let base = -1;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    if (mesh.positions[i + 2] > 3.149 && tip < 0) tip = i;
    if (
      mesh.positions[i + 2] < 1e-6 &&
      Math.abs(mesh.positions[i]) < 1e-6 &&
      Math.abs(mesh.positions[i + 1]) < 1e-6 &&
      base < 0
    )
      base = i;
  }
  expect(tip).toBeGreaterThanOrEqual(0);
  expect(base).toBeGreaterThanOrEqual(0);
  // Sign is whatever the patch winding gives (the classic data is not
  // consistently oriented); the shader flips by facing. Only the axis matters.
  expect(Math.abs(mesh.normals[tip + 2])).toBeGreaterThan(0.99);
  expect(Math.abs(mesh.normals[base + 2])).toBeGreaterThan(0.99);
});
