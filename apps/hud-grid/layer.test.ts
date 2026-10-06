import { expect, test } from "bun:test";
import { bracketPaths, edgeTicks, insideAny, makeDrift, stepDrift } from "./layer.ts";

test("ticks every 5 cells, major every 20, on all four edges", () => {
  const ticks = edgeTicks(200, 100, 10);
  // Top-edge ticks are the vertical ones anchored at y=0 (the side edges
  // also have a tick at y=0, pointing inward horizontally).
  const top = ticks.filter((t) => t.y1 === 0 && t.x1 === t.x2);
  expect(top.map((t) => t.x1)).toEqual([0, 50, 100, 150, 200]);
  expect(top.filter((t) => t.major).map((t) => t.x1)).toEqual([0, 200]);
  expect(ticks.some((t) => t.x1 === 200 && t.x2 === 200 - 4)).toBe(true);
});

test("four brackets of three points", () => {
  const b = bracketPaths(800, 600);
  expect(b.length).toBe(4);
  for (const p of b) expect(p.length).toBe(3);
  expect(b[0]![1]).toEqual([16, 16]);
});

test("drift rises and wraps", () => {
  const g = makeDrift(3, 100, 100, () => 0.5);
  const up = stepDrift(g, 1, 100, () => 0.5);
  expect(up[0]!.y).toBe(g[0]!.y - 6);
  const wrapped = stepDrift([{ x: 0, y: -1, text: "0A" }], 1, 100, () => 0.5);
  expect(wrapped[0]!.y).toBe(100 + 12);
});

test("the readout hides over an obstacle, edges half-open", () => {
  const rects = [[10, 10, 50, 40]] as const;
  expect(insideAny(rects, 10, 10)).toBe(true);
  expect(insideAny(rects, 49, 39)).toBe(true);
  expect(insideAny(rects, 50, 20)).toBe(false);
  expect(insideAny([], 20, 20)).toBe(false);
});
