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
  test("failures name the source", () => {
    const code = writeShp(3, LINES);
    code[3] = 0;
    expect(() => readShp(code, { accept: [3], what: "src" })).toThrow(/src: .*9994/);
    const t1 = writeShp(3, LINES);
    new DataView(t1.buffer).setInt32(32, 1, true);
    expect(() => readShp(t1, { accept: [3], what: "src" })).toThrow(/src: shape type 1/);
    const order = writeShp(3, LINES);
    // third record header: 100 + two records' sizes
    const at = 100 + 8 + (44 + 8 + 5 * 16) + 8 + 4;
    new DataView(order.buffer).setInt32(at, 5, false);
    expect(() => readShp(order, { accept: [3], what: "src" })).toThrow(/src: record 5.*record 3/);
    const trunc = writeShp(3, LINES);
    new DataView(trunc.buffer).setInt32(100 + 4, 9999, false);
    expect(() => readShp(trunc, { accept: [3], what: "src" })).toThrow(/src: .*truncated/);
    expect(() =>
      readShp(writeShp(3, LINES).subarray(0, 150), { accept: [3], what: "src" }),
    ).toThrow(/truncated/);
  });
});
