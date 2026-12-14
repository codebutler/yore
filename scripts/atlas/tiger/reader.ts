// scripts/atlas/tiger/reader.ts
// Strict TIGER/Line record reader: one record file's text in, typed records
// out. Every line must have the layout's exact length and the right record
// tag, and every numeric field must be a number — anything else throws a
// TigerFormatError naming the file and line, so a bad download fails the build
// instead of drawing a road in the wrong place. Values are kept as filed:
// coordinates are integer microdegrees in the edition's own datum, names and
// address numbers are trimmed raw text (address ranges may be "10-01", so they
// are not parsed here).

import { DICTIONARY_YEARS, dictionaryRecord, type DictionaryRecordType } from "./dictionaries.ts";
import {
  FAMILY,
  type Field,
  type Layout,
  layoutFor,
  RT2_POINTS,
  RT7_FILE,
  type RecordType,
  type Vintage,
} from "./layouts.ts";

export type { RecordType, Vintage } from "./layouts.ts";

export class TigerFormatError extends Error {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
  constructor(file: string, line: number, reason: string) {
    super(`${file}:${String(line)}: ${reason}`);
    this.name = "TigerFormatError";
    this.file = file;
    this.line = line;
    this.reason = reason;
  }
}

/** One side's address range, trimmed raw, with its two impute/source flags. */
export interface RangeRaw {
  from: string;
  to: string;
  impFrom: string;
  impTo: string;
}

export interface RT1 {
  tlid: number;
  side1: boolean;
  dirp: string;
  name: string;
  type: string;
  dirs: string;
  cfcc: string;
  left: RangeRaw;
  right: RangeRaw;
  zipL: string;
  zipR: string;
  stateL: string;
  stateR: string;
  countyL: string;
  countyR: string;
  cousubL: string;
  cousubR: string;
  placeL: string;
  placeR: string;
  /** Integer microdegrees [lon, lat], as filed. */
  from: [number, number];
  to: [number, number];
  /**
   * Why the record breaks its dictionary, when it does: a side's COUSUB
   * filled with 0xFF bytes (`COUSUB_0XFF`). Counted in `CountyStats.quirks`.
   */
  quirk?: string;
}

/**
 * An RT1 side's county subdivision code filed as 0xFF bytes in every
 * column, beside a valid code on the other side: 1999 AK TGR02185.RT1
 * lines 4796, 5258 and 6495 (F10 boundary chains). The side is read as
 * having no county subdivision; a field only partly 0xFF still refuses the
 * county. Applies to every release, since it fires only on 0xFF.
 */
export const COUSUB_0XFF = "cousub-0xff";

/**
 * An RTC row of a year Atlas names from whose FIPS is 0xFF bytes in every
 * column: it cannot name anything, so it is read as naming nothing (`kind`
 * null). 1999 SD TGR46095.RTC lines 20–21 (DATAYR 2000, ENTITY X, no NAME).
 * Applies to every release, since it fires only on 0xFF.
 */
export const RTC_FIPS_0XFF = "rtc-fips-0xff";

const all0xff = (v: string): boolean => /^\xff+$/.test(v);
/** Shape points; the `+000000000+00000000` fill is dropped. */
export interface RT2 {
  tlid: number;
  seq: number;
  pts: [number, number][];
}
export interface RT4 {
  tlid: number;
  /** NaN when blank: the record comes after the TLID's earlier ones. */
  seq: number;
  feats: number[];
}
export interface RT5 {
  feat: number;
  dirp: string;
  name: string;
  type: string;
  dirs: string;
}
export interface RT6 {
  tlid: number;
  seq: number;
  left: RangeRaw;
  right: RangeRaw;
  zipL: string;
  zipR: string;
}
export interface RT7 {
  land: number;
  cfcc: string;
  name: string;
  lon?: number;
  lat?: number;
  /**
   * Why the row breaks its dictionary, when it does: a blank FILE (BV "No"),
   * as CT 2002 TGR09001.RT7 line 74 files it, with no name and a +0/+0 point
   * that is dropped. Counted in `CountyStats.quirks`, never refused.
   */
  quirk?: string;
}
/**
 * A geographic entity's name from RTC (2000, 2006) or the 1992 NAM file.
 * Every record is returned so counts match the file; `kind` is null for the
 * entity types Atlas does not name (urban areas, tracts, school districts…).
 * `dataYear` is RTC's DATAYR (blank for current codes in 2006) and "" for NAM.
 * `quirk` says why an RTC row breaks its dictionary: a row of a year Atlas
 * does not name from with a blank ENTITY or NAME or codes that are not digits
 * (read for its year only), or, in a release with a transcribed dictionary,
 * a row Atlas would name from with a blank ENTITY or NAME (never named from:
 * `kind` null). Counted
 * (`CountyStats.quirks`), never dropped silently.
 */
export interface EntityName {
  kind: "place" | "cousub" | "county" | null;
  /** The raw type code: RTC's ENTITY letter, or NAM's two-digit RT. */
  entity: string;
  state: string;
  county?: string;
  code: string;
  name: string;
  dataYear: string;
  quirk?: string;
}

const RTC_KINDS: Record<string, EntityName["kind"]> = { P: "place", M: "cousub", C: "county" };
const NAM_KINDS: Record<string, EntityName["kind"]> = {
  "02": "county",
  "03": "cousub",
  "05": "place",
};

type Row = (key: string) => string;
/** A field's bytes as filed: untrimmed and not validated. */
type Raw = (key: string) => string;
type Num = (key: string) => number;

class LineReader {
  constructor(
    readonly layout: Layout,
    readonly file: string,
    public lineNo = 0,
    public text = "",
  ) {}
  fail(reason: string): never {
    throw new TigerFormatError(this.file, this.lineNo, reason);
  }
  field(key: string): Field {
    const fd = this.layout.fields[key];
    if (!fd) throw new Error(`layout has no field ${key}`);
    return fd;
  }
  slice(fd: Field): string {
    return this.text.slice(fd.begin - 1, fd.end);
  }
  raw: Raw = (key) => this.slice(this.field(key));
  /** Validated, trimmed text of a string-kind field. */
  str: Row = (key) => {
    const fd = this.field(key);
    const s = this.slice(fd).trim();
    switch (fd.kind) {
      case "digits":
        if (s !== "" && !/^\d+$/.test(s)) this.fail(`${key} is not numeric: "${s}"`);
        return s;
      case "flag":
        if (s !== "" && !/^\d$/.test(s)) this.fail(`${key} is not a digit: "${s}"`);
        return s;
      case "text":
      case "raw":
        return s;
      default:
        throw new Error(`${key} is a ${fd.kind} field, not a string`);
    }
  };
  /** A required number; `NaN` for a blank optional one. */
  num: Num = (key) => {
    const fd = this.field(key);
    const s = this.slice(fd).trim();
    const optional = fd.kind === "int?" || fd.kind === "coord?";
    if (s === "" && optional) return Number.NaN;
    const ok = fd.kind === "int" || fd.kind === "int?" ? /^\d+$/.test(s) : /^[+-]?\d+$/.test(s);
    if (!ok) this.fail(`${key} is not numeric: "${s}"`);
    return Number.parseInt(s, 10);
  };
}

function range(r: Row, side: "L" | "R"): RangeRaw {
  return {
    from: r(`FRADD${side}`),
    to: r(`TOADD${side}`),
    impFrom: r(`FRIADD${side}`),
    impTo: r(`TOIADD${side}`),
  };
}

function zipField(s: Row, key: "ZIPL" | "ZIPR", vintage: Vintage): string {
  const v = s(key);
  if (vintage !== 1990) return v;
  // 1990 files ZIPs as right-justified integers without leading zeros (" 6413"
  // for 06413) and uses "    0" for blank.
  if (v === "" || /^0+$/.test(v)) return "";
  return v.padStart(5, "0");
}

function parseLine(
  type: RecordType,
  vintage: Vintage,
  line: string,
  s: Row,
  n: Num,
  raw: Raw,
): unknown {
  switch (type) {
    case "1": {
      const side1 = s("SIDE1");
      const cousub = (side: "L" | "R"): string =>
        all0xff(raw(`COUSUB${side}`)) ? "" : s(`COUSUB${side}`);
      const rec: RT1 = {
        tlid: n("TLID"),
        side1: side1 === "1",
        dirp: s("FEDIRP"),
        name: s("FENAME"),
        type: s("FETYPE"),
        dirs: s("FEDIRS"),
        cfcc: s("CFCC"),
        left: range(s, "L"),
        right: range(s, "R"),
        zipL: zipField(s, "ZIPL", vintage),
        zipR: zipField(s, "ZIPR", vintage),
        stateL: s("STATEL"),
        stateR: s("STATER"),
        countyL: s("COUNTYL"),
        countyR: s("COUNTYR"),
        cousubL: cousub("L"),
        cousubR: cousub("R"),
        placeL: s("PLACEL"),
        placeR: s("PLACER"),
        from: [n("FRLONG"), n("FRLAT")],
        to: [n("TOLONG"), n("TOLAT")],
      };
      if (all0xff(raw("COUSUBL")) || all0xff(raw("COUSUBR"))) rec.quirk = COUSUB_0XFF;
      return rec;
    }
    case "2": {
      const pts: [number, number][] = [];
      for (let i = 1; i <= RT2_POINTS; i++) {
        const lon = n(`LONG${String(i)}`);
        const lat = n(`LAT${String(i)}`);
        if (lon !== 0 || lat !== 0) pts.push([lon, lat]);
      }
      return { tlid: n("TLID"), seq: n("RTSQ"), pts } satisfies RT2;
    }
    case "4": {
      const feats: number[] = [];
      for (let i = 1; i <= 5; i++) {
        const feat = n(`FEAT${String(i)}`);
        if (!Number.isNaN(feat)) feats.push(feat);
      }
      return { tlid: n("TLID"), seq: n("RTSQ"), feats } satisfies RT4;
    }
    case "5":
      return {
        feat: n("FEAT"),
        dirp: s("FEDIRP"),
        name: s("FENAME"),
        type: s("FETYPE"),
        dirs: s("FEDIRS"),
      } satisfies RT5;
    case "6":
      return {
        tlid: n("TLID"),
        seq: n("RTSQ"),
        left: range(s, "L"),
        right: range(s, "R"),
        zipL: zipField(s, "ZIPL", vintage),
        zipR: zipField(s, "ZIPR", vintage),
      } satisfies RT6;
    case "7": {
      const rec: RT7 = { land: n("LAND"), cfcc: s("CFCC"), name: s("LANAME") };
      const lon = n("LALONG");
      const lat = n("LALAT");
      const blankFile = line.slice(RT7_FILE.begin - 1, RT7_FILE.end).trim() === "";
      // A +0/+0 point on a row with no FILE is a placeholder, not a place.
      const placeholder = blankFile && lon === 0 && lat === 0;
      if (!placeholder && !Number.isNaN(lon)) rec.lon = lon;
      if (!placeholder && !Number.isNaN(lat)) rec.lat = lat;
      if (blankFile)
        rec.quirk = `RT7 row with a blank FILE${placeholder ? " (+0/+0 point dropped)" : ""}`;
      return rec;
    }
    case "C": {
      const entity = s("ENTITY");
      const dataYear = s("DATAYR");
      // A row for another census year is never named from (`rtcYearUsed`), so
      // only its year is read: NE 2000 TGR31161.RTC line 47, a 1990 row, has
      // 0xFF bytes in its codes, and CT 1999 TGR09001/09005/09011.RTC file
      // DATAYR 1999 rows with a blank NAME (some with 0xFF codes).
      if (!rtcYearUsed(dataYear)) {
        const rec: EntityName = { kind: null, entity, state: "", code: "", name: "", dataYear };
        const quirk = rtcQuirk(vintage, dataYear, raw);
        if (quirk !== null) rec.quirk = quirk;
        return rec;
      }
      if (all0xff(raw("FIPS")))
        return {
          kind: null,
          entity,
          state: "",
          code: "",
          name: "",
          dataYear,
          quirk: RTC_FIPS_0XFF,
        };
      const county = s("COUNTY");
      const name = s("NAME");
      const rec: EntityName = {
        kind: RTC_KINDS[entity] ?? null,
        entity,
        state: s("STATE"),
        code: s("FIPS"),
        name,
        dataYear,
      };
      if (county !== "") rec.county = county;
      // A row Atlas would name from, missing what naming needs, in a release
      // read against its transcribed dictionary: never named from (an entity
      // is never called ""), and counted where the dictionary forbids the
      // blank (BLANK_EXCEPTIONS). 2000 and 2006 read as they always have, so
      // their published discs cannot move (2006's 330,512 cached national
      // RTC rows have no such row; 2000's are cached for CT only).
      if (!(DICTIONARY_YEARS as readonly number[]).includes(vintage)) return rec;
      const why: string[] = [];
      if (entity === "") why.push("blank ENTITY");
      if (name === "" && rec.kind !== null) {
        rec.kind = null;
        if (!rtcNameMayBeBlank(vintage)) why.push("blank NAME");
      }
      if (why.length) {
        rec.kind = null;
        rec.quirk = `RTC ${dataYear || "current"} row not named from: ${why.join(", ")}`;
      }
      return rec;
    }
    case "NAM": {
      const entity = String(n("RT")).padStart(2, "0");
      const county = s("COUNTY");
      const rec: EntityName = {
        kind: NAM_KINDS[entity] ?? null,
        entity,
        state: s("STATE"),
        code: s("FIPS55"),
        name: s("NAME"),
        dataYear: "",
      };
      if (county !== "") rec.county = county;
      return rec;
    }
  }
}

/**
 * Whether a release's dictionary lets RTC's NAME be blank (BV "Yes"):
 * dictionaries/2002.json, 2003.json and 2005.json do; 1999's does not, and
 * neither do the untranscribed releases, as the reader has always read them.
 */
export function rtcNameMayBeBlank(vintage: Vintage): boolean {
  return vintage === 2002 || vintage === 2003 || vintage === 2005;
}

/**
 * Why an unread RTC row would fail its dictionary, or null: a blank ENTITY
 * (a release read against its transcribed dictionary), NAME blank where the
 * release forbids it, or STATE/COUNTY/FIPS holding
 * bytes other than digits and blanks.
 */
function rtcQuirk(vintage: Vintage, dataYear: string, raw: Raw): string | null {
  const why: string[] = [];
  const transcribed = (DICTIONARY_YEARS as readonly number[]).includes(vintage);
  if (transcribed && raw("ENTITY").trim() === "") why.push("blank ENTITY");
  if (!rtcNameMayBeBlank(vintage) && raw("NAME").trim() === "") why.push("blank NAME");
  if (!/^[\d ]*$/.test(raw("STATE") + raw("COUNTY") + raw("FIPS"))) why.push("codes not digits");
  return why.length ? `RTC ${dataYear} row read for its year only: ${why.join(", ")}` : null;
}

/**
 * Whether an RTC row's DATAYR is one Atlas names from: 2000's codes, or blank
 * (current, 2006). 1999's RT1 files 2000's (TENTATIVE) codes too: Middlesex's
 * Clinton CDP is 15420 in RT1 and under DATAYR 2000, 15595 under 1990. So do
 * 2002, 2003 and 2005's: across CT, every RT1 place and cousub code is named
 * by a 2000 or blank row; their 200n, CQR0 and EC02 rows rename none.
 */
export function rtcYearUsed(dataYear: string): boolean {
  return dataYear === "2000" || dataYear === "";
}

/** A field the build reads that a release's dictionary prints as never
 *  blank (BV "No") but that the reader handles other than by refusing the
 *  county, with why. */
export interface BlankException {
  readonly vintages: readonly Vintage[];
  readonly type: RecordType;
  readonly field: string;
  readonly reason: string;
}

/**
 * Every place a release's layout reads a BV "No" field more leniently than
 * its dictionary. Anything not listed is enforced: a blank refuses the
 * county with its file and line (`requiredFields`). `reader.test.ts` fails
 * when a layout is more lenient than its dictionary and not listed here.
 */
export const BLANK_EXCEPTIONS: readonly BlankException[] = [
  {
    vintages: [1999, 2002, 2003, 2005],
    type: "C",
    field: "ENTITY",
    reason:
      "an RTC row's entity type only says which rows Atlas names from; a blank one names nothing and is counted (CountyStats.quirks)",
  },
  {
    vintages: [1999],
    type: "C",
    field: "NAME",
    reason:
      "CT 1999 TGR09001/09005/09011.RTC file DATAYR 1999 rows with a blank NAME; a blank NAME is never named from and is counted (CountyStats.quirks)",
  },
];

/** The layout kinds that accept a blank field. */
const ACCEPTS_BLANK = new Set(["int?", "coord?", "digits", "flag", "text", "raw"]);

/**
 * The fields of a release's record type that its layout would accept blank
 * but its transcribed dictionary forbids (BV "No"), less BLANK_EXCEPTIONS:
 * the reader refuses a blank in any of them. Empty for a release with no
 * transcribed dictionary (1992, 2000, 2006: the layout kinds are the rule).
 */
export function lenientFields(type: RecordType, vintage: Vintage): string[] {
  if (!(DICTIONARY_YEARS as readonly number[]).includes(vintage) || type === "NAM") return [];
  const dict = dictionaryRecord(vintage, type as DictionaryRecordType);
  const out: string[] = [];
  for (const [key, fd] of Object.entries(layoutFor(type, vintage).fields)) {
    if (!ACCEPTS_BLANK.has(fd.kind)) continue;
    const d = dict.fields.find((x) => x.begin === fd.begin && x.end === fd.end);
    if (!d) throw new Error(`the ${String(vintage)} dictionary has no field at ${key}'s columns`);
    if (!d.blank) out.push(key);
  }
  return out;
}

const requiredCache = new Map<string, readonly string[]>();

/** `lenientFields` less the listed exceptions: what a blank refuses. */
export function requiredFields(type: RecordType, vintage: Vintage): readonly string[] {
  const k = `${String(vintage)}:${type}`;
  let r = requiredCache.get(k);
  if (!r) {
    r = lenientFields(type, vintage).filter(
      (field) =>
        !BLANK_EXCEPTIONS.some(
          (e) => e.type === type && e.field === field && e.vintages.includes(vintage),
        ),
    );
    requiredCache.set(k, r);
  }
  return r;
}

export function readRecords(text: string, type: "1", vintage: Vintage, file: string): RT1[];
export function readRecords(text: string, type: "2", vintage: Vintage, file: string): RT2[];
export function readRecords(text: string, type: "4", vintage: Vintage, file: string): RT4[];
export function readRecords(text: string, type: "5", vintage: Vintage, file: string): RT5[];
export function readRecords(text: string, type: "6", vintage: Vintage, file: string): RT6[];
export function readRecords(text: string, type: "7", vintage: Vintage, file: string): RT7[];
export function readRecords(
  text: string,
  type: "C" | "NAM",
  vintage: Vintage,
  file: string,
): EntityName[];
export function readRecords(
  text: string,
  type: RecordType,
  vintage: Vintage,
  file: string,
): unknown[];
export function readRecords(
  text: string,
  type: RecordType,
  vintage: Vintage,
  file: string,
): unknown[] {
  const layout = layoutFor(type, vintage);
  const required = requiredFields(type, vintage);
  const lines = text.split("\n");
  // A file ends with its last line's CRLF, which leaves one empty piece.
  if (lines.at(-1) === "") lines.pop();
  const reader = new LineReader(layout, file);
  const out: unknown[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i] as string;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    // A line of one character holds no record (WI 1992's TGR92S55.NAM opens
    // with a stray "c"); every record is at least 52 characters.
    if (line.length <= 1) continue;
    reader.lineNo = i + 1;
    reader.text = line;
    if (line.length !== layout.length) {
      reader.fail(`record is ${String(line.length)} characters, expected ${String(layout.length)}`);
    }
    // The contract is latin-1 text: a replacement character means the bytes
    // were decoded as UTF-8 and a name has already been mangled.
    if (line.includes("\uFFFD")) reader.fail("record contains U+FFFD (decode files as latin-1)");
    if (layout.tag !== null && line[0] !== layout.tag) {
      reader.fail(`record type is "${String(line[0])}", expected "${layout.tag}"`);
    }
    for (const key of required)
      if (reader.raw(key).trim() === "")
        reader.fail(`${key} is blank, which the ${String(vintage)} dictionary does not allow`);
    out.push(parseLine(type, vintage, line, reader.str, reader.num, reader.raw));
  }
  return out;
}

/** The file a record type lives in: `TGR09007.F51`, `TGR09007.RT1`, `TGR92S09.NAM`. */
export function recordFileName(
  type: RecordType,
  vintage: Vintage,
  state: string,
  county: string,
): string {
  layoutFor(type, vintage); // throws for a type the edition does not have
  switch (FAMILY[vintage]) {
    case "F92":
      if (vintage === 1990) {
        return type === "NAM" ? `TGR90S${state}.NAM` : `TGR${state}${county}.RT${type}`;
      }
      return type === "NAM" ? `TGR92S${state}.NAM` : `TGR${state}${county}.F5${type}`;
    case "L99":
    case "L02":
      return `TGR${state}${county}.RT${type}`;
  }
}
