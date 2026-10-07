import { expect, test } from "bun:test";
import { Color } from "../../std/color.ts";
import type { VectorCanvasNode } from "./vector-canvas-contract.ts";
import {
  vectorFontRole,
  vectorHitAt,
  vectorScenePoint,
  vectorViewTransform,
} from "./vector-canvas-geometry.ts";

const white = { type: "solid", color: Color.hex("#ffffff") } as const;

test("a viewBox is fitted the way SVG fits it: uniformly, centred", () => {
  expect(vectorViewTransform({ width: 200, height: 100 })).toEqual({ scale: 1, dx: 0, dy: 0 });
  expect(
    vectorViewTransform({
      width: 200,
      height: 100,
      viewBox: { x: 10, y: 20, width: 100, height: 50 },
    }),
  ).toEqual({ scale: 2, dx: -20, dy: -40 });
  // A square viewBox in a wide box is centred across it.
  expect(
    vectorViewTransform({
      width: 200,
      height: 100,
      viewBox: { x: 0, y: 0, width: 50, height: 50 },
    }),
  ).toEqual({ scale: 2, dx: 50, dy: 0 });
  // A box pixel back in scene units, kept inside the viewBox.
  const scene = { width: 200, height: 100, viewBox: { x: 10, y: 20, width: 100, height: 50 } };
  expect(vectorScenePoint(scene, 40, 60)).toEqual({ x: 30, y: 50 });
  expect(vectorScenePoint(scene, -5, 500)).toEqual({ x: 10, y: 70 });
});

test("the topmost painted shape decides the hit, through transforms and groups", () => {
  const overlay: VectorCanvasNode[] = [
    {
      kind: "rectangle",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      paint: { type: "none" },
      stroke: { color: Color.accent, width: 2 },
    },
    {
      kind: "rectangle",
      x: 10,
      y: 10,
      width: 8,
      height: 8,
      paint: white,
      hit: { key: "nw", kind: "handle" },
    },
    {
      kind: "ellipse",
      cx: 50,
      cy: -20,
      radiusX: 4,
      radiusY: 4,
      paint: white,
      hit: { key: "rotate", kind: "rotate" },
      transform: { type: "rotate", degrees: 90, cx: 50, cy: 50 },
    },
    {
      kind: "group",
      hit: { key: "3", kind: "anchor", anchor: 3 },
      transform: { type: "scale", x: 200, y: 0, sx: 2, sy: 2 },
      children: [{ kind: "rectangle", x: 0, y: 0, width: 5, height: 5, paint: white }],
    },
    {
      kind: "line",
      x1: 0,
      y1: 150,
      x2: 100,
      y2: 150,
      stroke: { color: Color.accent, width: 4 },
      hit: { key: "l", kind: "control" },
    },
    {
      kind: "path",
      rings: [
        [
          { x: 300, y: 0 },
          { x: 340, y: 0 },
          { x: 340, y: 40 },
          { x: 300, y: 40 },
        ],
        [
          { x: 310, y: 10 },
          { x: 330, y: 10 },
          { x: 330, y: 30 },
          { x: 310, y: 30 },
        ],
      ],
      evenOdd: true,
      paint: white,
      hit: { key: "ring", kind: "handle" },
    },
  ];
  expect(vectorHitAt(overlay, 14, 14)?.key).toBe("nw");
  // The outline's unfilled inside is not a target; its stroke is, standing
  // for nothing.
  expect(vectorHitAt(overlay, 50, 40)).toBeNull();
  expect(vectorHitAt(overlay, 0.5, 40)).toBeNull();
  // Rotated a quarter turn about (50, 50): (50, -20) is drawn at (120, 50).
  expect(vectorHitAt(overlay, 120, 50)?.key).toBe("rotate");
  expect(vectorHitAt(overlay, 50, -20)).toBeNull();
  // A group's hit stands for its children; its scale applies.
  expect(vectorHitAt(overlay, 208, 8)?.key).toBe("3");
  expect(vectorHitAt(overlay, 50, 151.5)?.key).toBe("l");
  expect(vectorHitAt(overlay, 50, 153)).toBeNull();
  expect(vectorHitAt(overlay, 305, 5)?.key).toBe("ring");
  expect(vectorHitAt(overlay, 320, 20)).toBeNull();
});

test("a CSS family list draws in the first bundled face the host has", () => {
  const has =
    (...roles: string[]) =>
    (role: string) =>
      roles.includes(role);
  expect(vectorFontRole("VT323, monospace", has("ui", "mono"))).toBe("ui");
  expect(vectorFontRole("'Share Tech Mono', monospace", has("ui", "mono"))).toBe("mono");
  expect(vectorFontRole("Georgia, serif", has("ui", "serif"))).toBe("serif");
  expect(vectorFontRole("Georgia, serif", has("ui"))).toBe("ui");
  expect(vectorFontRole("sans-serif", has("ui", "prose"))).toBe("prose");
});
