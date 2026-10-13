import { expect, test } from "bun:test";
import { MeshView } from "./mesh.ts";
import { builtinControlType } from "../wren/runtime/controls/registry.ts";

const positions = [-1, -1, 0, 1, -1, 0, 0, 1, 0];
const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1];

test("invalid geometry and camera values are rejected", () => {
  const view = new MeshView().mesh(positions, normals, [0, 1, 2]);

  expect(() => view.mesh(positions, normals, [0, 1, 3])).toThrow("index outside");
  expect(() => view.mesh(positions, [0, 1], [0, 1, 2])).toThrow("matching normals");
  expect(() => view.mesh([NaN, ...positions.slice(1)], normals, [0, 1, 2])).toThrow("finite");
  expect(() => view.camera(0)).toThrow("distance");
  expect(() => view.spin(Infinity)).toThrow("finite");
  expect(() => view.material(2, 0, 0)).toThrow("between");
});

test("Wrench wraps the same TypeScript MeshView in design and run modes", () => {
  const meshview = builtinControlType("MeshView")!;
  for (const mode of ["design", "run"] as const) {
    const control = meshview.build(mode, meshview.defaultProps("meshView1"));
    expect(control.widget).toBeInstanceOf(MeshView);
    control.dispose();
  }
});

test("Bezier patches reject unsafe tessellation", () => {
  const view = new MeshView();
  const points = [0, 0, 0];
  const patches = Array(16).fill(1);
  view.bezierPatches(points, patches, 12);
  expect(() => view.bezierPatches([0, 0, 0], patches, 0)).toThrow("segments");
  expect(() => view.bezierPatches([0, 0, 0], patches, 41)).toThrow("segments");
  expect(() => view.bezierPatches([0, 0, 0], [0, ...patches.slice(1)], 4)).toThrow("indices");
  expect(() => view.bezierPatches([0, 0, 0], Array(16 * 40).fill(1), 40)).toThrow("65536");
});
