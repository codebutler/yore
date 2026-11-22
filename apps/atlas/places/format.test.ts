import { describe, expect, test } from "bun:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import {
  NO_ELEV,
  cellSamples,
  classOf,
  decodeFeatures,
  encodeElevation,
  encodeFeatures,
  readElevationIndex,
  sampleCell,
  type PlaceRow,
} from "./format.ts";

const row = (o: Partial<PlaceRow>): PlaceRow => ({
  id: 1,
  name: "X",
  cls: "Summit",
  state: "CT",
  county: "Middlesex",
  lon: -72.5,
  lat: 41.5,
  elev: null,
  pop: 0,
  year: 0,
  nhl: false,
  ...o,
});

describe("features", () => {
  test("round trip, sorted by class, state, name", () => {
    const cols = encodeFeatures([
      row({ id: 3, name: "Zed Lake", cls: "Lake", elev: 12.4 }),
      row({ id: 2, name: "Bear Hill", state: "RI", elev: 100 }),
      row({ id: 1, name: "Apple Hill" }),
      row({ id: 9, name: "Old Mill", cls: "Historic site", year: 1977, nhl: true }),
    ]);
    expect(cols.name).toEqual(["Apple Hill", "Bear Hill", "Zed Lake", "Old Mill"]);
    const t = decodeFeatures(JSON.parse(JSON.stringify(cols)));
    expect(t.count).toBe(4);
    expect(classOf(t, 2).name).toBe("Lake");
    expect(t.elev[0]).toBe(NO_ELEV);
    expect(t.elev[2]).toBe(12);
    expect(t.lon[1]).toBeCloseTo(-72.5, 5);
    expect(t.states[t.st[1] ?? 0]).toBe("RI");
    expect(t.year[3]).toBe(1977);
    expect(t.flag[3]).toBe(1);
    expect(t.lower[0]).toBe("apple hill");
  });

  test("an unknown class is refused both ways", () => {
    expect(() => encodeFeatures([row({ cls: "Church" })])).toThrow(/unknown class/);
    const cols = encodeFeatures([row({})]);
    expect(() => decodeFeatures({ ...cols, classes: ["Church"] })).toThrow(/unknown class/);
    expect(() => decodeFeatures({ ...cols, lon: [] })).toThrow(/column lon/);
  });
});

describe("elevation", () => {
  const spd = 2;
  const cell = (west: number, south: number, base: number) => ({
    west,
    south,
    samples: Int16Array.from({ length: 9 }, (_, i) => base + i),
  });
  const deflate = (b: Uint8Array) => new Uint8Array(deflateRawSync(b));

  test("encode, index and sample", () => {
    const bytes = encodeElevation([cell(1, 0, 100), cell(0, 0, 0)], spd, deflate);
    const ix = readElevationIndex(bytes);
    expect(ix.spd).toBe(2);
    expect([...ix.cells.keys()]).toEqual(["0,0", "1,0"]);
    const [off, len] = ix.cells.get("1,0") ?? [0, 0];
    const s = cellSamples(new Uint8Array(inflateRawSync(bytes.subarray(off, off + len))), spd);
    expect([...s]).toEqual([100, 101, 102, 103, 104, 105, 106, 107, 108]);
    // North-west corner is sample 0; the centre (1.5, 0.5) is sample 4.
    expect(sampleCell(s, spd, 1, 0, 1, 1)).toBe(100);
    expect(sampleCell(s, spd, 1, 0, 1.5, 0.5)).toBe(104);
    expect(sampleCell(s, spd, 1, 0, 1.25, 0.5)).toBeCloseTo(103.5, 6);
  });

  test("no data anywhere around a point gives null", () => {
    const c = cell(0, 0, 0);
    c.samples[4] = -32768;
    expect(sampleCell(c.samples, spd, 0, 0, 0.6, 0.4)).toBeNull();
  });

  test("a bad magic is refused", () => {
    expect(() => readElevationIndex(new Uint8Array(16))).toThrow(/magic/);
  });
});
