import { describe, expect, test } from "bun:test";
import { assertFields, encodingFromCpg, readDbf, type DbfField, type DbfValue } from "./dbf.ts";
import { writeDbf } from "./testing.ts";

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
  test("failures name the source", () => {
    const v = make();
    v[0] = 0x83;
    expect(() => read(v)).toThrow(/src: .*version/);
    const c = make();
    new DataView(c.buffer).setUint32(4, 4, true);
    expect(() => read(c)).toThrow(/src: .*record count/);
    const header = 32 + FIELDS.length * 32 + 1;
    const recLen = 1 + FIELDS.reduce((n, f) => n + f.length, 0);
    const d = make();
    d[header + 2 * recLen] = 0x2a;
    expect(() => read(d)).toThrow(/src: deleted record 2/);
    const n = writeDbf(FIELDS, [["a", null, null, null, null]], "latin1");
    n.set(new TextEncoder().encode("     12a"), 1 + 32 + FIELDS.length * 32 + 12);
    expect(() => read(n)).toThrow(/src: .*not numeric/);
    const m = make();
    m[32 + 11] = "M".charCodeAt(0);
    expect(() => read(m)).toThrow(/src: field type M/);
  });
  test("assertFields", () => {
    const t = read(make());
    assertFields(t, ["NAME", "L"], "rail");
    expect(() => {
      assertFields(t, ["InOpBy"], "rail");
    }).toThrow(/rail: missing field InOpBy/);
  });
  test.todo(
    "real headers: canals 155×175, CT Newberry 140×761, railroads CT clip ×187 (Task 3 fixtures)",
  );
});
