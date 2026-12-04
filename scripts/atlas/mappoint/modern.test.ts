import { expect, test } from "bun:test";
import { modernProjection, readDirectory, rowWidth97, toLonLat, toLonLat97 } from "./mad.ts";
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

test("European 0x2329 data uses the modern stream directory and rectangular cell", () => {
  const header = new Uint8Array(0x70);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x2329, true);
  view.setUint32(4, 1, true);
  view.setUint32(0x40, 512, true);
  view.setUint32(0x44, 96, true);
  header.set(new TextEncoder().encode("GeoGemGrid"), 0x48);
  expect(readDirectory(header).streams).toEqual([
    { name: "GeoGemGrid", offset: 512, size: 96, flags: 0 },
  ]);
  const place = { level: 9, plane: 0, n: 1024, row: 595, col: 55 };
  const east = toLonLat(place, 1023, 511);
  expect(modernProjection(0x2329)(place, 1023, 511)).toEqual(east);
  expect(intersectsCell(place, [...east, ...east], 0x2329)).toBe(true);
  const width = rowWidth97(place, 511);
  expect(width).toBeLessThan(1023);
  expect(toLonLat97(place, width, 511)[0]).toBeCloseTo(east[0], 12);
});
