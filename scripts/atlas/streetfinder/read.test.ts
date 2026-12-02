import { expect, test } from "bun:test";
import { readMap, verifyIndex } from "./read.ts";

test("an index page must fit the file and expand to its exact declared size", () => {
  const stream = Buffer.from([0, 4, 0x82, 0x24, 0x25, 0x8f, 0x80, 0x7f]); // blast.c example
  const page = Buffer.alloc(16 + stream.length);
  page.writeUInt16LE(0x3f67);
  page.writeUInt32LE(13, 2);
  page.writeUInt16LE(2048, 6);
  page.writeUInt32LE(16, 8);
  page.writeUInt16LE(stream.length, 12);
  stream.copy(page, 16);
  expect(verifyIndex(page)).toBe(1);
  expect(() => verifyIndex(page.subarray(0, 16))).toThrow("packed page fits");
  page.writeUInt32LE(12, 2);
  expect(() => verifyIndex(page)).toThrow("inflated page length");
});

test("a detailed line unwraps its first vertex and adds signed deltas", () => {
  const ann = Buffer.alloc(10);
  ann.writeUInt16LE(0x3f67);
  ann.writeUInt16LE(4096, 6);
  const map = Buffer.alloc(68 + 72);
  map.writeUInt16LE(68);
  map.write("ETAKATE", 61);
  const tile = map.subarray(68);
  tile.writeUInt16LE(72);
  tile.writeUInt16LE(48, 2);
  tile.writeUInt16LE(48, 12);
  tile.writeUInt16LE(64, 14);
  tile.writeUInt16LE(1, 20);
  tile.writeInt32LE(-65536, 26);
  tile.writeUInt16LE(16, 48);
  tile.writeUInt16LE(3, 50);
  tile.writeUInt16LE(65535, 64);
  tile.set([2, 255, 253, 4], 68);
  const points: number[][] = [];
  const unit = 360 / 2 ** 24;
  const result = readMap(map, ann, (_name, x, y, index) =>
    points.push([x / unit, y / unit, index]),
  );
  expect(result.vertices).toBe(3);
  expect(points).toEqual([
    [-65537, 0, 0],
    [-65535, -1, 1],
    [-65538, 3, 2],
  ]);
  tile.writeUInt32LE(7, 52);
  expect(() => readMap(map, ann)).toThrow("line references annotation record");
});
