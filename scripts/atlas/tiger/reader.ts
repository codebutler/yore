// scripts/atlas/tiger/reader.ts
// Strict TIGER/Line record reader: one record file's text in, typed records
// out. Every line must have the layout's exact length and the right record
// tag, and every numeric field must be a number — anything else throws a
// TigerFormatError naming the file and line, so a bad download fails the build
// instead of drawing a road in the wrong place. Values are kept as filed:
// coordinates are integer microdegrees in the edition's own datum, names and
// address numbers are trimmed raw text (address ranges may be "10-01", so they
// are not parsed here).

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
}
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
 * `quirk` says why an RTC row of a year Atlas does not name from would fail
 * its dictionary (blank NAME, codes that are not digits); such a row is read
 * for its year only, and counted (`CountyStats.quirks`), never dropped silently.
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
      return {
        tlid: n("TLID"),
        side1: side1 === "1",
        dirp: s("FEDIRP"),
        name: s("FENAME"),
        type: s("FETYPE"),
        dirs: s("FEDIRS"),
        cfcc: s("CFCC"),
        left: range(s, "L"),
        right: range(s, "R"),
        zipL: s("ZIPL"),
        zipR: s("ZIPR"),
        stateL: s("STATEL"),
        stateR: s("STATER"),
        countyL: s("COUNTYL"),
        countyR: s("COUNTYR"),
        cousubL: s("COUSUBL"),
        cousubR: s("COUSUBR"),
        placeL: s("PLACEL"),
        placeR: s("PLACER"),
        from: [n("FRLONG"), n("FRLAT")],
        to: [n("TOLONG"), n("TOLAT")],
      } satisfies RT1;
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
        zipL: s("ZIPL"),
        zipR: s("ZIPR"),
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
      const county = s("COUNTY");
      const rec: EntityName = {
        kind: RTC_KINDS[entity] ?? null,
        entity,
        state: s("STATE"),
        code: s("FIPS"),
        name: s("NAME"),
        dataYear,
      };
      if (county !== "") rec.county = county;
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
 * Why an unread RTC row would fail its dictionary, or null: NAME blank where
 * the release forbids it, or STATE/COUNTY/FIPS holding bytes other than
 * digits and blanks.
 */
function rtcQuirk(vintage: Vintage, dataYear: string, raw: Raw): string | null {
  const why: string[] = [];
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
      return type === "NAM" ? `TGR92S${state}.NAM` : `TGR${state}${county}.F5${type}`;
    case "L99":
    case "L02":
      return `TGR${state}${county}.RT${type}`;
  }
}
