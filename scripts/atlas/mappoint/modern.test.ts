import { expect, test } from "bun:test";
import { toLonLat, toLonLat97 } from "./mad.ts";
import { intersectsCell } from "./modern.ts";

test("a point query at a rounded 2001 cell edge includes the source cell", () => {
  const place = { level: 9, plane: 2, n: 1024, row: 209, col: 1014 };
  const [x, y] = toLonLat97(place, 0, 511);
  const [east] = toLonLat(place, 0, 0);
  expect(x).toBeGreaterThan(east);
  expect(intersectsCell(place, [x, y, x, y], 0x1f46)).toBe(true);
  expect(intersectsCell(place, [x, y, x, y], 0x2711)).toBe(false);
  expect(intersectsCell(place, [x + 1e-8, y, x + 1e-8, y], 0x1f46)).toBe(false);
});
