import { describe, expect, test } from "bun:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import {
  NO_ELEV,
  PARKS_MAGIC,
  cellSamples,
  classOf,
  decodeFeatures,
  decodeParksBody,
  encodeElevation,
  encodeFeatures,
  encodeParks,
  readElevationIndex,
  readParksHeader,
  sampleCell,
  type ParkRow,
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

describe("ATP1 parks format", () => {
  const deflate = (b: Uint8Array) => new Uint8Array(deflateRawSync(b));

  test("round-trips names, tiers, outer rings, holes, and bboxes", () => {
    const rows: ParkRow[] = [
      {
        name: "Big Park",
        state: "CA",
        tier: 0,
        rings: [
          {
            hole: false,
            lon: [-119.6, -119.5, -119.5, -119.6],
            lat: [37.7, 37.7, 37.8, 37.8],
          },
          {
            hole: true,
            lon: [-119.58, -119.52, -119.52, -119.58],
            lat: [37.72, 37.72, 37.78, 37.78],
          },
        ],
      },
      {
        name: "Pocket Park",
        state: "CT",
        tier: 1,
        rings: [
          {
            lon: [-72.66, -72.65, -72.65],
            lat: [41.55, 41.55, 41.56],
          },
        ],
      },
    ];
    const encoded = encodeParks(rows, deflate);
    expect(String.fromCharCode(...encoded.subarray(0, 4))).toBe(PARKS_MAGIC);
    const hdr = readParksHeader(encoded);
    expect(hdr.count).toBe(2);
    expect(hdr.ringCount).toBe(3);
    expect(hdr.pointCount).toBe(11);
    const table = decodeParksBody(new Uint8Array(inflateRawSync(encoded.subarray(hdr.bodyOffset))));
    expect(table.count).toBe(2);
    expect(table.name).toEqual(["Big Park", "Pocket Park"]);
    expect(table.state).toEqual(["CA", "CT"]);
    expect(Array.from(table.tier)).toEqual([0, 1]);
    expect(Array.from(table.ringHole)).toEqual([0, 1, 0]);
    expect(table.west[0]).toBeCloseTo(-119.6, 6);
    expect(table.east[0]).toBeCloseTo(-119.5, 6);
    expect(table.south[0]).toBeCloseTo(37.7, 6);
    expect(table.north[0]).toBeCloseTo(37.8, 6);
    expect(table.xy[0]).toBeCloseTo(-119.6, 6);
    expect(table.xy[1]).toBeCloseTo(37.7, 6);
  });

  test("encoding is deterministic regardless of input row order", () => {
    const a: ParkRow = {
      name: "Alpha National",
      state: "AK",
      tier: 0,
      rings: [{ lon: [-140.1, -140.0, -140.0], lat: [60.0, 60.0, 60.1] }],
    };
    const b: ParkRow = {
      name: "Beta Local",
      state: "CT",
      tier: 1,
      rings: [{ lon: [-72.6, -72.5, -72.5], lat: [41.5, 41.5, 41.6] }],
    };
    const bytes1 = encodeParks([a, b], deflate);
    const bytes2 = encodeParks([b, a], deflate);
    expect(bytes1).toEqual(bytes2);
  });

  test("rejects bad headers, corrupted bodies, and mismatched ring lengths", () => {
    expect(() => readParksHeader(new Uint8Array(10))).toThrow(/truncated/);
    expect(() => readParksHeader(new Uint8Array(24))).toThrow(/magic/);
    expect(() => decodeParksBody(new Uint8Array(4))).toThrow(/truncated/);
    const valid = encodeParks(
      [
        {
          name: "Test",
          state: "CT",
          tier: 1,
          rings: [{ lon: [-72.6, -72.5, -72.5], lat: [41.5, 41.5, 41.6] }],
        },
      ],
      deflate,
    );
    const hdr = readParksHeader(valid);
    const raw = new Uint8Array(inflateRawSync(valid.subarray(hdr.bodyOffset)));
    expect(() => decodeParksBody(raw.subarray(0, raw.length - 1))).toThrow(/parks:/);
    const extra = new Uint8Array(raw.length + 1);
    extra.set(raw);
    expect(() => decodeParksBody(extra)).toThrow(/trailing/);
    expect(() =>
      encodeParks(
        [{ name: "Bad", state: "CT", tier: 0, rings: [{ lon: [1, 2], lat: [1] }] }],
        deflate,
      ),
    ).toThrow(/mismatch/);
  });
});
