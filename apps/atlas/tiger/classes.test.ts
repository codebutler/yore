import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  codeClass,
  drawClass,
  effectiveClass,
  inGraph,
  mtfccClass,
  MTFCC_ROADS,
  TIGER_MAX_MPH,
  TIGER_MPH,
  UnknownCfccError,
  UnknownMtfccError,
} from "./classes.ts";
import { dictionary } from "../../../scripts/atlas/tiger/dictionaries.ts";

describe("effectiveClass", () => {
  test("numbered ranges", () => {
    expect(effectiveClass("A11", null)).toBe("A1");
    expect(effectiveClass("A18", null)).toBe("A1");
    expect(effectiveClass("A21", null)).toBe("A2");
    expect(effectiveClass("A38", null)).toBe("A3");
    expect(effectiveClass("A41", null)).toBe("A4");
    expect(effectiveClass("A48", null)).toBe("A4");
  });

  test("A0x by route", () => {
    expect(effectiveClass("A01", { kind: "US", number: "1" })).toBe("A2");
    expect(effectiveClass("A01", { kind: "S", number: "154" })).toBe("A3");
    expect(effectiveClass("A01", null)).toBe("A4");
    expect(effectiveClass("A05", { kind: "I", number: "95" })).toBe("A2");
    expect(effectiveClass("A00", null)).toBe("A4");
    expect(effectiveClass("A08", { kind: "S", number: "9A" })).toBe("A3");
  });

  test("A0x is never limited-access", () => {
    expect(effectiveClass("A05", { kind: "I", number: "95" })).not.toBe("A1");
  });

  test("route names do not change numbered classes", () => {
    expect(effectiveClass("A41", { kind: "I", number: "95" })).toBe("A4");
    expect(effectiveClass("A11", null)).toBe("A1");
  });

  test("P by numeric part", () => {
    expect(effectiveClass("P41", null)).toBe("A4");
    expect(effectiveClass("P11", null)).toBe("A1");
    expect(effectiveClass("P01", { kind: "S", number: "9" })).toBe("A3");
    expect(effectiveClass("P63", null)).toBe("ramp");
  });

  test("special roads", () => {
    for (const c of ["A60", "A61", "A62", "A64", "A67"]) expect(effectiveClass(c, null)).toBe("A6");
    expect(effectiveClass("A63", null)).toBe("ramp");
    expect(effectiveClass("A65", null)).toBe("ferry");
  });

  test("not routable", () => {
    for (const c of [
      "A50",
      "A51",
      "A52",
      "A53",
      "A70",
      "A71",
      "A72",
      "A73",
      "A74",
      "B11",
      "H00",
      "D10",
      "F10",
    ])
      expect(effectiveClass(c, null)).toBeNull();
  });

  test("2006 additions", () => {
    expect(effectiveClass("A19", null)).toBe("A1");
    expect(effectiveClass("A29", null)).toBe("A2");
    expect(effectiveClass("A39", null)).toBe("A3");
    expect(effectiveClass("A49", null)).toBe("A4");
    expect(effectiveClass("A67", null)).toBe("A6");
    expect(effectiveClass("A66", null)).toBeNull();
    expect(effectiveClass("A75", null)).toBeNull();
  });

  test("every A code in the 1999 dictionary is known, and its P twin", () => {
    // dictionaries/1999.json lists A11–A18 … A41–A48, A51–A53, A60–A65,
    // A70–A74; 1999 files provisional P codes too (Middlesex: P41, P74).
    const codes = dictionary(1999).cfccA;
    expect(codes.length).toBe(46);
    for (const c of codes) {
      expect(() => effectiveClass(c, null)).not.toThrow();
      expect(() => effectiveClass(`P${c.slice(1)}`, null)).not.toThrow();
    }
    expect(effectiveClass("P74", null)).toBeNull();
  });

  test("every A code in the 2002, 2003 and 2005 dictionaries is known, and its P twin", () => {
    // dictionaries/2002.json lists 1999's 46; 2003 adds A00, A19/A29/A39/A49,
    // A66 and A67 (53); 2005 adds A75 (54) — all codes the 2006 docs list.
    for (const [y, n] of [
      [2002, 46],
      [2003, 53],
      [2005, 54],
    ] as const) {
      const codes = dictionary(y).cfccA;
      expect({ y, n: codes.length }).toEqual({ y, n });
      for (const c of codes) {
        expect(() => effectiveClass(c, null)).not.toThrow();
        expect(() => effectiveClass(`P${c.slice(1)}`, null)).not.toThrow();
      }
    }
    expect(dictionary(2003).cfccA).toContain("A00");
    expect(dictionary(2005).cfccA).toContain("A75");
  });

  test("unknown throws", () => {
    for (const c of [
      "A09",
      "A68",
      "A54",
      "A76",
      "A80",
      "P09",
      "P68",
      "A",
      "A1",
      "A1X",
      "",
      "a41",
      "p41",
      "b11",
      "Z99",
      "I10",
      " 41",
    ]) {
      expect(() => effectiveClass(c, null)).toThrow(UnknownCfccError);
    }
    try {
      effectiveClass("A09", null);
    } catch (e) {
      expect((e as UnknownCfccError).cfcc).toBe("A09");
    }
  });
});

test("speeds", () => {
  expect(TIGER_MPH).toEqual({ A1: 60, A2: 50, A3: 40, A4: 25, A6: 15, ramp: 30, ferry: 10 });
  expect(TIGER_MAX_MPH).toBe(60);
  expect(Math.max(...Object.values(TIGER_MPH))).toBe(TIGER_MAX_MPH);
});

test("graph membership", () => {
  expect(inGraph("A1")).toBe(true);
  expect(inGraph("A2")).toBe(true);
  expect(inGraph("A3")).toBe(true);
  expect(inGraph("ramp")).toBe(true);
  expect(inGraph("ferry")).toBe(true);
  expect(inGraph("A4")).toBe(false);
  expect(inGraph("A6")).toBe(false);
});

test("drawClass keeps the tile LOD and classes A0x by effect", () => {
  expect(drawClass("A1", "A11")).toBe("P");
  expect(drawClass("A2", "A21")).toBe("S");
  expect(drawClass("A3", "A31")).toBe("A");
  expect(drawClass("A4", "A41")).toBe("L");
  expect(drawClass(effectiveClass("A01", { kind: "US", number: "1" }), "A01")).toBe("S");
  expect(drawClass(effectiveClass("A01", { kind: "S", number: "154" }), "A01")).toBe("A");
  expect(drawClass(effectiveClass("A01", null), "A01")).toBe("L");
  for (const c of ["A6", "ramp", "ferry", null] as const) expect(drawClass(c, "A51")).toBe("O");
});

describe("mtfccClass", () => {
  test("routed codes", () => {
    expect(mtfccClass("S1100", null)).toBe("A1");
    expect(mtfccClass("S1200", { kind: "US", number: "9" })).toBe("A2");
    expect(mtfccClass("S1200", { kind: "I", number: "9" })).toBe("A2");
    expect(mtfccClass("S1200", { kind: "S", number: "9" })).toBe("A3");
    expect(mtfccClass("S1200", null)).toBe("A3");
    expect(mtfccClass("S1400", null)).toBe("A4");
    expect(mtfccClass("S1630", null)).toBe("ramp");
    expect(mtfccClass("S1640", null)).toBe("A6");
  });

  test("the ten drawn codes do not route", () => {
    const drawn = Object.entries(MTFCC_ROADS).filter(([, v]) => v === "drawn");
    expect(drawn.map(([k]) => k)).toEqual([
      "S1500",
      "S1710",
      "S1720",
      "S1730",
      "S1740",
      "S1750",
      "S1780",
      "S1810",
      "S1820",
      "S1830",
    ]);
    for (const [k] of drawn) expect(mtfccClass(k, null)).toBeNull();
  });

  test("an unknown code throws, naming it", () => {
    for (const bad of ["S1999", "S2000", "s1400", "S140", "S14000", ""]) {
      expect(() => mtfccClass(bad, null)).toThrow(UnknownMtfccError);
    }
    try {
      mtfccClass("S1999", null);
    } catch (e) {
      expect((e as UnknownMtfccError).mtfcc).toBe("S1999");
    }
  });

  test("codeClass dispatches on the code's shape", () => {
    expect(codeClass("A41", null)).toBe("A4");
    expect(codeClass("S1400", null)).toBe("A4");
    expect(codeClass("S1740", null)).toBeNull();
    expect(codeClass("H11", null)).toBeNull();
    expect(codeClass("S1810", null)).toBeNull();
    expect(() => codeClass("S1999", null)).toThrow(UnknownMtfccError);
    expect(() => codeClass("A99", null)).toThrow(UnknownCfccError);
  });

  test("MTFCC_ROADS is the documented 14 codes of 2010 and 2020, and 2022's S1810", () => {
    const dir = join(import.meta.dir, "../../../scripts/atlas/tiger/dictionaries");
    const codes = (y: number): string[] =>
      (
        JSON.parse(readFileSync(join(dir, `mtfcc-${String(y)}.json`), "utf8")) as {
          roads: { code: string }[];
        }
      ).roads.map((r) => r.code);
    const want = Object.keys(MTFCC_ROADS).sort();
    expect(want).toHaveLength(15);
    expect(codes(2022).sort()).toEqual(want);
    const fourteen = want.filter((c) => c !== "S1810");
    expect(codes(2010).sort()).toEqual(fourteen);
    expect(codes(2020).sort()).toEqual(fourteen);
  });
});
