// scripts/atlas/tiger/dime-reader.ts
// Strict reader for the 1980 GBF/DIME files (ICPSR 8378): one SMSA's file of
// fixed-width segment records in, typed records out. The layout is the
// codebook's data dictionary, transcribed from its page images into
// dictionaries/dime-1980.json (RECORD 01, columns 1-299); this module reads
// that JSON, so a field is sliced only where the dictionary puts it.
//
// What fails the file (a DimeFormatError naming the file and line): a line
// that is not 300 characters; a record identification number (FILECODE,
// RECNUM, CHECKDIG) that is not digits or whose file code is not the
// file's; a coordinate that is neither blank nor digits of
// its width (right-justified, zero- or blank-filled), or outside the country.
//
// What is counted and read past (a quirk, by reason, never silent): the
// undocumented header records (an `XX` tag, or record number 000000) and
// blank records; a check digit that is not Appendix G's; a record number
// filed twice (the second is left out); column 300 filled;
// a non-street code the codebook does not list; a ZIP, state, county or
// place code that is not digits (read as blank); 259-298 filled without
// X-filled addresses (read as unused); filled fillers; unused numeric fields
// that are not digits; a segment with any coordinate blank or zero (no line).
// Address ranges are kept as trimmed raw text, as the TIGER reader keeps
// them: whether a side is a usable range is the assembly's ruling
// (dime-assemble.ts).
//
// Coordinates are integer microdegrees in the datum as filed (NAD27, or Old
// Hawaiian in Honolulu: the assembly shifts them), west negative.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export class DimeFormatError extends Error {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
  constructor(file: string, line: number, reason: string) {
    super(`${file}:${String(line)}: ${reason}`);
    this.name = "DimeFormatError";
    this.file = file;
    this.line = line;
    this.reason = reason;
  }
}

export interface DimeField {
  readonly name: string;
  /** 1-based first column, as printed. */
  readonly begin: number;
  readonly size: number;
  /** A = alphanumeric, N = numeric. */
  readonly type: "A" | "N";
  readonly page: number;
  readonly label: string;
}

export interface DimeDictionary {
  readonly source: { readonly sha256: string; readonly md5: string; readonly doi: string };
  /** The last column the dictionary defines (299). */
  readonly length: number;
  readonly fields: readonly DimeField[];
  /** NONSTCO code → meaning as printed; the blank code is keyed " ". */
  readonly nonStreetCodes: Readonly<Record<string, string>>;
  /** Appendix A: standard abbreviation → street type as printed ("AV" → "Avenue or Avenida"). */
  readonly streetTypes: Readonly<Record<string, string>>;
}

/** The record length as filed: the dictionary's 299 columns plus one, then LF. */
export const DIME_LINE = 300;

let dict: DimeDictionary | undefined;

/** The transcribed dictionary. Throws when its fields do not tile columns 1-299. */
export function dimeDictionary(): DimeDictionary {
  if (dict) return dict;
  const d = JSON.parse(
    readFileSync(join(import.meta.dir, "dictionaries", "dime-1980.json"), "utf8"),
  ) as DimeDictionary;
  let next = 1;
  for (const f of d.fields) {
    if (f.begin !== next)
      throw new Error(
        `dime-1980.json: ${f.name} begins at ${String(f.begin)}, not ${String(next)}`,
      );
    next = f.begin + f.size;
  }
  if (next - 1 !== d.length)
    throw new Error(`dime-1980.json: fields end at ${String(next - 1)}, not ${String(d.length)}`);
  return (dict = d);
}

/** Appendix G's check digit for FILECODE + RECNUM (ten digits). */
export function checkDigit(digits: string): number {
  let total = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  return (10 - (total % 10)) % 10;
}

/** One side's address range, trimmed raw ("" when blank). */
export interface DimeRange {
  low: string;
  high: string;
}

export interface DimeHeader {
  /** 1-based line. */
  line: number;
  /** Columns 3-16 as filed: the file code twice and the file's date, MMDDYY. */
  text: string;
}

export interface DimeRecord {
  line: number;
  /** FILECODE · 10⁷ + RECNUM · 10 + CHECKDIG: the permanent record identification number. */
  rin: number;
  fileCode: string;
  smsa: string;
  dirp: string;
  name: string;
  type: string;
  dirs: string;
  /** NONSTCO as filed (" " for a street segment). */
  nonStreet: string;
  left: DimeRange;
  right: DimeRange;
  /** The ranges were read from the expanded fields (259-298). */
  expanded: boolean;
  zipL: string;
  zipR: string;
  placeL: string;
  placeR: string;
  stateL: string;
  countyL: string;
  stateR: string;
  countyR: string;
  /** µdeg as filed, west negative; null when any coordinate is blank. */
  from: [number, number] | null;
  to: [number, number] | null;
}

export interface DimeFile {
  headers: DimeHeader[];
  records: DimeRecord[];
  /** Reason → records read past it. */
  quirks: Record<string, number>;
}

const DIGITS = /^\d+$/;
const USED = new Set([
  "STPREDIR",
  "STNAME",
  "STTYPE",
  "STSUFDIR",
  "NONSTCO",
  "LEFTADD1",
  "LEFTADD2",
  "RGTADD1",
  "RGTADD2",
  "FILECODE",
  "RECNUM",
  "CHECKDIG",
  "ZIPCOLEF",
  "ZIPCORGT",
  "SMSA",
  "PLACO1",
  "PLACO2",
  "STCOLEFT",
  "CNTCOLFT",
  "STCORGT",
  "CNTCORGT",
  "FROMLAT",
  "FROMLONG",
  "TOLAT",
  "TOLONG",
  "LEFTADD3",
  "LEFTADD4",
  "RGTADD3",
  "RGTADD4",
]);

/**
 * Reads one DIME file's text. `fileCode` is the file's GBF/DIME code (the
 * manifest's); every record must carry it. `what` names the file in errors.
 */
export function readDimeFile(text: string, fileCode: string, what: string): DimeFile {
  const d = dimeDictionary();
  const at = new Map(d.fields.map((f) => [f.name, f]));
  const quirks: Record<string, number> = {};
  const quirk = (reason: string): void => {
    quirks[reason] = (quirks[reason] ?? 0) + 1;
  };
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const headers: DimeHeader[] = [];
  const records: DimeRecord[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i] ?? "";
    const line = i + 1;
    const fail = (reason: string): never => {
      throw new DimeFormatError(what, line, reason);
    };
    if (s.length !== DIME_LINE)
      fail(`record is ${String(s.length)} characters, not ${String(DIME_LINE)}`);
    if (s.trim() === "") {
      quirk("blank record");
      continue;
    }
    if (s[DIME_LINE - 1] !== " ") quirk("column 300 filled");
    if (s.startsWith("XX")) {
      headers.push({ line, text: s.slice(2, 16) });
      quirk("XX header record (undocumented)");
      continue;
    }
    const raw = (name: string): string => {
      const f = at.get(name);
      if (!f) throw new Error(`dime-1980.json has no field ${name}`);
      return s.slice(f.begin - 1, f.begin - 1 + f.size);
    };
    const val = (name: string): string => raw(name).trim();
    /** A code field: digits of its width, or blank; anything else counted and read as blank. */
    const code = (name: string): string => {
      const v = raw(name);
      if (v.trim() === "") return "";
      if (DIGITS.test(v)) return v;
      quirk(`${name} not digits`);
      return "";
    };

    const file = raw("FILECODE");
    const recnum = raw("RECNUM");
    const check = raw("CHECKDIG");
    if (!DIGITS.test(file + recnum + check))
      fail(`record number ${JSON.stringify(file + recnum + check)} is not digits`);
    if (file !== fileCode) fail(`file code ${file}, not this file's ${fileCode}`);
    // Record number 000000 is the file's own header (it carries no segment),
    // filed with or without the XX tag.
    if (recnum === "000000") {
      headers.push({ line, text: s.slice(2, 16) });
      quirk("record number 000000 header (undocumented)");
      continue;
    }
    if (checkDigit(file + recnum) !== Number(check)) quirk("check digit not Appendix G's");
    const rin = Number(file) * 1e7 + Number(recnum) * 10 + Number(check);
    // Madison's MOCKINGBIRD LA is filed twice under one number with
    // different ranges: the first keeps the number, the second is counted.
    if (seen.has(rin)) {
      quirk("record number filed twice (the second left out)");
      continue;
    }
    seen.add(rin);

    const nonStreet = raw("NONSTCO");
    if (!Object.hasOwn(d.nonStreetCodes, nonStreet))
      quirk(`NONSTCO ${JSON.stringify(nonStreet)} (undocumented)`);

    // Coordinates: all four, or no line.
    const coord = (name: string, width: number, lo: number, hi: number): number | null => {
      const v = raw(name);
      if (v.trim() === "") return null;
      // Right-justified: zero- or blank-filled on the left ("0997445", " 875352").
      if (v.length !== width || !/^ *\d+$/.test(v))
        fail(`${name} ${JSON.stringify(v)} is not digits`);
      const deg = Number(v) / 1e4;
      // A zero is a node never digitized (spec: never drawn at 0,0).
      if (deg === 0) return 0;
      if (deg < lo || deg > hi) fail(`${name} ${v} (${String(deg)}°) is outside the country`);
      return Math.round(deg * 1e6);
    };
    const c = [
      coord("FROMLAT", 6, 17, 72),
      coord("FROMLONG", 7, 64, 180),
      coord("TOLAT", 6, 17, 72),
      coord("TOLONG", 7, 64, 180),
    ];
    const [fLat, fLon, tLat, tLon] = c;
    let from: [number, number] | null = null;
    let to: [number, number] | null = null;
    if (fLat && fLon && tLat && tLon) {
      from = [-fLon, fLat];
      to = [-tLon, tLat];
    } else if (c.some((v) => v === 0)) quirk("coordinate zero");
    else quirk(c.every((v) => v === null) ? "coordinates blank" : "coordinates partly blank");

    // Addresses: an X-filled six-character field is read from its
    // ten-character twin in 259-298 (footnote 1), field by field (Queens
    // files the left side in place and the right side expanded).
    const six = ["LEFTADD1", "LEFTADD2", "RGTADD1", "RGTADD2"];
    const ten = ["LEFTADD3", "LEFTADD4", "RGTADD3", "RGTADD4"];
    const filled = six.map((name) => /^X+$/.test(val(name)));
    const expanded = filled.includes(true);
    const [ll = "", lh = "", rl = "", rh = ""] = six.map((name, k) =>
      filled[k] ? val(ten[k] ?? "") : val(name),
    );
    if (!expanded && ten.some((n) => val(n) !== ""))
      quirk("259-298 filled without X-filled addresses");

    for (const f of d.fields) {
      if (USED.has(f.name)) continue;
      const v = raw(f.name);
      if (f.name.startsWith("FILL")) {
        if (v.trim() !== "") quirk(`${f.name} not blank`);
      } else if (f.type === "N" && v.trim() !== "" && !/^ *\d+$/.test(v))
        quirk(`${f.name} not digits`);
    }

    records.push({
      line,
      rin,
      fileCode: file,
      smsa: code("SMSA"),
      dirp: val("STPREDIR"),
      name: val("STNAME"),
      type: val("STTYPE"),
      dirs: val("STSUFDIR"),
      nonStreet,
      left: { low: ll, high: lh },
      right: { low: rl, high: rh },
      expanded,
      zipL: code("ZIPCOLEF"),
      zipR: code("ZIPCORGT"),
      placeL: code("PLACO1"),
      placeR: code("PLACO2"),
      stateL: code("STCOLEFT"),
      countyL: code("CNTCOLFT"),
      stateR: code("STCORGT"),
      countyR: code("CNTCORGT"),
      from,
      to,
    });
  }
  return { headers, records, quirks };
}
