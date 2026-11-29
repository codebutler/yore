// scripts/atlas/tiger/dictionaries.test.ts
// The transcribed TIGER/Line data dictionaries (dictionaries/<year>.json) are
// internally consistent, and Middlesex County, CT's records fit them byte for
// byte: the committed test-fixtures/tiger/09007/<year>/ files, or, when
// TIGER_SOURCES names a source mirror root, the county zip there.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  DICTIONARY_RECORD_TYPES,
  DICTIONARY_YEARS,
  dictionary,
  dictionaryRecord,
  layoutErrors,
  lineErrors,
  type DictionaryRecordType,
} from "./dictionaries.ts";
import { MTFCC_ROADS } from "../../../apps/atlas/tiger/classes.ts";
import { layoutFor, RELEASE_TYPES, RT7_FILE } from "./layouts.ts";
import { rtcNameMayBeBlank } from "./reader.ts";

const IMPUTE_FLAGS: Record<number, string[]> = {
  1999: [" ", "0", "1"],
  2002: [" ", "0", "1"],
  2003: [" ", "0", "1", "2"],
  2005: [" ", "0", "1", "2"],
};
const A_CODES: Record<number, number> = { 1999: 46, 2002: 46, 2003: 53, 2005: 54 };

const MIRROR = process.env["TIGER_SOURCES"];
const FIXTURES = join(import.meta.dir, "../../../test-fixtures/tiger/09007");

/** Middlesex's record file of one type and release, as latin-1 text. */
function middlesex(year: number, rt: DictionaryRecordType): string {
  if (!MIRROR) {
    const name = `TGR09007.RT${rt}.gz`;
    return gunzipSync(readFileSync(join(FIXTURES, String(year), name))).toString("latin1");
  }
  const zip = findZip(join(MIRROR, String(year)));
  if (!zip) throw new Error(`no tgr09007.zip under ${MIRROR}/${String(year)}`);
  const out = Bun.spawnSync(["unzip", "-p", "-C", zip, `TGR09007.RT${rt}`]);
  if (out.exitCode !== 0)
    throw new Error(`unzip ${zip} TGR09007.RT${rt}: ${out.stderr.toString()}`);
  return Buffer.from(out.stdout).toString("latin1");
}

function findZip(dir: string): string | null {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const z = findZip(p);
      if (z) return z;
    } else if (e.name.toLowerCase() === "tgr09007.zip") return p;
  }
  return null;
}

describe("TIGER/Line dictionaries", () => {
  for (const y of DICTIONARY_YEARS) {
    test(`${String(y)} dictionary is internally consistent`, () => {
      const d = dictionary(y);
      expect(d.year).toBe(y);
      expect(d.pagesAre).toBe("PDF page index");
      expect(d.source.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(d.source.url).toMatch(/^https:\/\//);
      for (const rt of DICTIONARY_RECORD_TYPES) expect(d.records[rt]).toBeDefined();
      for (const [rt, r] of Object.entries(d.records)) {
        expect({ rt, errors: layoutErrors(r) }).toEqual({ rt, errors: [] });
        expect(r.fields[0]?.name).toBe("RT");
        for (const f of r.fields) {
          expect(typeof f.blank).toBe("boolean");
          expect(["L", "R"]).toContain(f.justify);
        }
      }
      expect(d.cfccA.length).toBe(A_CODES[y]);
      for (const c of d.cfccA) expect(c).toMatch(/^A\d\d$/);
      expect(new Set(d.cfccA).size).toBe(d.cfccA.length);
      expect(Object.keys(d.imputeFlags).sort()).toEqual(IMPUTE_FLAGS[y]);
      for (const k of Object.keys(d.rtcEntity)) expect(k).toMatch(/^[A-Z0-9]$/);
      expect(d.rtcDataYear).toContain("DATAYR");
      for (const pages of Object.values(d.pages)) {
        expect(pages.length).toBeGreaterThan(0);
        for (const p of pages) expect(p).toBeGreaterThan(0);
      }
    });
  }

  test("a release without a dictionary has none", () => {
    expect(() => dictionary(2004)).toThrow("no transcribed TIGER/Line dictionary for 2004");
  });

  test("a layout that leaves a byte undescribed is refused", () => {
    const r = dictionaryRecord(2002, "5");
    const dropped = { ...r, fields: r.fields.filter((f) => f.name !== "FEDIRP") };
    expect(layoutErrors(dropped)).toEqual(["FENAME begins at 21, not 19"]);
    const short = { ...r, fields: r.fields.slice(0, -1) };
    expect(layoutErrors(short)).toEqual(["fields end at 54, not 56"]);
  });

  test("a line that does not fit its layout is refused", () => {
    const r = dictionaryRecord(2002, "5");
    const good = "51102" + "09007" + "       1" + "  " + "Main".padEnd(30) + "St  " + "  ";
    expect(lineErrors(good, "5", r)).toEqual([]);
    expect(lineErrors(good.slice(0, -1), "5", r)).toEqual(["length 55, not 56"]);
    expect(lineErrors("4" + good.slice(1), "5", r)).toEqual(['record type "4", not 5']);
    expect(lineErrors(good.replace("09007", "09x07"), "5", r)).toEqual([
      'FILE "09x07" is not type NL',
    ]);
    expect(lineErrors(good.replace("09007", "     "), "5", r)).toEqual(["FILE is blank"]);
    expect(lineErrors(good.replace("       1", "1       "), "5", r)).toEqual([
      'FEAT "1       " is not type NR',
    ]);
  });

  // Reader field name → the dictionary's, where they differ. 1999, 2002, 2003
  // and 2005 print every name the reader uses (RT1's COUSUBL/PLACEL
  // included), so none.
  const DICTIONARY_NAME: Record<string, string> = {};

  for (const y of DICTIONARY_YEARS) {
    test(`every ${String(y)} layout field is in the ${String(y)} dictionary, same columns`, () => {
      const types = RELEASE_TYPES[y];
      expect(types).toEqual(["1", "2", "4", "5", "6", "7", "C"]);
      for (const t of types ?? []) {
        const L = layoutFor(t, y);
        const D = dictionaryRecord(y, t as DictionaryRecordType);
        expect({ t, length: L.length }).toEqual({ t, length: D.length });
        expect(L.tag).toBe(t);
        for (const [name, f] of Object.entries(L.fields)) {
          const d = D.fields.find((x) => x.name === (DICTIONARY_NAME[name] ?? name));
          expect(d, `RT${t}.${name} is not in the dictionary`).toBeDefined();
          expect({ t, name, cols: [d?.begin, d?.end] }).toEqual({
            t,
            name,
            cols: [f.begin, f.end],
          });
        }
      }
    });

    test(`${String(y)}: RT7 FILE and the RTC NAME blank rule as the dictionary prints them`, () => {
      const file = dictionaryRecord(y, "7").fields.find((x) => x.name === "FILE");
      expect(file).toMatchObject({ begin: RT7_FILE.begin, end: RT7_FILE.end, blank: false });
      const name = dictionaryRecord(y, "C").fields.find((x) => x.name === "NAME");
      expect({ y, blank: name?.blank }).toEqual({ y, blank: rtcNameMayBeBlank(y) });
      // The reader names RTC rows of ENTITY P, M and C (reader.ts RTC_KINDS).
      const e = dictionary(y).rtcEntity;
      expect([e["P"], e["M"]]).toEqual(["Place", "County Subdivision"]);
      // 1999: "County or Equivalent Area"; 2002–2005: "… Statistically Equivalent Entity".
      expect(e["C"]).toMatch(/^County or (Equivalent Area|Statistically Equivalent Entity)$/);
    });
  }

  for (const y of DICTIONARY_YEARS) {
    test(`${String(y)} Middlesex records fit the dictionary`, () => {
      for (const rt of DICTIONARY_RECORD_TYPES) {
        const r = dictionaryRecord(y, rt);
        const text = middlesex(y, rt);
        expect(text.endsWith("\r\n")).toBe(true);
        const lines = text.slice(0, -2).split("\r\n");
        expect(lines.length).toBeGreaterThan(0);
        const bad: string[] = [];
        lines.forEach((line, i) => {
          for (const e of lineErrors(line, rt, r)) bad.push(`RT${rt} line ${String(i + 1)}: ${e}`);
        });
        expect(bad.slice(0, 5)).toEqual([]);
      }
    });
  }
});

describe("MTFCC dictionaries (shapefile editions)", () => {
  // 2010 and 2020 hold the 14 S1 codes every year from 2007 to 2021
  // documents; 2022 is the first year with a 15th, S1810 (Winter Trail),
  // which 2023–2025 keep. The class table (MTFCC_ROADS) has all 15: S1810
  // drawn, not routed.
  const codes: Record<number, number> = { 2010: 14, 2020: 14, 2022: 15 };
  test("S1810 is the one code 2022 adds, and the class table draws it", () => {
    const read = (y: number) =>
      (
        JSON.parse(
          readFileSync(join(import.meta.dir, "dictionaries", `mtfcc-${String(y)}.json`), "utf8"),
        ) as { roads: { code: string }[] }
      ).roads.map((r) => r.code);
    expect(read(2022).filter((c) => !read(2020).includes(c))).toEqual(["S1810"]);
    expect(read(2020).filter((c) => !read(2022).includes(c))).toEqual([]);
    expect(MTFCC_ROADS.S1810).toBe("drawn");
    for (const c of read(2022)) expect(Object.hasOwn(MTFCC_ROADS, c)).toBe(true);
  });
  for (const [y, n] of Object.entries(codes).map(([k, v]) => [Number(k), v] as const)) {
    test(`${String(y)} MTFCC dictionary is complete`, () => {
      const d = JSON.parse(
        readFileSync(join(import.meta.dir, "dictionaries", `mtfcc-${String(y)}.json`), "utf8"),
      ) as {
        year: number;
        source: { url: string; sha256: string };
        pagesAre: string;
        roads: { code: string; name: string; definition: string }[];
        addrTypes: Record<string, string>;
      };
      expect(d.year).toBe(y);
      expect(d.pagesAre).toBe("PDF page index");
      expect(d.source.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(d.source.url).toMatch(/^https:\/\//);
      expect(d.roads).toHaveLength(n);
      for (const r of d.roads) {
        expect(r.code).toMatch(/^S1\d{3}$/);
        expect(r.name.length).toBeGreaterThan(0);
        expect(r.definition.length).toBeGreaterThan(0);
      }
      expect(new Set(d.roads.map((r) => r.code)).size).toBe(n);
      expect(Object.keys(d.addrTypes).sort()).toEqual(["", "I"]);
    });
  }
});
