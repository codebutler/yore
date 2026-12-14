import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  assertFields,
  encodingFromCpg,
  readDbf,
  type DbfEncoding,
  type DbfField,
  type DbfValue,
} from "./dbf.ts";
import { clipDbf, writeDbf } from "./testing.ts";

const FIELDS: DbfField[] = [
  { name: "NAME", type: "C", length: 12, decimals: 0 },
  { name: "N", type: "N", length: 8, decimals: 0 },
  { name: "F", type: "F", length: 10, decimals: 3 },
  { name: "D", type: "D", length: 8, decimals: 0 },
  { name: "L", type: "L", length: 1, decimals: 0 },
];
const ROWS: DbfValue[][] = [
  ["Café", 42, 3.5, 18260704, true],
  ["", null, null, null, null],
  ["x", -7, 0.125, 20001231, false],
];
const make = () => writeDbf(FIELDS, ROWS, "latin1");
const read = (b: Uint8Array) => readDbf(b, { encoding: "latin1", what: "src" });

describe("readDbf", () => {
  test("round trips every field type", () => {
    const t = read(make());
    expect(t.count).toBe(3);
    expect(t.fields).toEqual(FIELDS);
    expect(t.row(0)).toEqual({ NAME: "Café", N: 42, F: 3.5, D: 18260704, L: true });
    expect(t.row(1)).toEqual({ NAME: "", N: null, F: null, D: null, L: null });
    expect(t.row(2)).toEqual({ NAME: "x", N: -7, F: 0.125, D: 20001231, L: false });
  });
  test("decodes utf-8", () => {
    const b = writeDbf([FIELDS[0] as DbfField], [["Café"]], "utf-8");
    expect(readDbf(b, { encoding: "utf-8", what: "u" }).row(0).NAME).toBe("Café");
  });
  test("decodes Central European settlement names", () => {
    const bytes = writeDbf([FIELDS[0] as DbfField], [["ab"]], "latin1");
    const header = new DataView(bytes.buffer).getUint16(8, true);
    bytes.set([0xba, 0xe3], header + 1);
    const encoding = encodingFromCpg("ISO-8859-2", "places");
    expect(readDbf(bytes, { encoding, what: "places" }).row(0).NAME).toBe("şă");
  });
  test("trailing 0x1A is optional", () => {
    const b = make();
    expect(read(b.subarray(0, b.length - 1)).count).toBe(3);
  });
  test("encodingFromCpg", () => {
    expect(encodingFromCpg("UTF-8", "x")).toBe("utf-8");
    expect(encodingFromCpg("ANSI 1252", "x")).toBe("windows-1252");
    expect(encodingFromCpg("1252", "x")).toBe("windows-1252");
    expect(encodingFromCpg(null, "x")).toBe("latin1");
    expect(() => encodingFromCpg("GB2312", "x")).toThrow(/unsupported \.cpg/);
  });
  const HEADER = 32 + FIELDS.length * 32 + 1;
  const REC = 1 + FIELDS.reduce((n, f) => n + f.length, 0);
  const rowAt = (i: number, field: number): number =>
    HEADER + i * REC + 1 + FIELDS.slice(0, field).reduce((n, f) => n + f.length, 0);
  const fails = (b: Uint8Array, re: RegExp): void => {
    expect(() => read(b)).toThrow(re);
  };
  test("bad version byte", () => {
    const v = make();
    v[0] = 0x83;
    fails(v, /src: .*version/);
  });
  test("record count disagrees with the body", () => {
    const c = make();
    new DataView(c.buffer).setUint32(4, 4, true);
    fails(c, /src: .*record count/);
  });
  test("deleted record (numbered from 1)", () => {
    const d = make();
    d[HEADER + REC] = 0x2a;
    fails(d, /src: deleted record 2/);
  });
  test("flag byte neither blank nor deleted", () => {
    const d = make();
    d[HEADER] = 0x41;
    fails(d, /src: record 1 has flag byte 0x41/);
  });
  test("N holding 12a", () => {
    const n = make();
    n.set(new TextEncoder().encode("     12a"), rowAt(0, 1));
    fails(n, /src: record 1 field N not numeric/);
  });
  test("N holding asterisks decodes as null", () => {
    const n = make();
    n.set(new TextEncoder().encode("********"), rowAt(0, 1));
    expect(read(n).row(0).N).toBeNull();
  });
  test("bad D and bad L", () => {
    const d = make();
    d.set(new TextEncoder().encode("2018-7-4!"), rowAt(0, 3));
    fails(d, /src: record 1 field D not a date/);
    const l = make();
    l[rowAt(1, 4)] = "x".charCodeAt(0);
    fails(l, /src: record 2 field L not logical/);
  });
  test("field type M", () => {
    const m = make();
    m[32 + 11] = "M".charCodeAt(0);
    fails(m, /src: field type M/);
  });
  test("field lengths disagree with the record length", () => {
    const m = make();
    new DataView(m.buffer).setUint16(10, REC + 1, true);
    fails(m, /src: dbf fields total/);
  });
  test("header without its terminator, or too short", () => {
    const m = make();
    m[HEADER - 1] = 0;
    fails(m, /src: dbf (header has no field terminator|field descriptor truncated)/);
    const s = make();
    new DataView(s.buffer).setUint16(8, 20, true);
    fails(s, /src: .*header length/);
    fails(make().subarray(0, 20), /src: dbf truncated/);
  });
  test("invalid utf-8 names the file, record and field", () => {
    const b = writeDbf([FIELDS[0] as DbfField], [["ok"], ["bad"]], "utf-8");
    b[32 + 32 + 1 + 13 + 1] = 0xff;
    expect(() => readDbf(b, { encoding: "utf-8", what: "src" })).toThrow(
      /src: record 2 field NAME not valid utf-8/,
    );
  });
  test("assertFields", () => {
    const t = read(make());
    assertFields(t, ["NAME", "L"], "rail");
    expect(() => {
      assertFields(t, ["InOpBy"], "rail");
    }).toThrow(/rail: missing field InOpBy/);
  });
  test("real headers: canals 155×175, CT Newberry clip 21×761, railroads CT clip 309×187", () => {
    const d = "test-fixtures/atlas-history/ct";
    const head = (name: string, encoding: DbfEncoding) => {
      const t = readDbf(new Uint8Array(readFileSync(`${d}/${name}.dbf`)), {
        encoding,
        what: name,
      });
      return [t.count, 1 + t.fields.reduce((n, f) => n + f.length, 0)];
    };
    expect(head("canals", "windows-1252")).toEqual([155, 175]);
    expect(head("newberry", "latin1")).toEqual([21, 761]);
    expect(head("rail", "utf-8")).toEqual([309, 187]);
    expect(head("nhpn", "latin1")).toEqual([852, 96]);
    expect(head("nhpn-t01", "latin1")).toEqual([852, 91]);
  });
  test("clipDbf copies the chosen records byte for byte", () => {
    const b = make();
    const all = read(b);
    const clip = read(clipDbf(b, [1]));
    expect(clip.count).toBe(1);
    expect(clip.fields).toEqual(all.fields);
    expect(clip.row(0)).toEqual(all.row(1));
    expect(() => clipDbf(b, [all.count])).toThrow(/clipDbf: row/);
  });
});
