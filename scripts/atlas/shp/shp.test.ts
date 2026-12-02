import { describe, expect, test } from "bun:test";
import { readShp, type ShpRecord } from "./shp.ts";
import { writeShp } from "./testing.ts";

const f = (...n: number[]) => new Float64Array(n);
const LINES: ShpRecord[] = [
  { parts: [f(0, 0, 1, 1, 2, 0), f(5, 5, 6, 7)] },
  { parts: [] },
  { parts: [f(-3, -4, 8, 9)] },
];

describe("readShp", () => {
  test("reads PolyLine and Polygon parts", () => {
    const l = readShp(writeShp(3, LINES), { accept: [3], what: "src" });
    expect(l.type).toBe(3);
    expect(l.bbox).toEqual([-3, -4, 8, 9]);
    expect(l.records.map((r) => r.parts.map((p) => [...p]))).toEqual(
      LINES.map((r) => r.parts.map((p) => [...p])),
    );
    const poly: ShpRecord[] = [{ parts: [f(0, 0, 4, 0, 4, 4, 0, 4, 0, 0)] }];
    const p = readShp(writeShp(5, poly), { accept: [3, 5], what: "src" });
    expect(p.type).toBe(5);
    expect([...(p.records[0]?.parts[0] ?? [])]).toEqual([...(poly[0]?.parts[0] ?? [])]);
  });
  test("null record has no parts", () => {
    expect(readShp(writeShp(3, LINES), { accept: [3], what: "s" }).records[1]?.parts).toEqual([]);
  });
  const read = (b: Uint8Array) => readShp(b, { accept: [3], what: "src" });
  const fails = (b: Uint8Array, re: RegExp): void => {
    expect(() => read(b)).toThrow(re);
  };
  test("file code", () => {
    const b = writeShp(3, LINES);
    b[3] = 0;
    fails(b, /src: .*9994/);
  });
  test("bad version", () => {
    const b = writeShp(3, LINES);
    new DataView(b.buffer).setInt32(28, 999, true);
    fails(b, /src: shp version 999/);
  });
  test("shape type not accepted", () => {
    const b = writeShp(3, LINES);
    new DataView(b.buffer).setInt32(32, 1, true);
    fails(b, /src: shape type 1/);
  });
  test("record out of order", () => {
    const b = writeShp(3, LINES);
    new DataView(b.buffer).setInt32(100 + 8 + (44 + 8 + 5 * 16) + 8 + 4, 5, false);
    fails(b, /src: record 5.*record 3/);
  });
  test("record length runs past the end", () => {
    const b = writeShp(3, LINES);
    new DataView(b.buffer).setInt32(100 + 4, 9999, false);
    fails(b, /src: .*truncated/);
    fails(writeShp(3, LINES).subarray(0, 150), /truncated/);
  });
  test("a huge point count is rejected before anything is allocated", () => {
    const b = writeShp(3, [{ parts: [f(0, 0, 1, 1)] }]);
    new DataView(b.buffer).setInt32(100 + 8 + 40, 0x7fffffff, true);
    fails(b, /src: record 1 truncated/);
  });
  test("per-record shape type and part indexes", () => {
    const t = writeShp(3, LINES);
    new DataView(t.buffer).setInt32(108, 5, true);
    fails(t, /src: record 1 has shape type 5/);
    const p = writeShp(3, LINES);
    new DataView(p.buffer).setInt32(108 + 44, 1, true);
    fails(p, /src: record 1 first part starts at 1/);
    const q = writeShp(3, LINES);
    new DataView(q.buffer).setInt32(108 + 48, 99, true);
    fails(q, /src: record 1 part 0/);
  });
});

test("Point, PointZ and PolyLineZ keep XY and validate their record lengths", () => {
  const line = writeShp(3, [{ parts: [f(40, 42, 41, 43)] }]);
  function record(type: 1 | 11 | 13, bodyLength: number) {
    const bytes = new Uint8Array(108 + bodyLength);
    bytes.set(line.subarray(0, Math.min(bytes.length, line.length)));
    const view = new DataView(bytes.buffer);
    view.setInt32(24, bytes.length / 2, false);
    view.setInt32(32, type, true);
    view.setInt32(104, bodyLength / 2, false);
    view.setInt32(108, type, true);
    return bytes;
  }
  const read = (bytes: Uint8Array, type: 1 | 11 | 13) =>
    readShp(bytes, { accept: [type], what: "global-map" }).records[0]?.parts[0];
  for (const [type, size] of [
    [1, 20],
    [11, 28],
    [11, 36],
  ] as const) {
    const point = record(type, size);
    const view = new DataView(point.buffer);
    view.setFloat64(112, 44.8, true);
    view.setFloat64(120, 41.7, true);
    expect(read(point, type)).toEqual(f(44.8, 41.7));
  }
  for (const size of [112, 144]) expect(read(record(13, size), 13)).toEqual(f(40, 42, 41, 43));
  expect(() => read(record(1, 28), 1)).toThrow(/invalid point length/);
  expect(() => read(record(11, 20), 11)).toThrow(/invalid point length/);
  expect(() => read(record(13, 80), 13)).toThrow(/invalid PolyLineZ length/);
});
