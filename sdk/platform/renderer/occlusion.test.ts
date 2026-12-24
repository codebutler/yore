import { expect, test } from "bun:test";
import { occludedFlags, uncoveredParts, type OcclusionEntry } from "./occlusion.ts";

const entry = (
  left: number,
  top: number,
  width: number,
  height: number,
  opaque: boolean,
): OcclusionEntry => ({ rect: { left, top, width, height }, opaque });

test("a window fully inside an opaque window above it is occluded", () => {
  expect(occludedFlags([entry(100, 100, 200, 150, true), entry(0, 0, 800, 600, true)])).toEqual([
    true,
    false,
  ]);
});

test("a window above never gets occluded by one below", () => {
  expect(occludedFlags([entry(0, 0, 800, 600, true), entry(100, 100, 200, 150, true)])).toEqual([
    false,
    false,
  ]);
});

test("a cover with any transparency occludes nothing", () => {
  // Translucent frame, punched-out canvas, rounded corner: all report opaque=false.
  expect(occludedFlags([entry(100, 100, 200, 150, true), entry(0, 0, 800, 600, false)])).toEqual([
    false,
    false,
  ]);
});

test("partial cover is not occlusion, even by one pixel", () => {
  expect(occludedFlags([entry(100, 100, 200, 150, true), entry(101, 0, 800, 600, true)])).toEqual([
    false,
    false,
  ]);
});

test("opaque windows that jointly cover a window occlude it", () => {
  const flags = occludedFlags([
    entry(0, 0, 200, 100, true),
    entry(0, 0, 100, 100, true),
    entry(100, 0, 100, 100, true),
  ]);
  expect(flags).toEqual([true, false, false]);
});

test("a joint cover with a gap, or with one translucent part, is not occlusion", () => {
  // One pixel column left uncovered between the two covers.
  expect(
    occludedFlags([
      entry(0, 0, 200, 100, true),
      entry(0, 0, 100, 100, true),
      entry(101, 0, 99, 100, true),
    ])[0],
  ).toBe(false);
  // Geometrically complete, but one part has transparency.
  expect(
    occludedFlags([
      entry(0, 0, 200, 100, true),
      entry(0, 0, 100, 100, true),
      entry(100, 0, 100, 100, false),
    ])[0],
  ).toBe(false);
});

test("overlapping covers and a cover in the middle leave the right remainder", () => {
  // A centered cover leaves a ring; four edge covers finish it.
  expect(
    occludedFlags([
      entry(0, 0, 300, 300, true),
      entry(100, 100, 100, 100, true),
      entry(0, 0, 300, 100, true),
      entry(0, 200, 300, 100, true),
      entry(0, 100, 100, 100, true),
      entry(200, 100, 100, 100, true),
    ])[0],
  ).toBe(true);
  // Remove one edge cover and a strip stays visible.
  expect(
    occludedFlags([
      entry(0, 0, 300, 300, true),
      entry(100, 100, 100, 100, true),
      entry(0, 0, 300, 100, true),
      entry(0, 200, 300, 100, true),
      entry(0, 100, 100, 100, true),
    ])[0],
  ).toBe(false);
});

test("empty and degenerate rects are never occluded", () => {
  expect(occludedFlags([])).toEqual([]);
  expect(occludedFlags([entry(10, 10, 0, 0, true), entry(0, 0, 100, 100, true)])).toEqual([
    false,
    false,
  ]);
});

test("what no cover lies over is given in parts that do not overlap", () => {
  const page = { left: 100, top: 100, width: 200, height: 100 };
  expect(uncoveredParts(page, [])).toEqual([page]);
  expect(uncoveredParts(page, [{ left: 0, top: 0, width: 50, height: 50 }])).toEqual([page]);
  expect(uncoveredParts(page, [{ left: 0, top: 0, width: 400, height: 400 }])).toEqual([]);

  const covers = [
    { left: 150, top: 120, width: 60, height: 40 },
    { left: 180, top: 80, width: 200, height: 60 },
  ];
  const parts = uncoveredParts(page, covers);
  const holds = (rect: typeof page, x: number, y: number) =>
    x > rect.left && x < rect.left + rect.width && y > rect.top && y < rect.top + rect.height;
  for (let x = 101; x < 300; x += 7) {
    for (let y = 101; y < 200; y += 7) {
      const covered = covers.some((cover) => holds(cover, x, y));
      expect(parts.filter((part) => holds(part, x, y))).toHaveLength(covered ? 0 : 1);
    }
  }
});
