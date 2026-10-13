import { expect, test } from "bun:test";
import { titledFrameEdges } from "./titled-frame.ts";
import { edgeStrokeRects } from "./edge-strokes.ts";
import type { Rect } from "./types.ts";

const frame: Rect = { left: 10, top: 20, right: 210, bottom: 120, width: 200, height: 100 };

test("titled frame leaves the complete title open and keeps the side and bottom edges", () => {
  const title: Rect = { left: 23, top: 20, right: 83, bottom: 34, width: 60, height: 14 };
  const edges = titledFrameEdges(frame, title, 1);
  expect(edges.slice(0, 2).map(({ left, right, top }) => [left, right, top])).toEqual([
    [10, 23, 27],
    [83, 210, 27],
  ]);
  expect(edges[2].left).toBe(frame.left);
  expect(edges[3].right).toBe(frame.right);
  expect(edges[4].bottom).toBe(frame.bottom);
  expect(edges.every((edge) => edge.width >= 0 && edge.height >= 0)).toBe(true);
});

test("empty titles close the notch, and an oversized title never creates negative edges", () => {
  expect(titledFrameEdges(frame, null, 1)[0]).toMatchObject({ left: 10, right: 210, top: 20 });
  const edges = titledFrameEdges(
    frame,
    { left: -30, top: 20, right: 300, bottom: 34, width: 330, height: 14 },
    1,
  );
  expect(edges).toHaveLength(3);
  expect(titledFrameEdges(frame, null, 0)).toEqual([]);
});

test("edge strokes paint independently of layout and retain dash and dot patterns", () => {
  const solid = { width: 2, pattern: "solid" as const, color: { token: "foreground" as const } };
  const edges = edgeStrokeRects(frame, { top: solid, left: solid });
  expect(edges.map((edge) => edge.rect)).toEqual([
    { left: 9, top: 19, right: 211, bottom: 21, width: 202, height: 2 },
    { left: 9, top: 19, right: 11, bottom: 121, width: 2, height: 102 },
  ]);
  expect(edgeStrokeRects(frame, { top: { ...solid, width: 0 } })).toEqual([]);
  const dotted = edgeStrokeRects(frame, { bottom: { ...solid, pattern: "dotted" } });
  expect(dotted[0].rect.width).toBe(2);
  expect(dotted[1].rect.left - dotted[0].rect.right).toBe(2);
  const dashed = edgeStrokeRects(frame, { right: { ...solid, pattern: "dashed" } });
  expect(dashed[0].rect.height).toBe(6);
  expect(dashed[1].rect.top - dashed[0].rect.bottom).toBe(4);
});
