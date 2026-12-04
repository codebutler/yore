import { describe, expect, test } from "bun:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import {
  CellBits,
  MadError,
  inflateBlock97,
  readLabelCell97,
  readObjectCell97,
  readStreetFindChunk97,
  readUSStreetPieces,
  readStreetFindLookup97,
  readTagDirType,
  readTagDirType97,
  cellAt,
  placeCell,
  readCodebook,
  readDirectory,
  readGeometryCell96,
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

test("compact US house numbers combine hundreds, signed offsets and implicit parity", () => {
  const cb = readCodebook(codebook(Array.from({ length: 17 }, () => ({}))));
  const w = new BitWriter();
  for (const column of [
    [2],
    [3, 4],
    [0, 1],
    [2, 3],
    [0, 0],
    [1, 1],
    [0, 0],
    [6, 8],
    [1, 4],
    [3, 0],
    [99, 10],
    [17, 18],
    [0xfa00, 3],
    [3],
    [2],
    [9],
    [0xfa00, 20],
  ])
    for (const value of column) w.lit(value);
  const data = w.bytes();
  expect(readUSStreetPieces(cb, data).map((r) => [r.a, r.b])).toEqual([
    [
      { from: 601, to: 599, locality: 17 },
      { from: 600, to: 598, locality: 17 },
    ],
    [
      { from: 804, to: 810, locality: 18 },
      { from: 703, to: 809, locality: 20 },
    ],
  ]);
  const padded = new Uint8Array(data.length + 4);
  padded.set(data);
  expect(() => readUSStreetPieces(cb, padded)).toThrow("street-piece cell ends");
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
    // The engine rounds up: pick a latitude where up and nearest differ.
    let y = 0;
    for (; y < 1023; y++) {
      const c = 1023 * Math.cos((toLonLat97(a, 0, y)[1] * Math.PI) / 180);
      if (c - Math.floor(c) < 0.5 && c !== Math.floor(c)) break;
    }
    const lat = toLonLat97(a, 0, y)[1];
    const k = Math.ceil(1023 * Math.cos((lat * Math.PI) / 180));
    expect(Math.round(1023 * Math.cos((lat * Math.PI) / 180))).toBe(k - 1);
    expect(toLonLat97(a, k, y)[0]).toBeCloseTo(toLonLat97(b, 0, y)[0], 9);
  });
});

describe("MOBB 2.0/3.0 compressed blocks, labels and objects", () => {
  const inflate = (b: Uint8Array) => {
    const r = inflateRawSync(b, { info: true }) as unknown as {
      buffer: Buffer;
      engine: { bytesWritten: number };
    };
    return { out: new Uint8Array(r.buffer), used: r.engine.bytesWritten };
  };
  const text = new TextEncoder().encode("I-95\0I-39\0".repeat(20));

  test("a block over 0x8000 bytes is stored as is", () => {
    const big = new Uint8Array(0x8001).fill(7);
    expect(inflateBlock97(big, inflate)).toBe(big);
  });
  test("a stored block with LEN only (MOBB 3.0)", () => {
    const b = Uint8Array.from([1, 3, 0, 65, 66, 67]);
    expect(Array.from(inflateBlock97(b, inflate))).toEqual([65, 66, 67]);
  });
  test("a deflate block, and one with bytes after its end", () => {
    const d = new Uint8Array(deflateRawSync(text));
    expect(Array.from(inflateBlock97(d, inflate))).toEqual(Array.from(text));
    const longer = new Uint8Array(d.length + 1);
    longer.set(d);
    expect(() => inflateBlock97(longer, inflate)).toThrow(MadError);
  });

  test("a label cell: names, groups, and the reference coding", () => {
    const b = [
      2,
      ...new TextEncoder().encode("Main\0Oak\0"),
      1, // one group
      16,
      2, // group byte 16, two labels
      // label 0: name 1, prefix/type/suffix bytes, 4 references:
      // a run of 2 from 0, a skip of 5 then one (7), a run of 1 (8)
      1,
      0x03,
      0x10,
      4,
      2,
      0x80 | 5,
      1,
      // label 1: name 0, one reference with a 14-bit value: skip 300 → 300
      0,
      0,
      0,
      1,
      0x80 | 0x40 | 1,
      300 - 256,
    ];
    const g = readLabelCell97(Uint8Array.from(b));
    expect(g).toEqual([
      {
        group: 16,
        labels: [
          { text: "Oak", a: 3, b: 0x10, refs: [0, 1, 7, 8] },
          { text: "Main", a: 0, b: 0, refs: [300] },
        ],
      },
    ]);
    expect(() => readLabelCell97(Uint8Array.from([...b, 0]))).toThrow(MadError);
  });

  test("GeoTagDirType: words, then (object, sub) per group, in both layouts", () => {
    const words = new TextEncoder().encode("\0N\0Ave\0");
    const t97 = [
      ...new TextEncoder().encode("LXIF"),
      words.length,
      0,
      ...words,
      2,
      0x9d,
      0xd2,
      0x02,
      0,
      0,
      0,
      6,
      5,
      0,
      0,
      5,
      0,
    ];
    expect(readTagDirType97(Uint8Array.from(t97))).toEqual({
      words: ["", "N", "Ave"],
      groups: [
        { object: 184989, sub: 0 },
        { object: 1286, sub: 5 },
      ],
    });
    const w16 = [3, 0, 0, 0, 78, 0, 0, 0, 65, 0, 118, 0, 101, 0, 0, 0];
    const t06 = [
      ...new TextEncoder().encode("LXIF"),
      w16.length,
      0,
      ...w16,
      1,
      0x47,
      0xd7,
      0x0e,
      0,
      1,
      0,
    ];
    expect(readTagDirType(Uint8Array.from(t06))).toEqual({
      words: ["", "N", "Ave"],
      groups: [{ object: 972615, sub: 1 }],
    });
    expect(() => readTagDirType(Uint8Array.from([...t06, 0]))).toThrow(MadError);
  });

  test("Automap packs two line counts around a point and carries coordinates across parts", () => {
    const data = Uint8Array.of(
      1,
      0xc0,
      0x82, // one geometry with three parts
      1,
      0,
      1,
      1, // line, point, line; 2 and 3 line vertices
      0x80,
      2,
      4,
      0x1f,
      0x08,
      61,
      0x11,
      0,
      0,
    );
    const decode = (b: Uint8Array) => readGeometryCell96(Uint8Array.of(0, 2), b);
    expect(decode(data).parts.map((p) => [...p.xy])).toEqual([
      [1, 2, 2, 1],
      [3, 1],
      [4, 2, 4, 2, 4, 2],
    ]);
    expect(() => decode(data.subarray(0, -1))).toThrow(MadError);
    expect(() => decode(Uint8Array.of(...data, 0))).toThrow(MadError);
  });

  test("Automap external IDs are optional on adjacent rows", () => {
    const data = Uint8Array.of(2, 4, 0, 1, 65, 0xf1, 1, 66, 123, 0, 0, 0);
    expect(readObjectCell97(data, 2).map((r) => [r.name, r.id])).toEqual([
      ["A", 0],
      ["B", 123],
    ]);
    expect(() => readObjectCell97(data)).toThrow(MadError);
  });

  test("object rows: plain, and flags 8, 2 and 4 with their counts", () => {
    const enc = (s: string) => Array.from(new TextEncoder().encode(s));
    const u32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24];
    const rows = [
      3, // rows
      5 + 1 + 3 + 1 + 4 + 1, // name bytes with NULs: "Roads", "Bay", "Isle"
      2,
      3, // two rings, three points
      5,
      ...enc("Roads"),
      ...u32(10122111),
      0xf0 | 8 | 2,
      3,
      ...enc("Bay"),
      ...u32(7),
      9,
      110,
      0,
      ...u32(1),
      ...u32(2),
      0xf0 | 4,
      4,
      ...enc("Isle"),
      ...u32(8),
      0x82,
      1,
      1,
      2,
      0,
      0,
      0,
      1,
      0,
      ...Array.from({ length: 24 }, () => 0),
    ];
    const r = readObjectCell97(Uint8Array.from(rows));
    expect(r.map((x) => [x.name, x.id, x.extra, x.anchor, x.rings])).toEqual([
      ["Roads", 10122111, null, null, []],
      ["Bay", 7, 9, [110, 1, 2], []],
      ["Isle", 8, null, null, [2, 1]],
    ]);
    const wrong = Uint8Array.from(rows);
    wrong[1] = 14;
    expect(() => readObjectCell97(wrong)).toThrow(MadError);
  });
});

describe("GeoStreetFind (MOBB 3.0)", () => {
  test("a street chunk: cells, parts, vertex runs, numbers and places", () => {
    // 0x11009b1d varints of zigzag values (0x1102d1fd).
    const v = (n: number) =>
      n < 0x80
        ? [n]
        : n < 0x4000
          ? [0x80 | (n >> 8), n & 0xff]
          : [0xc0 | (n >> 16), (n >> 8) & 0xff, n & 0xff];
    const zz = (n: number) => v(n < 0 ? -2 * n + 1 : 2 * n);
    // Sub-chunk 1: cell += 0x2fda10 (three-byte varint), 3 records.
    const recs1 = [
      // flags 0x8d: geometry byte, flag 4, numbers 0x80 (side 1 = side 0 + 1), places (flags 1).
      0x8d,
      7 /* count -3: no offset follows */,
      0x81,
      0x1e /* hi 0x01 → prefix 0, suffix 1; type 0x1e */,
      4 /* geometry */,
      ...zz(100) /* a.from vs mid 0 */,
      ...zz(48) /* a.to */,
      39 /* state */,
      0x81,
      0x00 /* place 256 */,
      ...zz(6475) /* ZIP */,
      // flags 0x50: part += 2, numbers 0x40 (side 1 read); count 2, no offset.
      0x50,
      5 /* count -2 */,
      2 /* part */,
      ...zz(301),
      ...zz(20),
      ...zz(1),
      ...zz(20),
      // flags 0x00: continues the previous run: first = 0 + 2 - 1 = 1; no numbers.
      0x00,
      3 /* count 1 */,
    ];
    const sub1 = [0xef, 0xda, 0x10, recs1.length, ...recs1];
    // Sub-chunk 2: cell += 2 (one byte); state is reset; flag 0x10 with a positive count and offset.
    const recs2 = [0x10, 4 /* +2 */, zz(5), 1 /* part */];
    const sub2 = [2, recs2.length, ...recs2];
    const runs = readStreetFindChunk97(Uint8Array.from([...sub1, ...sub2]));
    expect(runs.map((r) => [r.cell, r.geometry, r.part, r.first, r.count])).toEqual([
      [3136016, 4, 0, 0, 3],
      [3136016, 4, 2, 0, 2],
      [3136016, 4, 2, 1, 1],
      [3136018, 0, 1, 5, 2],
    ]);
    expect(runs[0]).toMatchObject({ prefix: 0, suffix: 1, type: 0x1e, numbered: true });
    expect(runs[0]?.a).toEqual({ from: 100, to: 148, place: 256, state: 39, zip: 6475 });
    expect(runs[0]?.b).toEqual({ from: 101, to: 149, place: 256, state: 39, zip: 6475 });
    // Flag 0x10 resets the midpoint: 301 is absolute, side 1 starts 1 above side 0.
    expect(runs[1]?.a).toMatchObject({ from: 301, to: 321 });
    expect(runs[1]?.b).toMatchObject({ from: 302, to: 322, zip: 6475 });
    expect(runs[2]?.numbered).toBe(false);
    expect(runs[3]).toMatchObject({ type: 0, a: { zip: 0, state: 0 } });
    // A sub-chunk that stops inside a record, or a record past its sub-chunk, throws.
    expect(() => readStreetFindChunk97(Uint8Array.from([2, 1, 0x8d]))).toThrow(MadError);
    expect(() => readStreetFindChunk97(Uint8Array.from([2, 2, 0x00, 6, 0x00]))).toThrow(MadError);
  });

  test("the lookup: header, geometry table, word lists and FLNI name lists", () => {
    const flni = (entries: number[], lastIds: number[], firsts: string[]) => {
      const firstBytes = firsts.map((f) => [...Buffer.from(f, "latin1"), 0]).flat();
      const head = new DataView(new ArrayBuffer(32 + 4 * lastIds.length));
      const dataOff = 32 + 4 * lastIds.length + firstBytes.length;
      [
        0x494e4c46,
        0,
        dataOff,
        lastIds.at(-1) ?? 0,
        lastIds.length,
        firstBytes.length,
        0,
        0,
      ].forEach((v, i) => {
        head.setUint32(4 * i, v, true);
      });
      lastIds.forEach((v, i) => {
        head.setUint32(32 + 4 * i, v, true);
      });
      const block = new Uint8Array(0x1000);
      block.set([...entries, 0xff], 4);
      return [...new Uint8Array(head.buffer), ...firstBytes, ...block];
    };
    const states = flni([0x00, 0x02, 0x41, 0x4b], [1], [""]); // "", "AK"
    const places = flni([0x00, 0x03, ...Buffer.from("Ada")], [1], [""]);
    // Streets: "Main" (chunk 3 bytes), "Maple" (keeps "Ma", chunk 2 bytes).
    const streets = flni(
      [0x04, ...Buffer.from("Main"), 3, 0x23, ...Buffer.from("ple"), 2],
      [1],
      ["M"],
    );
    const types = [0, ...Buffer.from("Ave"), 0];
    const dirs = [0, ...Buffer.from("N"), 0];
    const geo = new DataView(new ArrayBuffer(12));
    geo.setUint32(0, 184989, true);
    geo.setUint32(6, 1286, true);
    geo.setUint16(10, 5, true);
    const tOff = 0x58 + 12 + 4;
    const stOff = tOff + types.length + dirs.length;
    const pOff = stOff + states.length;
    const sOff = pOff + places.length;
    const h = new DataView(new ArrayBuffer(0x58));
    [
      0x0deadace,
      0x58,
      12,
      sOff,
      pOff,
      stOff,
      0,
      tOff,
      types.length,
      tOff + types.length,
      dirs.length,
    ].forEach((v, i) => {
      h.setUint32(4 * i, v, true);
    });
    const b = Uint8Array.from([
      ...new Uint8Array(h.buffer),
      ...new Uint8Array(geo.buffer),
      0,
      0,
      0,
      0,
      ...types,
      ...dirs,
      ...states,
      ...places,
      ...streets,
    ]);
    const lk = readStreetFindLookup97(b, 5);
    expect(lk.geometries).toEqual([
      { object: 184989, sub: 0 },
      { object: 1286, sub: 5 },
    ]);
    expect(lk.types).toEqual(["", "Ave"]);
    expect(lk.dirs).toEqual(["", "N"]);
    expect(lk.states).toEqual(["", "AK"]);
    expect(lk.places).toEqual(["", "Ada"]);
    expect(lk.streets.names).toEqual(["Main", "Maple"]);
    expect(Array.from(lk.streets.offset)).toEqual([0, 3]);
    expect(Array.from(lk.streets.length)).toEqual([3, 2]);
    // The chunks must cover the stream exactly.
    expect(() => readStreetFindLookup97(b, 6)).toThrow(MadError);
  });
});
