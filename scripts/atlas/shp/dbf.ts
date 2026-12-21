// Strict dBase III reader for the shapefile attribute tables the history disc
// (and, in phase 3, shapefile TIGER) read. Anything it does not understand
// fails the build with the source named: an unknown version byte, a record
// count that disagrees with the body, a deleted record, a field type outside
// C N F D L, or a cell that does not parse. Every cell is checked when the
// table is read, so a bad file stops the build there, not at some later row.
// Records are numbered from 1 in messages, as the .shp's records are, so row i
// of this table (0-based, as row(i) takes it) is "record i+1" in both readers.
//
// Scale: the whole file is one Uint8Array and every row is walked up front.
// That fits every input this reader is for (the history sources; TIGER
// 2007+ shapefiles, which ship per county as tl_YYYY_ssccc_edges), and no
// single national file exists. It is not a streaming reader.

export type DbfType = "C" | "N" | "F" | "D" | "L";
export interface DbfField {
  name: string;
  type: DbfType;
  length: number;
  decimals: number;
}
/** C → trimmed string; N/F → number, or null when blank; D → YYYYMMDD number or null; L → boolean or null. */
export type DbfValue = string | number | boolean | null;
export type DbfEncoding = "latin1" | "iso-8859-2" | "utf-8" | "windows-1252";
export interface DbfTable {
  readonly fields: readonly DbfField[];
  readonly count: number;
  row(i: number): Readonly<Record<string, DbfValue>>;
}

function must<T>(v: T | undefined): T {
  if (v === undefined) throw new Error("dbf: internal index out of range");
  return v;
}

const FIELD_TYPES: readonly string[] = ["C", "N", "F", "D", "L"];
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** The .cpg values seen in the sources; none (or Latin-1) decodes as Latin-1. */
export function encodingFromCpg(cpg: string | null, what: string): DbfEncoding {
  if (cpg === null) return "latin1";
  const v = cpg.trim().toUpperCase();
  if (v === "UTF-8" || v === "UTF8") return "utf-8";
  if (v === "ANSI 1252" || v === "1252" || v === "CP1252" || v === "WINDOWS-1252")
    return "windows-1252";
  if (v === "ISO-8859-2") return "iso-8859-2";
  if (v === "ISO-8859-1" || v === "LATIN1") return "latin1";
  throw new Error(`${what}: unsupported .cpg ${JSON.stringify(cpg.trim())}`);
}

export function readDbf(
  bytes: Uint8Array,
  opts: { encoding: DbfEncoding; what: string },
): DbfTable {
  const { what } = opts;
  if (bytes.length < 33) throw new Error(`${what}: dbf truncated (${String(bytes.length)} bytes)`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[0] ?? 0;
  if (version !== 0x03)
    throw new Error(`${what}: dbf version byte 0x${version.toString(16)}, expected 0x03`);
  const count = dv.getUint32(4, true);
  const headerLength = dv.getUint16(8, true);
  const recordLength = dv.getUint16(10, true);
  if (headerLength < 33 || headerLength > bytes.length)
    throw new Error(
      `${what}: dbf header length ${String(headerLength)} invalid for ${String(bytes.length)} bytes`,
    );

  const fields: DbfField[] = [];
  const offsets: number[] = [];
  let at = 32;
  let rec = 1; // the deleted flag
  while (at < headerLength && bytes[at] !== 0x0d) {
    if (at + 32 > headerLength) throw new Error(`${what}: dbf field descriptor truncated`);
    let end = at;
    while (end < at + 11 && bytes[end] !== 0) end++;
    const name = new TextDecoder("latin1").decode(bytes.subarray(at, end));
    const type = String.fromCharCode(bytes[at + 11] ?? 0);
    if (!FIELD_TYPES.includes(type)) throw new Error(`${what}: field type ${type} (${name})`);
    const length = bytes[at + 16] ?? 0;
    fields.push({ name, type: type as DbfType, length, decimals: bytes[at + 17] ?? 0 });
    offsets.push(rec);
    rec += length;
    at += 32;
  }
  if (at + 1 !== headerLength || bytes[at] !== 0x0d)
    throw new Error(
      `${what}: dbf header has no field terminator at byte ${String(headerLength - 1)}`,
    );
  if (rec !== recordLength)
    throw new Error(
      `${what}: dbf fields total ${String(rec)} bytes, record length says ${String(recordLength)}`,
    );

  let body = bytes.length - headerLength;
  if (body > 0 && bytes[bytes.length - 1] === 0x1a) body--;
  if (count * recordLength !== body)
    throw new Error(
      `${what}: dbf record count ${String(count)} × ${String(recordLength)} ≠ body length ${String(body)}`,
    );

  const decoder = new TextDecoder(opts.encoding, { fatal: opts.encoding === "utf-8" });
  const raw = (i: number, f: number): string => {
    const start = headerLength + i * recordLength + must(offsets[f]);
    try {
      return decoder.decode(bytes.subarray(start, start + must(fields[f]).length));
    } catch {
      throw new Error(
        `${what}: record ${String(i + 1)} field ${must(fields[f]).name} not valid ${opts.encoding}`,
      );
    }
  };
  const value = (i: number, f: number): DbfValue => {
    const field = must(fields[f]);
    const text = raw(i, f);
    const t = text.trim();
    switch (field.type) {
      case "C":
        return text.replaceAll("\u0000", "").trim();
      case "N":
      case "F": {
        // ESRI / Shapelib writes all-asterisk or all-NUL numeric cells for NULL values.
        const n = text.replaceAll("\u0000", "").trim();
        if (n === "" || /^\*+$/.test(n)) return null;
        if (!NUMBER.test(n))
          throw new Error(
            `${what}: record ${String(i + 1)} field ${field.name} not numeric (${JSON.stringify(n)})`,
          );
        return Number(n);
      }
      case "D": {
        if (t === "" || /^0+$/.test(t)) return null;
        if (!/^\d{8}$/.test(t))
          throw new Error(
            `${what}: record ${String(i + 1)} field ${field.name} not a date (${JSON.stringify(t)})`,
          );
        return Number(t);
      }
      case "L": {
        if (t === "" || t === "?") return null;
        if ("TtYy".includes(t)) return true;
        if ("FfNn".includes(t)) return false;
        throw new Error(
          `${what}: record ${String(i + 1)} field ${field.name} not logical (${JSON.stringify(t)})`,
        );
      }
    }
  };

  // Eager checks: deleted flags first, then every cell of every field.
  for (let i = 0; i < count; i++) {
    if (bytes[headerLength + i * recordLength] === 0x2a)
      throw new Error(`${what}: deleted record ${String(i + 1)}`);
    if (bytes[headerLength + i * recordLength] !== 0x20)
      throw new Error(
        `${what}: record ${String(i + 1)} has flag byte 0x${(bytes[headerLength + i * recordLength] ?? 0).toString(16)}`,
      );
  }
  for (let i = 0; i < count; i++) for (let k = 0; k < fields.length; k++) value(i, k);

  return {
    fields,
    count,
    row(i: number) {
      if (!Number.isInteger(i) || i < 0 || i >= count)
        throw new Error(`${what}: row ${String(i)} out of range (${String(count)})`);
      const out: Record<string, DbfValue> = {};
      for (let f = 0; f < fields.length; f++) out[must(fields[f]).name] = value(i, f);
      return out;
    },
  };
}

export function assertFields(t: DbfTable, need: readonly string[], what: string): void {
  const have = new Set(t.fields.map((f) => f.name));
  for (const n of need) if (!have.has(n)) throw new Error(`${what}: missing field ${n}`);
}
