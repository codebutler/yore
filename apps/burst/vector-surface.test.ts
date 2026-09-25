import { expect, test } from "bun:test";
import { createVectorSurface } from "./vector-surface.ts";

test("vector surface stores semantic shapes without renderer vocabulary", () => {
  const surface = createVectorSurface();
  surface.setContent(
    [
      {
        kind: "rectangle",
        x: 1,
        y: 2,
        width: 3,
        height: 4,
        paint: { type: "solid", color: "#123456" },
        stroke: { color: "#456789", width: 2 },
      },
    ],
    640,
    480,
  );

  expect(surface.content.nodes).toEqual([
    {
      kind: "rectangle",
      x: 1,
      y: 2,
      width: 3,
      height: 4,
      paint: { type: "solid", color: "#123456" },
      stroke: { color: "#456789", width: 2 },
    },
  ]);
});

test("vector surface keeps semantic hit targets on overlay nodes", () => {
  const surface = createVectorSurface();
  surface.setOverlay(
    [
      { kind: "rectangle", x: 0, y: 0, width: 4, height: 4, hit: { key: "se", kind: "handle" } },
      {
        kind: "ellipse",
        cx: 8,
        cy: 8,
        radiusX: 3,
        radiusY: 3,
        hit: { key: "rotate", kind: "rotate" },
      },
      {
        kind: "rectangle",
        x: 1,
        y: 1,
        width: 2,
        height: 2,
        hit: { key: "3", kind: "anchor", anchor: 3 },
      },
      {
        kind: "ellipse",
        cx: 1,
        cy: 1,
        radiusX: 2,
        radiusY: 2,
        hit: { key: "2:1", kind: "control", hpt: { index: 2, which: 1 } },
      },
    ],
    640,
    480,
  );

  expect(surface.overlay.nodes.map((node) => node.hit)).toEqual([
    { key: "se", kind: "handle" },
    { key: "rotate", kind: "rotate" },
    { key: "3", kind: "anchor", anchor: 3 },
    { key: "2:1", kind: "control", hpt: { index: 2, which: 1 } },
  ]);
});
