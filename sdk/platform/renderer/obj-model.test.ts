import { expect, test } from "bun:test";
import { parseObj } from "./obj-model.ts";

const vertices = "v 0 0 0\nv 2 0 0\nv 2 2 0\nv 0 2 0\n";
test("OBJ supports relative indices and generates normals for a polygon", () => {
  const mesh = parseObj(vertices + "f -4 -3 -2 -1\n");
  expect(mesh.indices).toEqual([0, 1, 2, 0, 2, 3]);
  expect(mesh.normals).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  expect(mesh.positions[0]).toBeCloseTo(-3 / Math.sqrt(2));
});
test("OBJ keeps independent normal indices and accepts texture references", () => {
  const mesh = parseObj(vertices + "vt 0 0\nvn 0 0 -2\nf 1/1/1 2/1/1 3/1/1\nf 1//1 3//1 4//1\n");
  expect(mesh.positions).toHaveLength(12);
  expect(mesh.normals).toEqual([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]);
});
test("OBJ validates missing faces, invalid indices and non-finite coordinates", () => {
  for (const face of ["f 0 1 2", "f 1 2 5", "f -5 -2 -1", "f 1//1 2 3", "f 1.5 2 3"])
    expect(() => parseObj(vertices + face)).toThrow("OBJ line");
  expect(() => parseObj(vertices)).toThrow("no polygon faces");
  expect(() => parseObj("v NaN 0 0\nf 1 1 1")).toThrow("finite");
  expect(() => parseObj(vertices + "curv 1 2 3")).toThrow("export a polygon mesh");
});
test("OBJ smooth groups share computed normals while flat faces split vertices", () => {
  const input = "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\n";
  const faces = "f 1 2 3\nf 1 4 2\n";
  expect(parseObj(input + faces).positions).toHaveLength(18);
  const smooth = parseObj(input + "s 1\n" + faces);
  expect(smooth.positions).toHaveLength(12);
  expect(smooth.normals[1]).toBeCloseTo(Math.SQRT1_2);
  expect(smooth.normals[2]).toBeCloseTo(Math.SQRT1_2);
});

test("named smoothing groups cannot alias a flat face's generated normals", () => {
  const mesh = parseObj("v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\ns face1\nf 1 4 2\n");
  expect(mesh.positions.length / 3).toBe(6);
});
