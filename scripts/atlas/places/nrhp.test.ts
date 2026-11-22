import { describe, expect, test } from "bun:test";
import { readNrhp, type NrhpFeature } from "./nrhp.ts";

const f = (o: Record<string, string | null>, x?: number, y?: number): NrhpFeature => ({
  attributes: {
    NRIS_Refnum: "86001234",
    RESNAME: "Gillette Castle",
    County: "Middlesex",
    State: "CONNECTICUT",
    CertDate: "1986-08-",
    Is_NHL: null,
    STATUS: "Listed",
    ...o,
  },
  geometry: x === undefined ? null : { x, y },
});

describe("nrhp", () => {
  test("rows, with year, NHL, ids and drops counted", () => {
    const r = readNrhp([
      f({ Is_NHL: "X" }, -72.43, 41.42),
      f({}, -72.43, 41.42),
      f({ NRIS_Refnum: "SG100001234", CertDate: null }, -72.4, 41.4),
      f({ NRIS_Refnum: "1", STATUS: "Removed" }, -72, 41),
      f({ NRIS_Refnum: "2", State: "GUAM" }, 144, 13),
      f({ NRIS_Refnum: "3" }),
      f({ NRIS_Refnum: "4", State: "RHODE ISLAND" }, -71.4, 41.8),
    ]);
    expect(r.rows.map((x) => [x.id, x.year, x.nhl, x.state])).toEqual([
      [86001234, 1986, true, "CT"],
      [100001234, 0, false, "CT"],
      [4, 1986, false, "RI"],
    ]);
    expect([r.read, r.duplicate, r.removed, r.otherState, r.noCoords, r.noYear]).toEqual([
      7, 1, 1, 1, 1, 1,
    ]);
    expect(readNrhp([f({}, -72, 41)], new Set(["RI"])).rows).toEqual([]);
  });

  test("a polygon is placed at its box's centre", () => {
    const poly: NrhpFeature = {
      ...f({ NRIS_Refnum: "9" }),
      geometry: {
        rings: [
          [
            [-72, 41],
            [-71, 41],
            [-71, 42],
            [-72, 41],
          ],
        ],
      },
    };
    expect(readNrhp([poly]).rows.map((r) => [r.lon, r.lat])).toEqual([[-71.5, 41.5]]);
  });

  test("a missing field fails", () => {
    expect(() => readNrhp([{ attributes: { RESNAME: "x" } }])).toThrow(/lacks/);
  });
});
