import { expect, test } from "bun:test";
import { occludedFlags, type OcclusionEntry } from "./occlusion.ts";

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

test("two partial covers are not unioned: the answer fails toward presented", () => {
  const flags = occludedFlags([
    entry(0, 0, 200, 100, true),
    entry(0, 0, 100, 100, true),
    entry(100, 0, 100, 100, true),
  ]);
  expect(flags[0]).toBe(false);
});

test("empty and degenerate rects are never occluded", () => {
  expect(occludedFlags([])).toEqual([]);
  expect(occludedFlags([entry(10, 10, 0, 0, true), entry(0, 0, 100, 100, true)])).toEqual([
    false,
    false,
  ]);
});
