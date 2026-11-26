import { describe, expect, test } from "bun:test";
import {
  BUSINESS_NAME,
  NUMERIC,
  addressLine,
  blockRecords,
  blockStarts,
  decodeRecord,
  getInt,
  getUInt,
  packDirectory,
  propertyInts,
  type BrusRecord,
  type BrusTables,
} from "./brus.ts";

/** Nybbles as a reader: index i is nybble i. */
const of = (n: number[]) => (i: number) => n[i] ?? 0;

/** `v` as `n` nybbles, low first. */
const nybblesOf = (v: number, n: number) =>
  Array.from({ length: n }, (_, k) => Math.floor(v / 16 ** k) % 16);

/** Nybbles packed low nybble first. */
function pack(n: number[]): Uint8Array {
  const b = new Uint8Array(Math.ceil(n.length / 2));
  n.forEach((v, i) => {
    b[i >> 1] = (b[i >> 1] ?? 0) | (i & 1 ? v << 4 : v);
  });
  return b;
}

describe("compressed integers", () => {
  test("each band of GetUIntCompressed", () => {
    expect(getUInt(of([7]), 0)).toEqual([7, 1]);
    expect(getUInt(of([9, 8]), 0)).toEqual([8 + 1 + 16, 2]);
    expect(getUInt(of([0xa, 0, 1]), 0)).toEqual([0x28 + (0x10 << 1), 3]);
    expect(getUInt(of([0xc, 1, 2, 3]), 0)).toEqual([0x228 + 0x321, 4]);
    expect(getUInt(of([0xd, 0, 0, 0, 1]), 0)).toEqual([0x1228 + 0x1000, 5]);
    expect(getUInt(of([0xe, 0, 0, 0, 0, 0, 1]), 0)).toEqual([0x11228 + 0x100000, 7]);
    expect(getUInt(of([0xf, 1, 0, 0, 0, 0, 0, 0, 0]), 0)).toEqual([1, 9]);
  });
  test("GetIntCompressed folds each band around zero", () => {
    expect(getInt(of([4]), 0)[0]).toBe(0);
    expect(getInt(of([0]), 0)[0]).toBe(-4);
    expect(getInt(of([7]), 0)[0]).toBe(3);
    // Band 8..39 holds −20..−5 and 4..19 (−4..3 has its own band).
    expect(getInt(of([8, 0]), 0)[0]).toBe(-20);
    expect(getInt(of([8, 8]), 0)[0]).toBe(4);
    expect(getInt(of([9, 15]), 0)[0]).toBe(19);
  });
});

describe("strings", () => {
  test("a business name from its character table", () => {
    // " EARNISOTC" are nybbles 1–10 of the name codec.
    expect(BUSINESS_NAME.read(of([2, 3, 4, 1, 9, 0]), 0, 6)).toEqual(["EAR T", 6]);
  });
  test("a number from the numeric codec", () => {
    expect(NUMERIC.read(of([3, 4, 5, 0]), 0, 4)).toEqual(["123", 4]);
  });
  test("a string that runs past its end throws", () => {
    expect(() => BUSINESS_NAME.read(of([2, 3]), 0, 2)).toThrow();
  });
});

describe("Name Data blocks", () => {
  test("front-coded records: keep a prefix, add new nybbles", () => {
    // First: length 3 (uint 2 + 1) = 1 2 3. Second: 1 new (uint 0 + 1),
    // keep 2 (uint 2) → 1 2 9.
    const block = pack([2, 1, 2, 3, 0, 2, 9]);
    const recs = [...blockRecords(block, 2)].map((r) => [...r]);
    expect(recs).toEqual([
      [1, 2, 3],
      [1, 2, 9],
    ]);
  });
  test("a record that keeps more than its predecessor throws", () => {
    expect(() => [...blockRecords(pack([0, 5, 0, 7, 1]), 2)]).toThrow();
  });
  test("the Name Index's leaf entries give each block's first record", () => {
    const page = new Uint8Array(8192 * 2);
    const dv = new DataView(page.buffer);
    let o = 12;
    for (const [cum, key] of [
      [0, ""],
      [313, "B"],
      [0x40000000 | 642, "C"],
    ] as const) {
      dv.setUint16(o, 10 + key.length, true);
      dv.setUint32(o + 2, cum, true);
      page.set(new TextEncoder().encode(key), o + 10);
      o += 10 + key.length;
    }
    expect(blockStarts(page, 3)).toEqual([0, 313, 642]);
    expect(() => blockStarts(page, 4)).toThrow();
  });
});

describe("the PackFile", () => {
  test("directory entries and integer properties", () => {
    const head = new Uint8Array(0x900);
    const dv = new DataView(head.buffer);
    const name = new TextEncoder().encode("/Data/X");
    dv.setUint32(0x808, 3, true);
    head[0x80c] = name.length;
    head.set(name, 0x80d);
    const tail = 0x80d + name.length;
    dv.setUint32(tail + 8, 0x1000, true);
    dv.setUint32(tail + 16, 0x2000, true);
    expect(packDirectory(head).get("/Data/X")).toEqual([0x1000, 0x2000]);

    const list = new Uint8Array(32);
    const ldv = new DataView(list.buffer);
    ldv.setUint32(0, 7, true);
    ldv.setUint32(4, 5, true);
    list.set(new TextEncoder().encode("Count"), 8);
    ldv.setUint32(13, 51, true);
    expect(propertyInts(list, "Count")).toEqual([51]);
  });
});

const tables: BrusTables = {
  zips: [
    {
      zip: "06457",
      lat: 4155000,
      lon: 7265000,
      areaCode: 0,
      city: 0,
      state: 0,
      exchanges: [347],
    },
  ],
  cities: ["CTMIDDLETOWN"],
  states: ["CT"],
  areaCodes: ["860"],
  sics: ["000000", "000000", "000000", "000000", "000000", "581208"],
  suffixes: ["", "ST"],
  streets: [{ pre: 8, post: 8, suffix: 1, name: "MAIN" }],
};

/**
 * A record built the way the engine lays one out: the key, then a bit area
 * read from the front and a nybble area read from the back.
 */
function record(o: { street: number[]; bits: [number, number][]; back: number[] }): Uint8Array {
  const key = [2, 3, 4, 0]; // "EAR"
  const bitList: number[] = [];
  for (const [v, n] of o.bits) for (let k = 0; k < n; k++) bitList.push((v >> k) & 1);
  const front: number[] = [];
  for (let i = 0; i < bitList.length; i += 4) {
    let v = 0;
    for (let k = 0; k < 4; k++) v |= (bitList[i + k] ?? 0) << k;
    front.push(v);
  }
  return new Uint8Array([...key, ...front, ...[...o.back].reverse()]);
}

describe("records", () => {
  test("a listing with a raw phone, no street and one SIC", () => {
    const rec = record({
      street: [],
      bits: [
        // Fixed: ZIP index, no city or coordinate correction, street
        // selector 0, no-solicitation bits, phone kind 3 (raw).
        [0, 16],
        [0, 1],
        [0, 1],
        [0, 2],
        [0, 2],
        [3, 2],
        // Variable: ZIP+4, then the SIC (index, no franchise, ad size).
        [1234, 15],
        [5, 14],
        [0, 1],
        [0, 3],
      ],
      // Backward: no street (0xb), credit rating, one SIC, its years, the
      // phone's nine nybbles (low first).
      back: [0xb, 1, 1, 0, ...nybblesOf(8605550100, 9)],
    });
    const r = decodeRecord(rec, tables);
    expect(r).toMatchObject({
      name: "EAR",
      zip: "06457",
      zip4: "1234",
      city: "MIDDLETOWN",
      st: "CT",
      kind: "none",
      sics: ["581208"],
      phone: "8605550100",
      ownPoint: false,
      lat: 41.55,
    });
    expect(addressLine(r)).toBe("");
  });

  test("a table street with a house number and the ZIP's exchange", () => {
    const rec = record({
      street: [],
      bits: [
        [0, 16],
        [0, 1],
        [0, 1],
        [0, 2],
        [0, 2],
        [1, 2],
        [0, 15],
        // House number from two nybbles, no unit, the street's own suffix
        // and directions.
        [0, 2],
        [0, 1],
        [0, 1],
        [0, 1],
        [5, 14],
        [0, 1],
        [0, 3],
      ],
      // Street 0, house 12 (stored + 1, low nybble first), credit, one
      // SIC and its years, the phone as exchange 0 and 0100.
      back: [0, 13, 0, 1, 1, 0, ...nybblesOf(100, 4)],
    });
    const r = decodeRecord(rec, tables);
    expect(addressLine(r)).toBe("12 MAIN ST");
    expect(r.phone).toBe("8603470100");
  });

  test("a record whose fields do not use exactly its nybbles is rejected", () => {
    const rec = record({
      street: [],
      bits: [
        [0, 16],
        [0, 1],
        [0, 1],
        [0, 2],
        [0, 2],
        [0, 2],
        [0, 15],
      ],
      back: [0xb, 1, 0, 0, 0],
    });
    expect(() => decodeRecord(rec, tables)).toThrow();
  });
});

describe("address lines", () => {
  const base: BrusRecord = {
    name: "X",
    zip: "",
    zip4: "",
    city: "",
    st: "",
    house: "",
    pre: "",
    street: "",
    suffix: "",
    post: "",
    unit: "",
    kind: "street",
    sics: [],
    phone: "",
    lat: 0,
    lon: 0,
    ownPoint: false,
  };
  test("as the engine writes them", () => {
    expect(
      addressLine({ ...base, house: "5645", street: "WATERBURY", suffix: "WAY", unit: "D201" }),
    ).toBe("5645 WATERBURY WAY #D201");
    expect(
      addressLine({ ...base, house: "8131", street: "LBJ", suffix: "FWY", unit: "#800" }),
    ).toBe("8131 LBJ FWY #800");
    expect(addressLine({ ...base, kind: "pobox", street: "PO BOX", house: "476" })).toBe(
      "PO BOX 476",
    );
    expect(addressLine({ ...base, kind: "route", street: "RR", house: "2", unit: "14" })).toBe(
      "RR 2 BOX 14",
    );
  });
});
