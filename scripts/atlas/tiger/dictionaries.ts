// scripts/atlas/tiger/dictionaries.ts
// The TIGER/Line data dictionaries transcribed from each release's own
// Technical Documentation (dictionaries/<year>.json): record layouts with
// every field's columns, type, blank rule and justification, plus the code
// lists the reader validates against. Pages are PDF page indexes (1-based),
// not the printed "6-1" labels. Headless: reads the JSON with node:fs.

import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Releases whose dictionary has been transcribed. */
export type DictionaryYear = 1999 | 2002 | 2003 | 2005;
export const DICTIONARY_YEARS: readonly DictionaryYear[] = [1999, 2002, 2003, 2005];

export type DictionaryRecordType = "1" | "2" | "4" | "5" | "6" | "7" | "C";
export const DICTIONARY_RECORD_TYPES: readonly DictionaryRecordType[] = [
  "1",
  "2",
  "4",
  "5",
  "6",
  "7",
  "C",
];

export interface DictionaryField {
  readonly name: string;
  /** 1-based inclusive columns, as printed. */
  readonly begin: number;
  readonly end: number;
  /** A = alphanumeric, N = numeric. */
  readonly type: "A" | "N";
  /** The BV column: Yes = a blank value may occur here. */
  readonly blank: boolean;
  /** The Fmt column: L = left-justified (numbers keep leading zeros), R = right-justified. */
  readonly justify: "L" | "R";
  readonly page: number;
}

export interface DictionaryRecord {
  /** Record length without the line ending. */
  readonly length: number;
  /** Where the layout table starts. */
  readonly page: number;
  readonly fields: readonly DictionaryField[];
}

export interface Dictionary {
  readonly year: DictionaryYear;
  /** The document as fetched; `released` as its title page prints it. */
  readonly source: {
    readonly title: string;
    readonly url: string;
    readonly sha256: string;
    readonly released: string | null;
  };
  readonly pagesAre: "PDF page index";
  /** Where each code list below is printed. */
  readonly pages: {
    readonly cfccA: readonly number[];
    readonly imputeFlags: readonly number[];
    readonly rtcEntity: readonly number[];
    readonly rtcDataYear: readonly number[];
  };
  readonly records: Readonly<Partial<Record<DictionaryRecordType, DictionaryRecord>>>;
  /** Every A (road) CFCC the release documents. */
  readonly cfccA: readonly string[];
  /** Flag → meaning as printed; the blank flag is keyed " ". */
  readonly imputeFlags: Readonly<Record<string, string>>;
  /** RTC ENTITY code → meaning as printed. */
  readonly rtcEntity: Readonly<Record<string, string>>;
  /** The documentation's sentence defining DATAYR, quoted. */
  readonly rtcDataYear: string;
}

const cache = new Map<DictionaryYear, Dictionary>();

/** One release's dictionary. Throws for a release that has none. */
export function dictionary(year: number): Dictionary {
  if (!DICTIONARY_YEARS.includes(year as DictionaryYear)) {
    throw new Error(`no transcribed TIGER/Line dictionary for ${String(year)}`);
  }
  const y = year as DictionaryYear;
  let d = cache.get(y);
  if (!d) {
    const path = join(import.meta.dir, "dictionaries", `${String(y)}.json`);
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { year?: unknown; pagesAre?: unknown };
    if (parsed.year !== y || parsed.pagesAre !== "PDF page index")
      throw new Error(`${path}: not the ${String(y)} dictionary`);
    d = parsed as Dictionary;
    cache.set(y, d);
  }
  return d;
}

/** One release's layout for a record type. Throws when the dictionary has none. */
export function dictionaryRecord(year: number, rt: DictionaryRecordType): DictionaryRecord {
  const r = dictionary(year).records[rt];
  if (!r) throw new Error(`the ${String(year)} dictionary has no Record Type ${rt}`);
  return r;
}

/** Why a layout does not describe each of its bytes exactly once (empty when it does). */
export function layoutErrors(r: DictionaryRecord): string[] {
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

const BLANK = /^ *$/;
const LEFT_NUMBER = /^\d+ *$/;
const RIGHT_NUMBER = /^ *[+-]?\d+$/;
const PRINTABLE = /^[\x20-\x7e]*$/;

/** Why one line (without its line ending) does not fit a layout (empty when it does). */
export function lineErrors(line: string, rt: DictionaryRecordType, r: DictionaryRecord): string[] {
  if (line.length !== r.length) return [`length ${String(line.length)}, not ${String(r.length)}`];
  if (line[0] !== rt) return [`record type ${JSON.stringify(line[0])}, not ${rt}`];
  const errors: string[] = [];
  for (const f of r.fields) {
    const v = line.slice(f.begin - 1, f.end);
    if (BLANK.test(v)) {
      if (!f.blank) errors.push(`${f.name} is blank`);
      continue;
    }
    const ok =
      f.type === "N" ? (f.justify === "L" ? LEFT_NUMBER : RIGHT_NUMBER).test(v) : PRINTABLE.test(v);
    if (!ok) errors.push(`${f.name} ${JSON.stringify(v)} is not type ${f.type}${f.justify}`);
  }
  return errors;
}
