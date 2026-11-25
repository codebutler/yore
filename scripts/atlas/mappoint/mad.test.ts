import { describe, expect, test } from "bun:test";
import {
  CellBits,
  cellAt,
  placeCell,
  readCodebook,
  readDirectory,
  readGeometryCell97,
  readLevels97,
  readTables97,
  toLonLat97,
  readGeometryCell,
  readLevels,
  readLookup,
  readTypes,
  section,
  toLonLat,
  type Codebook,
} from "./mad.ts";

/** MSB-first bits packed into little-endian u32 words, as the engine reads them. */
class BitWriter {
  private bits: number[] = [];
  put(v: number, n: number): this {
    for (let i = n - 1; i >= 0; i--) this.bits.push((v >>> i) & 1);
    return this;
  }
  /** A value through the one-row table: '1' + 16 bits (0xfffe escape). */
  lit(v: number): this {
    return this.put(1, 1).put(v, 16);
  }
  /** The same through the 11-bit escape: '0' + 11 bits. */
  lit11(v: number): this {
    return this.put(0, 1).put(v, 11);
  }
  bytes(): Uint8Array {
    const words = Math.ceil(this.bits.length / 32);
    const out = new Uint8Array(words * 4);
    const dv = new DataView(out.buffer);
    for (let w = 0; w < words; w++) {
      let v = 0;
      for (let i = 0; i < 32; i++) v = (v * 2 + (this.bits[w * 32 + i] ?? 0)) >>> 0;
      dv.setUint32(4 * w, v, true);
    }
    return out;
  }
}

/** A codebook of one table — symbols [0xffff, 0xfffe], one 1-bit row — and `descs` descriptors over it. */
function codebook(descs: Array<{ mode?: number; phrases?: number[][] }>): Uint8Array {
  const parts: number[] = [];
  const u16 = (v: number) => parts.push(v & 0xff, (v >>> 8) & 0xff);
  const u32 = (v: number) =>
    parts.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  u16(1);
  u32(24); // table bytes: entry, one row, nsym, two symbols
  u32(4);
  u32(0xffffffff);
  u32(0);
  u32(1);
  u32(2);
  u16(0xffff);
  u16(0xfffe);
  u16(descs.length);
  for (const d of descs) {
    parts.push(1, d.mode ?? 0, 0, 0, 1, 0, 0, 0, 0);
    u16(d.phrases?.length ?? 0);
    for (const p of d.phrases ?? []) {
      u16(p.length);
      for (const x of p) u16(x);
    }
  }
  return new Uint8Array(parts);
}

describe("sections", () => {
  const cb: Codebook = readCodebook(codebook([{ phrases: [[7, 8, 9]] }, { mode: 2 }]));

  test("the codebook's tables and descriptors", () => {
    expect(cb.tables.length).toBe(1);
    expect(cb.descriptors.length).toBe(2);
    expect(cb.descriptors[0]?.phrases[0]).toEqual(new Uint16Array([7, 8, 9]));
  });

  test("literals, repeats, copies and phrases", () => {
    const w = new BitWriter()
      .lit(5)
      .lit11(6)
      .lit(0xfffb)
      .lit11(2) // 6 6
      .lit(0xfffa)
      .lit11(1) // 6 (second-previous)
      .lit(0xfffd)
      .lit11(3)
      .lit11(2) // forward copy from n - 3 - 2 = 0: 5 6
      .lit(0xfffc)
      .lit11(0)
      .lit11(2) // backward copy from n - 1, walking back: 6 5
      .lit(0xfefb); // phrase 0: 7 8 9
    const s = section(cb, new CellBits(w.bytes()), 0, 12);
    expect(Array.from(s.values)).toEqual([5, 6, 6, 6, 6, 5, 6, 6, 5, 7, 8, 9]);
  });

  test("mode 2 is a running sum biased by -32000", () => {
    const w = new BitWriter().lit(100).lit(32005).lit(31998);
    expect(Array.from(section(cb, new CellBits(w.bytes()), 1, 3).values)).toEqual([100, 105, 103]);
  });

  test("a section that overruns its count is an error", () => {
    const w = new BitWriter().lit(1).lit(0xfefb);
    expect(() => section(cb, new CellBits(w.bytes()), 0, 3)).toThrow();
  });

  test("a short tail is read from the high end of the last word", () => {
    // 5 bytes: one whole word, then a 1-byte tail the engine moves to byte 3.
    const b = new CellBits(new Uint8Array([0, 0, 0, 0, 0xab]));
    b.read(32);
    expect(b.read(8)).toBe(0xab);
  });
});

describe("geometry cells", () => {
  // Seven descriptors, as GeoGemGrid has; every value a literal.
  const cb = readCodebook(codebook(Array.from({ length: 7 }, () => ({}))));
  const types = [
    { id: 0, flag: 0, name: "Point" },
    { id: 1, flag: 2, name: "Street" },
  ];

  test("objects, parts, vertex counts and second-order deltas", () => {
    const w = new BitWriter();
    w.lit(2); // N geometries
    w.lit(3); // M
    w.lit(0x100).lit(41).lit(1); // object 42, then a run of 2
    w.lit(1).lit(2); // part counts
    w.lit(0).lit(1).lit(1); // types: point, street, street
    w.lit(2).lit(3); // vertex counts of the two streets
    // 6 vertices, x/y interleaved. v ≥ 0x40 is absolute; below it, when the
    // previous step is > 4 the step is v - 0x1c, otherwise the previous step
    // (clamped to ≥ -4) plus v - 0x20.
    for (const v of [
      [0x40 + 10, 0x40 + 20], // the point: 10, 20
      [0x40 + 100, 0x40 + 0], // 100, 0
      [0x25, 0x20], // x step 90 > 4 → 100 + 9; y step -20 → -4 + 0
      [0x40 + 500, 0x40 + 500],
      [0x40 + 510, 0x40 + 500],
      [0x1f, 0x20], // x step 10 > 4 → 510 + 3; y step 0 → 500
    ])
      w.lit(v[0] ?? 0).lit(v[1] ?? 0);
    const c = readGeometryCell(cb, types, w.bytes());
    expect(c.geometries).toBe(2);
    expect(c.parts.map((p) => [p.object, p.sub, p.type, p.xy.length / 2])).toEqual([
      [42, 0, 0, 1],
      [42, 1, 1, 2],
      [42, 1, 1, 3],
    ]);
    expect(Array.from(c.parts[1]?.xy ?? [])).toEqual([100, 0, 109, -4]);
    expect(Array.from(c.parts[2]?.xy ?? [])).toEqual([500, 500, 510, 500, 513, 500]);
  });
});

describe("lookup pages", () => {
  test("sizes, skips and shared runs", () => {
    const page = new Uint8Array(0x800);
    const dv = new DataView(page.buffer);
    dv.setUint32(0, 1000, true);
    // cell 0: 2-byte size 16; cells 1-2 empty; cell 3: 18-bit size 0x10010; cells 4-5 share it; cell 6: 31-bit size 7.
    page.set([0x00, 0x10, 0x82, 0xfd, 0x00, 0x10, 0xc2, 0xf0, 0, 0, 0, 7], 4);
    const head = new Uint8Array(8 + 4);
    head.set([0x49, 0x4e, 0x44, 0x58, 1, 0, 0, 0, 6, 0, 0, 0]);
    const l = readLookup(new Uint8Array([...head, ...page]));
    expect(l.blocks).toEqual([
      { offset: 1000, size: 16 },
      { offset: 1016, size: 0x10010 },
      { offset: 1016 + 0x10010, size: 7 },
    ]);
    expect([...l.cells.keys()]).toEqual([0, 3, 4, 5, 6]);
    expect(l.cells.get(5)).toBe(l.blocks[1]);
  });
});

describe("levels and the projection", () => {
  // GeoFaceScale: shifts 0 and 2.
  const rec = (shift: number) => [0, 0, 0, 0, 0, 0, 0, 0, shift, 0];
  const levels = readLevels(new Uint8Array([...rec(0), ...rec(2)]));

  test("level ranges", () => {
    expect(levels.map((l) => [l.first, l.last, l.n])).toEqual([
      [0, 7, 1],
      [8, 135, 4],
    ]);
  });

  test("planes, mirroring and the 1023-unit cell", () => {
    const level = levels[1];
    if (!level) throw new Error("no level 1");
    const at = (lon: number, lat: number) => placeCell(levels, cellAt(level, lon, lat));
    // A cell's far edge (1023) is its neighbour's near edge (0).
    const a = at(10, 10);
    const b = at(30, 10);
    expect(toLonLat(a, 1023, 0)).toEqual(toLonLat(b, 0, 0));
    expect(toLonLat(a, 0, 0)).toEqual([0, 0]);
    // Plane 2 (west) is mirrored: its x runs west from 0°.
    expect(toLonLat(at(-10, 10), 0, 0)).toEqual([-0, 0]);
    expect(toLonLat(at(-10, 10), 1023, 0)[0]).toBeCloseTo(-22.5);
    // Plane 1 runs from 180° back; south planes negate latitude.
    expect(toLonLat(at(170, 10), 0, 0)[0]).toBe(180);
    expect(toLonLat(at(10, -10), 0, 1023)[1]).toBeCloseTo(-22.5);
  });
});

describe("types", () => {
  test("PDCAttribute records", () => {
    const r = new Uint8Array(62);
    r[3] = 2;
    r.set(new TextEncoder().encode("Street"), 14);
    expect(readTypes(r)).toEqual([{ id: 0, flag: 2, name: "Street" }]);
    expect(() => readTypes(new Uint8Array(61))).toThrow();
  });
});

describe("MOBB 3.0 (1997)", () => {
  /** A 1997-style table: one 12-bit row and the identity symbols 0..4095. */
  function identityTable(): number[] {
    const out: number[] = [];
    const u32 = (v: number) =>
      out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
    const body: number[] = [];
    const b32 = (v: number) =>
      body.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
    b32(4);
    b32(0xffffffff);
    b32(0);
    b32(12);
    b32(0x01000100); // not a count in this version
    for (let s = 0; s < 4096; s++) body.push(s & 0xff, s >>> 8);
    u32(body.length);
    return [...out, ...body];
  }

  test("the directory of a MOBB 3.0 file", () => {
    const h = new Uint8Array(0x80);
    const dv = new DataView(h.buffer);
    dv.setUint32(0, 0x65, true);
    dv.setUint32(4, 1, true);
    h.set(new TextEncoder().encode("MOBB - Version 3.0"), 8);
    dv.setUint32(0x1b, 0xabcd1234, true);
    dv.setUint32(0x40, 320, true);
    dv.setUint32(0x44, 99, true);
    dv.setUint32(0x48, 2, true);
    h.set(new TextEncoder().encode("GeoObjGrid"), 0x4c);
    const d = readDirectory(h);
    expect(d.tag).toBe("MOBB - Version 3.0");
    expect(d.streams).toEqual([{ offset: 320, size: 99, flags: 2, name: "GeoObjGrid" }]);
  });

  test("a cell: header bytes, part counts, types, vertex counts, deltas", () => {
    const stream = new Uint8Array([
      ...identityTable(),
      ...identityTable(),
      ...identityTable(),
      ...identityTable(),
    ]);
    const { tables, size } = readTables97(stream);
    expect(size).toBe(stream.length);
    const cellBits = new BitWriter();
    const s12 = (v: number) => cellBits.put(v, 12);
    s12(0);
    s12(1); // part counts
    s12(0);
    s12(0x7ff);
    s12(1);
    s12(1); // types: 0, then two of type 1
    s12(2);
    s12(3); // vertex counts of the two line parts
    // vertices: (lat, lon) pairs; absolute, then a delta step.
    for (const [a, b] of [
      [0x40 + 5, 0x40 + 6],
      [0x40 + 100, 0x40 + 200],
      [0x20 + 3, 0x20 - 2], // previous steps clamp to ±4: 100 + 4 + 3, 200 + 4 − 2
      [0x40 + 500, 0x40 + 510],
      [0x40 + 501, 0x40 + 511],
      [0x40 + 502, 0x40 + 512],
    ])
      s12(a ?? 0).put(b ?? 0, 12);
    const bits = cellBits.bytes();
    const header = [2, 0x00, 0xc1]; // N = 2; object += 1; a run of 2 geometries
    const cell = new Uint8Array([...header, ...bits]);
    const kinds = new Uint8Array([0, 2]);
    const c = readGeometryCell97(tables, kinds, cell);
    expect(c.geometries).toBe(2);
    expect(c.parts.map((p) => [p.geometry, p.object, p.sub, p.type, p.xy.length / 2])).toEqual([
      [0, 1, 0, 0, 1],
      [1, 1, 1, 1, 2],
      [1, 1, 1, 1, 3],
    ]);
    // xy holds (x, y) = (lon, lat) coordinates.
    expect(Array.from(c.parts[1]?.xy ?? [])).toEqual([200, 100, 202, 107]);
    expect(c.used).toBe(cell.length);
    expect(c.copies).toEqual([0, 0, 0, 0]);
  });

  test("the quantised-cosine projection keeps east edges on the neighbour's west edge", () => {
    const rec = (shift: number) => [0, 0, 0, 0, shift];
    const levels = readLevels97(new Uint8Array([...rec(0), ...rec(3)]));
    const level = levels[1];
    if (!level) throw new Error("no level 1");
    const a = placeCell(levels, cellAt(level, 20, 45));
    const b = placeCell(levels, cellAt(level, 30, 45));
    const lat = toLonLat97(a, 0, 500)[1];
    const k = Math.round(1023 * Math.cos((lat * Math.PI) / 180));
    expect(toLonLat97(a, k, 500)[0]).toBeCloseTo(toLonLat97(b, 0, 500)[0], 9);
  });
});
