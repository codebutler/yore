import { required as requirePresent } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { scrollRasterRepairs } from "./scroll-raster-repair.ts";

const box = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
  width: right - left,
  height: bottom - top,
});
const client = box(0, 0, 100, 80),
  origin = { left: 0, top: 0 };

test("a top fringe is repaired in place and where scrolling carries it", () => {
  const fringe = [box(0, -5, 100, 2)];
  expect(scrollRasterRepairs(client, fringe, 10, 1, origin)).toEqual([
    box(0, 70, 100, 80),
    box(0, 0, 100, 2),
  ]);
  // Old top pixels move down. Repainting only the fixed top would leave a
  // duplicate line at y=10..12; the new exposed strip is extended through it.
  expect(scrollRasterRepairs(client, fringe, -10, 1, origin)).toEqual([box(0, 0, 100, 12)]);
});

test("an L-shaped repair does not become a full viewport bounding box", () => {
  const regions = requirePresent(
    scrollRasterRepairs(client, [box(-2, -2, 2, 82)], 10, 1, origin),
    "scrollRasterRepairs(client, [box(-2, -2, 2, 82)], 10, 1, origin)",
  );
  expect(regions).toEqual([box(0, 70, 100, 80), box(0, 0, 2, 80)]);
  expect(regions.reduce((sum, r) => sum + r.width * r.height, 0)).toBe(1160);
});

test("pixels outside the source viewport are never treated as displaced content", () => {
  expect(scrollRasterRepairs(client, [box(0, -12, 100, -2)], -10, 1, origin)).toEqual([
    box(0, 0, 100, 10),
  ]);
});

test("fractional stationary extents expand to the backing's physical pixel grid", () => {
  const offset = { left: 1 / 3, top: 2 / 3 };
  const viewport = box(offset.left, offset.top, 100 + offset.left, 80 + offset.top);
  const extent = box(10.1, 20.1, 15.1, 24.1);
  const regions = requirePresent(
    scrollRasterRepairs(viewport, [extent], 10, 1.5, offset),
    "scrollRasterRepairs(viewport, [extent], 10, 1.5, offset)",
  );
  for (const r of regions)
    for (const [value, base] of [
      [r.left, offset.left],
      [r.right, offset.left],
      [r.top, offset.top],
      [r.bottom, offset.top],
    ])
      expect((value - base) * 1.5).toBeCloseTo(Math.round((value - base) * 1.5), 9);
  for (const y of [20.1, 24.1, 10.1, 14.1])
    expect(
      regions.some(
        (r) => r.left <= extent.left && r.right >= extent.right && r.top <= y && r.bottom >= y,
      ),
    ).toBe(true);
});

test("large or fragmented repairs use the full path, while no movement needs no repairs", () => {
  expect(scrollRasterRepairs(client, [client], 10, 1, origin)).toBeNull();
  const scattered = Array.from({ length: 10 }, (_, i) => box(i * 8, 30, i * 8 + 1, 31));
  expect(scrollRasterRepairs(client, scattered, 10, 1, origin)).toBeNull();
  expect(scrollRasterRepairs(client, [client], 0, 1, origin)).toEqual([]);
  expect(scrollRasterRepairs(client, [], 80, 1, origin)).toBeNull();
});
