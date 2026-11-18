// scripts/atlas/tiger/dictionaries.test.ts
// The transcribed TIGER/Line data dictionaries (dictionaries/<year>.json, one
// per release, from each release's own Technical Documentation, Chapter 6)
// are internally consistent, and Middlesex County, CT's records fit them
// byte for byte.
//
// The record check reads test-fixtures/tiger/09007/<year>/ when it exists,
// else the county zip in the source mirror (TIGER_SOURCES, default
// /Volumes/mediaz/Data/GIS/tiger-sources). With neither it is SKIPPED, not
// passed: an empty run proves nothing.

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { SourceYear } from "./sources.ts";

type RecordKey = "1" | "2" | "4" | "5" | "6" | "7" | "C";
interface DictField {
  name: string;
  begin: number;
  end: number;
  type: "A" | "N";
  page: number;
}
interface DictRecord {
  length: number;
  page: number;
  fields: DictField[];
}
interface Dictionary {
  year: SourceYear;
  source: { title: string; url: string; sha256: string; released: string | null };
  records: Partial<Record<RecordKey, DictRecord>>;
  cfccA: string[];
  imputeFlags: Record<string, string>;
  rtcEntity: Record<string, string>;
  rtcDataYear: string;
}

const YEARS = [1999, 2002, 2003, 2005] as const;
const KEYS: RecordKey[] = ["1", "2", "4", "5", "6", "7", "C"];

function dictionary(year: number): Dictionary {
  return JSON.parse(
    readFileSync(join(import.meta.dir, "dictionaries", `${String(year)}.json`), "utf8"),
  ) as Dictionary;
}

/** Why a record layout does not describe each of its bytes exactly once. */
function layoutErrors(r: DictRecord): string[] {
  const errors: string[] = [];
  let next = 1;
  for (const f of r.fields) {
    if (f.begin !== next)
      errors.push(`${f.name} begins at ${String(f.begin)}, not ${String(next)}`);
    if (f.end < f.begin) errors.push(`${f.name} ends before it begins`);
    if (f.page <= 0) errors.push(`${f.name} has no page`);
    next = f.end + 1;
  }
  if (next - 1 !== r.length)
    errors.push(`fields end at ${String(next - 1)}, not ${String(r.length)}`);
  if (r.page <= 0) errors.push("record has no page");
  return errors;
}

const NUMERIC = /^(?: *[+-]?\d+ *| *)$/;
const PRINTABLE = /^[\x20-\x7e]*$/;

/** Why one line does not fit its record layout. */
function lineErrors(line: string, rt: RecordKey, r: DictRecord): string[] {
  if (line.length !== r.length) return [`length ${String(line.length)}, not ${String(r.length)}`];
  if (line[0] !== rt) return [`record type ${JSON.stringify(line[0])}, not ${rt}`];
  const errors: string[] = [];
  for (const f of r.fields) {
    const v = line.slice(f.begin - 1, f.end);
    if (!(f.type === "N" ? NUMERIC : PRINTABLE).test(v))
      errors.push(`${f.name} ${JSON.stringify(v)} is not type ${f.type}`);
  }
  return errors;
}

const MIRROR = process.env["TIGER_SOURCES"] ?? "/Volumes/mediaz/Data/GIS/tiger-sources";
const FIXTURES = join(import.meta.dir, "../../../test-fixtures/tiger/09007");

/** Middlesex's record files for one release, or null when none is at hand. */
function middlesex(year: number): ((rt: RecordKey) => string) | null {
  const dir = join(FIXTURES, String(year));
  if (existsSync(dir)) {
    const names = readdirSync(dir);
    return (rt) => {
      const name = names.find((n) => n.toUpperCase() === `TGR09007.RT${rt}.GZ`);
      if (!name) throw new Error(`no RT${rt} fixture in ${dir}`);
      return gunzipSync(readFileSync(join(dir, name))).toString("latin1");
    };
  }
  const yearDir = join(MIRROR, String(year));
  if (!existsSync(yearDir)) return null;
  const zip = findZip(yearDir);
  if (!zip) return null;
  return (rt) => {
    const out = Bun.spawnSync(["unzip", "-p", "-C", zip, `TGR09007.RT${rt}`]);
    if (out.exitCode !== 0)
      throw new Error(`unzip ${zip} TGR09007.RT${rt}: ${out.stderr.toString()}`);
    return Buffer.from(out.stdout).toString("latin1");
  };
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
  for (const y of YEARS) {
    test(`${String(y)} dictionary is internally consistent`, () => {
      const d = dictionary(y);
      expect(d.year).toBe(y);
      expect(d.source.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(d.source.url).toMatch(/^https:\/\//);
      for (const rt of KEYS) expect(d.records[rt]).toBeDefined();
      for (const [rt, r] of Object.entries(d.records)) {
        expect({ rt, errors: layoutErrors(r) }).toEqual({ rt, errors: [] });
        expect(r.fields[0]?.name).toBe("RT");
      }
      expect(d.cfccA.length).toBeGreaterThan(0);
      for (const c of d.cfccA) expect(c).toMatch(/^A\d\d$/);
      expect(new Set(d.cfccA).size).toBe(d.cfccA.length);
      expect(Object.keys(d.imputeFlags).sort()).toEqual(
        Object.keys(d.imputeFlags)
          .filter((k) => /^[ 0-9]$/.test(k))
          .sort(),
      );
      for (const k of Object.keys(d.rtcEntity)) expect(k).toMatch(/^[A-Z0-9]$/);
      expect(d.rtcDataYear).toContain("DATAYR");
    });
  }

  test("a layout that leaves a byte undescribed is refused", () => {
    const r = dictionary(2002).records["5"];
    if (!r) throw new Error("no RT5");
    const dropped = { ...r, fields: r.fields.filter((f) => f.name !== "FEDIRP") };
    expect(layoutErrors(dropped)).toEqual(["FENAME begins at 21, not 19"]);
    const short = { ...r, fields: r.fields.slice(0, -1) };
    expect(layoutErrors(short)).toEqual(["fields end at 54, not 56"]);
  });

  test("a line that does not fit its layout is refused", () => {
    const r = dictionary(2002).records["5"];
    if (!r) throw new Error("no RT5");
    const good = "51102" + "09007" + "       1" + "  " + "Main".padEnd(30) + "St  " + "  ";
    expect(lineErrors(good, "5", r)).toEqual([]);
    expect(lineErrors(good.slice(0, -1), "5", r)).toEqual(["length 55, not 56"]);
    expect(lineErrors(good.replace("09007", "09x07"), "5", r)).toEqual([
      'FILE "09x07" is not type N',
    ]);
  });

  for (const y of YEARS) {
    const read = middlesex(y);
    test.skipIf(read === null)(`${String(y)} Middlesex records fit the dictionary`, () => {
      if (!read) return;
      const d = dictionary(y);
      for (const rt of KEYS) {
        const r = d.records[rt];
        if (!r) throw new Error(`no RT${rt}`);
        const text = read(rt);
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
