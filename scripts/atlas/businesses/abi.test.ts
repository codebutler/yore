// The ABI Yellow Pages reader, the DCL decompressor and the InstallShield 3
// archive reader, on synthetic bytes only (no phone-directory row is in a
// test or fixture).

import { describe, expect, test } from "bun:test";
import { StringTable, dataRecords, decodeRecord, indexKeys, parseCity, parseDbd } from "./abi.ts";
import { blast } from "./blast.ts";
import { extractIsZ, listIsZ } from "./installshield.ts";

const leb = (n: number): number[] => {
  const out: number[] = [];
  for (;;) {
    const b = n & 0x7f;
    n = Math.floor(n / 128);
    if (n) out.push(b | 0x80);
    else {
      out.push(b);
      return out;
    }
  }
};
const u24 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff];

describe("blast", () => {
  test("decodes blast.c's own example", () => {
    const out = blast(Uint8Array.from([0x00, 0x04, 0x82, 0x24, 0x25, 0x8f, 0x80, 0x7f]));
    expect(new TextDecoder().decode(out)).toBe("AIAIAIAIAIAIA");
  });
  test("refuses a bad header", () => {
    expect(() => blast(Uint8Array.from([0x02, 0x04, 0, 0]))).toThrow();
  });
});

describe("InstallShield 3 archives", () => {
  // One directory, one file whose data is blast.c's example stream.
  const name = "aiai.txt";
  const data = [0x00, 0x04, 0x82, 0x24, 0x25, 0x8f, 0x80, 0x7f];
  const buf = new Uint8Array(255 + data.length + 16 + 30 + name.length);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, 0x8c655d13, true);
  dv.setUint16(0x0c, 1, true);
  buf.set(data, 255);
  const dirAt = 255 + data.length;
  dv.setUint32(0x29, dirAt, true);
  dv.setUint16(0x31, 1, true);
  dv.setUint16(dirAt, 1, true);
  dv.setUint16(dirAt + 2, 16, true);
  dv.setUint16(dirAt + 4, 6, true);
  buf.set(new TextEncoder().encode("Group1"), dirAt + 6);
  const fileAt = dirAt + 16;
  dv.setUint32(0x33, fileAt, true);
  dv.setUint32(fileAt + 3, 13, true);
  dv.setUint32(fileAt + 7, data.length, true);
  dv.setUint32(fileAt + 11, 255, true);
  dv.setUint16(fileAt + 23, 30 + name.length, true);
  buf[fileAt + 29] = name.length;
  buf.set(new TextEncoder().encode(name), fileAt + 30);

  test("lists and extracts", () => {
    expect(listIsZ(buf).map((e) => `${e.dir}/${e.name}`)).toEqual(["Group1/aiai.txt"]);
    expect(new TextDecoder().decode(extractIsZ(buf, "AIAI.TXT"))).toBe("AIAIAIAIAIAIA");
  });
  test("refuses what is not one", () => {
    expect(() => listIsZ(new Uint8Array(64))).toThrow();
    expect(() => extractIsZ(buf, "missing.txt")).toThrow();
  });
});

describe("the .dbd", () => {
  test("files, logical ranges, data and index", () => {
    const d = parseDbd(
      [
        "[Physical Files]",
        "D=?:\\b\\ypud.99,5",
        "E=?:\\b\\ypue.99,5",
        "H=*:\\ayph.98,5",
        "[Logical Files]",
        "Word=E,B,0,6400000,1",
        "City=E,B,19054592,19269632,1",
        "Sic=H,B,4071424,4118528,1",
        "[Data]",
        "Index=D, 0, 2883584",
        "Data=D, 2883584",
      ].join("\r\n"),
    );
    expect(d.physical).toEqual({ D: "b/ypud.99", E: "b/ypue.99", H: "ayph.98" });
    expect(d.logical.City).toEqual({ file: "E", start: 19054592, end: 19269632 });
    expect(d.data).toEqual({ file: "D", start: 2883584 });
    expect(d.index).toEqual({ file: "D", start: 0, end: 2883584 });
    expect(() => parseDbd("[Data]\nData=D, 0")).toThrow();
  });
});

describe("string tables", () => {
  test("offsets, then high-bit-terminated strings", () => {
    const strs = ["ST", "AVE", "&"];
    const body: number[] = [];
    const offs: number[] = [];
    for (const s of strs) {
      offs.push(body.length);
      const b = Array.from({ length: s.length }, (_, k) => s.charCodeAt(k));
      b[b.length - 1] = (b[b.length - 1] ?? 0) | 0x80;
      body.push(...b);
    }
    const base = 32;
    const buf = new Uint8Array(base + body.length).fill(0xff);
    offs.forEach((o, i) => {
      new DataView(buf.buffer).setUint32(4 * i, o, true);
    });
    buf.set(body, base);
    const t = new StringTable(buf, 0, base);
    expect(t.size).toBe(3);
    expect([t.get(0), t.get(1), t.get(2), t.get(3)]).toEqual(["ST", "AVE", "&", null]);
  });
});

describe("cities", () => {
  test("both layouts", () => {
    expect(parseCity("abi98", "CT860007MIDDLETOWN~06457041330723")).toEqual({
      st: "CT",
      ac: "860",
      city: "MIDDLETOWN",
      zip: "06457",
    });
    const c99 = "CT860007" + "06457" + "041556000072650000" + "MIDDLESEX".padEnd(17) + "MIDDLETOWN";
    expect(parseCity("abi99", c99)).toEqual({
      st: "CT",
      ac: "860",
      zip: "06457",
      city: "MIDDLETOWN",
    });
    expect(parseCity("abi98", "garbage")).toBeNull();
  });
});

describe("records", () => {
  test("the 1998 layout", () => {
    const rec = Uint8Array.from([
      0x34,
      0x04, // counters
      ...leb(300), // city
      2 | (1 << 3) | (1 << 6) | (1 << 7), // 2 company words, 1 street, house, unit
      ...leb(10),
      ...leb(200),
      ...leb(1),
      ...leb(5000),
      ...leb(7),
      ...u24(5550100),
      ...leb(0), // fax
      ...leb(42),
      ...leb(0x80 | 0x100),
      0x83,
      0x04, // SIC with more + franchises
      ...leb(43),
      ...leb(0),
    ]);
    const r = decodeRecord("abi98", rec, false);
    expect(r).toMatchObject({
      city: 300,
      company: [10, 200],
      street: [1],
      house: [5000],
      unit: [7],
    });
    expect(r.phone).toBe(5550100);
    expect(r.sics).toEqual([42, 43]);
  });
  test("the 1999 layout, and a contact-named listing", () => {
    const rec = Uint8Array.from([
      ...leb(77), // city
      ...leb(9),
      0x10 | 0x80, // SIC, contact block, more
      ...leb(11),
      0x10, // SIC, contact block, last
      0 | (1 << 3) | (1 << 6), // no company words, 1 street, house
      2 | (1 << 6), // two first-name words, one last-name word
      ...leb(3),
      ...leb(900), // street, house
      ...leb(40), // last name
      ...leb(41),
      ...leb(42), // first names
      ...leb(1234), // ZIP+4
      0x20, // fax follows
      ...u24(5550199),
      ...u24(5550198),
    ]);
    const r = decodeRecord("abi99", rec, false);
    expect(r).toMatchObject({
      city: 77,
      company: [],
      street: [3],
      house: [900],
      contactLast: [40],
    });
    expect(r.contactFirst).toEqual([41, 42]);
    expect(r.zip4).toBe(1234);
    expect(r.phone).toBe(5550199);
    expect(r.sics).toEqual([9, 11]);
  });
  test("1997 subsets use two four-bit counts and retain the fax", () => {
    const prefix = [...leb(128), 0x12, ...leb(34), ...leb(256), ...leb(1)];
    const numbers = [...u24(5550100), ...leb(5550101)];
    const health = decodeRecord(
      "health97",
      Uint8Array.from([...prefix, ...numbers, 4, ...leb(0x180), 129, 130, 131, 132, 5, 6, 0]),
      false,
    );
    expect(health).toMatchObject({
      city: 128,
      company: [34, 256],
      street: [1],
      phone: 5550100,
      fax: 5550101,
      sics: [4, 6],
    });
    const fax = decodeRecord("fax97", Uint8Array.from([...prefix, 65, 66, 0, ...numbers]), false);
    expect(fax).toMatchObject({ phone: 5550100, fax: 5550101, sics: [] });
  });
  test("leftover bytes fail, page padding does not", () => {
    const rec = [...leb(1), ...leb(2), 0x00, 0x00, ...leb(0), 0x00, ...u24(1)];
    expect(() => decodeRecord("abi99", Uint8Array.from(rec), false)).not.toThrow();
    expect(() => decodeRecord("abi99", Uint8Array.from([...rec, 0xff, 0xff]), true)).not.toThrow();
    expect(() => decodeRecord("abi99", Uint8Array.from([...rec, 0xff]), false)).toThrow();
    expect(() => decodeRecord("abi99", Uint8Array.from([...rec, 0x01]), true)).toThrow();
    expect(() => decodeRecord("abi99", Uint8Array.from(rec.slice(0, 4)), false)).toThrow();
  });
});

describe("pages and the index", () => {
  const page = (first: number, recs: number[][]): Uint8Array => {
    const p = new Uint8Array(2048).fill(0xff);
    const dv = new DataView(p.buffer);
    dv.setUint32(0, first, true);
    dv.setUint16(4, 6 + recs.length - 1, true);
    recs.slice(0, -1).forEach((r, i) => (p[6 + i] = r.length));
    let o = 6 + recs.length - 1;
    for (const r of recs) {
      p.set(r, o);
      o += r.length;
    }
    return p;
  };
  test("ids run on across pages; the last record takes the page's end", () => {
    const d = new Uint8Array(4096);
    d.set(page(0, [[1], [2, 2], [3]]), 0);
    d.set(page(3, [[4]]), 2048);
    const got = [...dataRecords(d, 0)].map(([id, b, last]) => [id, b[0], b.length, last]);
    expect(got).toEqual([
      [0, 1, 1, false],
      [1, 2, 2, false],
      [2, 3, 2048 - 8 - 3, true],
      [3, 4, 2042, true],
    ]);
  });
  test("1997 pages count a multibyte length as one record", () => {
    const data = new Uint8Array(2048);
    data.set([8, 0, 0xa4, 1], 4);
    const records = [...dataRecords(data, 0, true)];
    expect(records.map(([id, bytes, last]) => [id, bytes.length, last])).toEqual([
      [0, 164, false],
      [1, 1876, true],
    ]);
  });
  test("a page out of order fails", () => {
    const d = new Uint8Array(4096);
    d.set(page(0, [[1]]), 0);
    d.set(page(5, [[1]]), 2048);
    expect(() => [...dataRecords(d, 0)]).toThrow();
  });
  test("index keys are 8-digit record numbers", () => {
    const p = new Uint8Array(2048);
    const dv = new DataView(p.buffer);
    dv.setUint16(4, 2, true);
    dv.setUint16(8, 0x20, true);
    dv.setUint16(10, 0x30, true);
    dv.setUint16(12, 0x40, true);
    p.set(new TextEncoder().encode("00000000"), 0x20);
    p.set(new TextEncoder().encode("00000074"), 0x30);
    expect([...indexKeys(p, 0, 2048)]).toEqual([0, 74]);
  });
});
