// scripts/atlas/businesses/abi.ts — the reader for American Business
// Information's Yellow Pages USA discs (spec
// docs/superpowers/specs/2026-11-22-atlas-phonebook-sources.md). Both are
// business-only directories, so there is no residential flag to honour; the
// only way in is still this reader, and a record it cannot decode exactly
// is counted as malformed and never echoed.
//
// Everything below was read out of the disc's own engine, ENGSVR.DLL
// (decompiled with r2ghidra), and its database definition file (the `.dbd`
// inside `_SETUP.1`):
//
//   - The `.dbd` names the physical files (D, E, I and, on the 1998 disc, H,
//     which the installer copies to the hard disk) and the byte ranges of
//     the logical files: Word, City and Sic (each a u32 offset table, then
//     strings whose last byte has its high bit set) and the data.
//   - Data pages are 2,048 bytes: u32 id of the page's first record, u16
//     header length h, then h - 6 record lengths; the last record runs to
//     the end of the page, padded with 0xFF. Record ids run 0, 1, 2, … across
//     the pages, and the data index's keys are exactly the pages' first ids.
//   - Integers are LEB128 (the engine's FUN 0x040092a0); word lists are
//     LEB128 word ids into the Word table; a phone is a 24-bit integer.
//
// Two record layouts, one per engine build:
//   abi98 (AY32738B, Yellow Pages USA 1998, ENGSVR 0x400419f):
//     2 bytes (three small counters, unused), city id, a byte of word counts
//     (company 0-7, street 0-7, house 0-1, unit 0-1), those word lists,
//     phone (u24), fax (LEB128), then SIC entries: SIC id, flags (more 0x80,
//     franchise codes follow 0x100), franchise bytes.
//   abi99 (YPPAN98, Yellow Pages USA 1999, ENGSVR 0x400134d):
//     city id, SIC entries (SIC id, a flag byte: more 0x80, franchise 0x40,
//     contact block 0x10), a byte of word counts (company, street, house,
//     unit), an optional contact byte, the word lists, the contact's last
//     and first names, ZIP+4 (LEB128), a flag byte, phone (u24), fax and
//     toll-free numbers (u24, when flagged). The engine reads a year byte
//     and coordinates for every other database; on this disc no record has
//     them (every record is consumed exactly without).
//   A listing with no company words is named by its contact ("JOHN SMITH"),
//   as the engine itself names it; otherwise the contact is not read out.
//
// Headless; reads the ISO with sdk's ISO 9660 parser.

import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";
import { extractIsZ } from "./installshield.ts";
import { type Listing, type ListingYear, type ReadCounts } from "./read.ts";

export type AbiLayout = "abi98" | "abi99" | "health97" | "fax97";

export interface AbiDisc {
  year: ListingYear;
  /** The disc image, relative to the Phonebooks share. */
  iso: string;
  layout: AbiLayout;
  /** The `.dbd` inside `_SETUP.1`. */
  dbd: string;
}

const PAGE = 2048;

/** A parsed `.dbd`: physical file paths by letter, logical ranges by name. */
export interface Dbd {
  physical: Record<string, string>;
  logical: Record<string, { file: string; start: number; end: number }>;
  data: { file: string; start: number };
  index: { file: string; start: number; end: number };
}

/** Reads the parts of a `.dbd` the reader needs. Throws on anything missing. */
export function parseDbd(text: string, layout?: AbiLayout): Dbd {
  const sections: Record<string, Record<string, string>> = {};
  let cur: Record<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";")) continue;
    const m = /^\[(.+)\]$/.exec(line);
    if (m) {
      cur = sections[m[1] ?? ""] = {};
      continue;
    }
    const eq = line.indexOf("=");
    if (cur && eq > 0) cur[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  const need = (sec: string, key: string): string => {
    const v = sections[sec]?.[key];
    if (v === undefined) throw new Error(`.dbd lacks [${sec}] ${key}`);
    return v;
  };
  const parts = (v: string) => v.split(",").map((s) => s.trim());
  const physical: Record<string, string> = {};
  for (const [k, v] of Object.entries(sections["Physical Files"] ?? {})) {
    if (k.length === 1)
      physical[k] = (parts(v)[0] ?? "").replace(/^[?*.]:?\\/, "").replace(/\\/g, "/");
  }
  const logical: Dbd["logical"] = {};
  for (const name of layout === "fax97" ? ["Word", "City"] : ["Word", "City", "Sic"]) {
    const [file, , start, end] = parts(need("Logical Files", name));
    logical[name] = { file: file ?? "", start: Number(start), end: Number(end) };
  }
  const [dfile, dstart, split] = parts(need("Data", "Data"));
  const [ifile, istart, iend] =
    layout === "fax97" ? [dfile, dstart, split] : parts(need("Data", "Index"));
  return {
    physical,
    logical,
    data: { file: dfile ?? "", start: Number(layout === "fax97" ? split : dstart) },
    index: { file: ifile ?? "", start: Number(istart), end: Number(iend) },
  };
}

/** A logical file's string table: entry i's text. */
export class StringTable {
  private readonly offs: Uint32Array;
  constructor(
    private readonly buf: Uint8Array,
    start: number,
    private readonly base: number,
  ) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let n = 0;
    let prev = -1;
    for (;;) {
      const at = start + 4 * n;
      if (at + 4 > base) break;
      const v = dv.getUint32(at, true);
      if (v === 0xffffffff || v < prev) break;
      prev = v;
      n++;
    }
    this.offs = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.offs[i] = dv.getUint32(start + 4 * i, true);
  }
  get size(): number {
    return this.offs.length;
  }
  /** Entry i, or null when i is out of the table. */
  get(i: number): string | null {
    const o = this.offs[i];
    if (o === undefined) return null;
    let s = "";
    for (let j = this.base + o; j < this.buf.length; j++) {
      const c = this.buf[j] ?? 0;
      s += String.fromCharCode(c & 0x7f);
      if (c & 0x80) return s;
    }
    return null;
  }
}

/** A record's fields, as the engine's decoder leaves them. */
export interface AbiRecord {
  city: number;
  company: number[];
  street: number[];
  house: number[];
  unit: number[];
  contactLast: number[];
  contactFirst: number[] | string;
  zip4: number;
  phone: number;
  fax?: number;
  sics: number[];
}

class Cursor {
  i = 0;
  constructor(readonly b: Uint8Array) {}
  u8(): number {
    const v = this.b[this.i++];
    if (v === undefined) throw new RangeError("record ran out");
    return v;
  }
  leb(): number {
    let v = 0;
    let m = 1;
    for (;;) {
      const c = this.u8();
      v += (c & 0x7f) * m;
      m *= 128;
      if (!(c & 0x80)) return v;
    }
  }
  u24(): number {
    return this.u8() | (this.u8() << 8) | (this.u8() << 16);
  }
  words(n: number): number[] {
    const out: number[] = [];
    for (let k = 0; k < n; k++) out.push(this.leb());
    return out;
  }
}

/** Reads the franchise bytes of one SIC entry (at most six, each with a "more" bit). */
function franchises(c: Cursor, more: boolean): void {
  for (let k = 0; k < 6 && more; k++) more = (c.u8() & 0x80) !== 0;
}

/**
 * Decodes one record, or throws. `last` says whether 0xFF page padding may
 * follow it; any other leftover byte is a failure.
 */
export function decodeRecord(layout: AbiLayout, b: Uint8Array, last: boolean): AbiRecord {
  const c = new Cursor(b);
  const r: AbiRecord = {
    city: 0,
    company: [],
    street: [],
    house: [],
    unit: [],
    contactLast: [],
    contactFirst: [],
    zip4: 0,
    phone: 0,
    sics: [],
  };
  if (layout === "health97" || layout === "fax97") {
    r.city = c.leb();
    const n = c.u8();
    r.company = c.words(n & 15);
    r.street = c.words(n >> 4);
    if (layout === "fax97") {
      // Canadian postal code (empty for US records).
      while (c.u8() !== 0) {}
    }
    r.phone = c.u24();
    r.fax = c.leb();
    if (layout === "health97") {
      let flags: number;
      do {
        r.sics.push(c.leb());
        flags = c.leb();
        if (flags & 0x100) {
          while (c.u8() & 0x80) {}
        }
      } while (flags & 0x80);
    }
  } else if (layout === "abi98") {
    c.u8();
    c.u8();
    r.city = c.leb();
    const n = c.u8();
    r.company = c.words(n & 7);
    r.street = c.words((n >> 3) & 7);
    r.house = c.words((n >> 6) & 1);
    r.unit = c.words((n >> 7) & 1);
    r.phone = c.u24();
    c.leb(); // fax
    for (let more = true; more; ) {
      r.sics.push(c.leb());
      const f = c.leb();
      more = (f & 0x80) !== 0;
      franchises(c, (f & 0x100) !== 0);
    }
  } else {
    r.city = c.leb();
    let contact = false;
    for (let more = true; more; ) {
      r.sics.push(c.leb());
      const f = c.u8();
      contact = (f & 0x10) !== 0;
      more = (f & 0x80) !== 0;
      franchises(c, (f & 0x40) !== 0);
    }
    const n = c.u8();
    const nCompany = n & 7;
    let nLast = 0;
    let nFirst = 0;
    let initial = -1;
    if (contact) {
      const k = c.u8();
      if (nCompany === 0) nFirst = k & 0x1f;
      else initial = k & 0x1f;
      nLast = (k >> 6) & 3;
    }
    r.company = c.words(nCompany);
    r.street = c.words((n >> 3) & 7);
    r.house = c.words((n >> 6) & 1);
    r.unit = c.words((n >> 7) & 1);
    if (contact) {
      r.contactLast = c.words(nLast);
      r.contactFirst = initial >= 0 ? String.fromCharCode(initial + 0x41) : c.words(nFirst);
    }
    r.zip4 = c.leb();
    const f = c.u8();
    r.phone = c.u24();
    if ((f >> 5) & 1) c.u24(); // fax
    if ((f >> 6) & 1) c.u24(); // toll-free
  }
  for (let j = c.i; j < b.length; j++) {
    if (!last || b[j] !== 0xff) throw new Error("bytes left over");
  }
  return r;
}

/** Each record of the data pages: [id, bytes, last on its page]. Throws on a broken page. */
export function* dataRecords(
  d: Uint8Array,
  start: number,
  variableLengths = false,
): Generator<[number, Uint8Array, boolean]> {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let expect = 0;
  for (let p = start; p + PAGE <= d.length; p += PAGE) {
    const first = dv.getUint32(p, true);
    const h = dv.getUint16(p + 4, true);
    if (first !== expect || h < 6 || h > PAGE)
      throw new Error(`data page at ${String(p)} is out of order`);
    let o = p + h;
    const header = new Cursor(d.subarray(p + 6, o));
    while (header.i < header.b.length) {
      const len = variableLengths ? header.leb() : header.u8();
      if (o + len > p + PAGE) throw new Error(`data page at ${String(p)} overflows`);
      yield [expect++, d.subarray(o, o + len), false];
      o += len;
    }
    yield [expect++, d.subarray(o, p + PAGE), true];
  }
}

/** The data index's record-number keys (8 ASCII digits) — the first id of every data page. */
export function indexKeys(buf: Uint8Array, start: number, end: number): Set<number> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const keys = new Set<number>();
  for (let p = start; p + PAGE <= end; p += PAGE) {
    const n = dv.getUint16(p + 4, true);
    if (n === 0 || 8 + 2 * (n + 1) > PAGE) continue;
    for (let i = 0; i < n; i++) {
      const a = dv.getUint16(p + 8 + 2 * i, true);
      const b = dv.getUint16(p + 10 + 2 * i, true);
      if (b - a < 16 || b > PAGE) continue;
      let k = "";
      for (let j = 0; j < 8; j++) k += String.fromCharCode(buf[p + a + j] ?? 0);
      if (/^\d{8}$/.test(k)) keys.add(Number(k));
    }
  }
  return keys;
}

/** A City entry's state, area code, ZIP and place name, by layout. */
export function parseCity(
  layout: AbiLayout,
  s: string,
): { st: string; ac: string; zip: string; city: string } | null {
  if (layout === "health97" || layout === "fax97") {
    const match = /^[A-Z]{2}\d{3}.{19}\d{5}$/.test(s);
    return match
      ? { st: s.slice(0, 2), ac: s.slice(2, 5), city: s.slice(8, 24).trim(), zip: s.slice(24) }
      : null;
  }
  if (layout === "abi98") {
    // ST AC(3) county(3) PLACE~ZIP(5) coordinates
    const m = /^([A-Z]{2})(\d{3})\d{3}([^~]*)~(\d{5})/.exec(s);
    return m
      ? { st: m[1] ?? "", ac: m[2] ?? "", city: (m[3] ?? "").trim(), zip: m[4] ?? "" }
      : null;
  }
  // ST AC(3) county(3) ZIP(5) lat(9) lon(9) county name(17) place(30) [MSA]
  const m = /^([A-Z]{2})(\d{3})\d{3}(\d{5})\d{18}.{17}(.{1,30})/.exec(s);
  return m ? { st: m[1] ?? "", ac: m[2] ?? "", zip: m[3] ?? "", city: (m[4] ?? "").trim() } : null;
}

function findFile(root: IsoNode, path: string): IsoNode | null {
  let node: IsoNode = root;
  for (const part of path.split("/").filter(Boolean)) {
    const next = node.children?.find((c) => c.name.toLowerCase() === part.toLowerCase());
    if (!next) return null;
    node = next;
  }
  return node;
}

/** What one disc's read saw, beyond the shared counts. */
export interface AbiReport {
  records: number;
  indexKeys: number;
  dataPages: number;
  /** Malformed records by what failed: the record's bytes, its city, a word, a SIC, or an empty name. */
  malformed: Record<"decode" | "city" | "word" | "sic" | "name", number>;
}

/**
 * Reads every business listing on an ABI disc. `emit` gets each kept
 * listing; `counts` counts rows, kept listings and malformed records. The
 * page gates (ids in order, pages that hold together, index keys equal to
 * the pages' first ids) throw: a disc that fails them is not read at all.
 */
export async function readAbiDisc(
  disc: AbiDisc,
  root: string,
  counts: ReadCounts,
  emit: (l: Listing) => void,
): Promise<AbiReport> {
  const img = Bun.file(`${root}/${disc.iso}`);
  const iso = await parseIso(img);
  const read = async (path: string): Promise<Uint8Array> => {
    const n = findFile(iso.root, path);
    if (!n || n.isDir) throw new Error(`${disc.iso}: no ${path}`);
    return new Uint8Array(await img.slice(n.lba * PAGE, n.lba * PAGE + n.size).arrayBuffer());
  };
  const subset = disc.layout === "health97" || disc.layout === "fax97";
  const setup = await read(subset ? "SETUP.Z" : "_SETUP.1");
  const dbd = parseDbd(new TextDecoder("latin1").decode(extractIsZ(setup, disc.dbd)), disc.layout);
  const files: Record<string, Uint8Array> = {};
  const file = async (letter: string): Promise<Uint8Array> => {
    const have = files[letter];
    if (have) return have;
    const path = dbd.physical[letter];
    if (!path) throw new Error(`.dbd has no file ${letter}`);
    // The H file is the installer's: it lives in _SETUP.1, not on the disc.
    const bytes =
      letter === "H" ? extractIsZ(setup, path.split("/").pop() ?? path) : await read(path);
    files[letter] = bytes;
    return bytes;
  };
  const table = async (name: string): Promise<StringTable> => {
    const l = dbd.logical[name];
    if (!l) throw new Error(`.dbd has no ${name}`);
    return new StringTable(await file(l.file), l.start, l.end);
  };
  const words = await table("Word");
  const cities = await table("City");
  const sics = disc.layout === "fax97" ? null : await table("Sic");
  const data = await file(dbd.data.file);
  const index = await file(dbd.index.file);
  const keys = indexKeys(index, dbd.index.start, dbd.index.end);

  // The index gate: every page's first id is a key, and nothing else is.
  const firsts = new Set<number>();
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let p = dbd.data.start; p + PAGE <= data.length; p += PAGE)
    firsts.add(dv.getUint32(p, true));
  if (firsts.size !== keys.size || [...firsts].some((k) => !keys.has(k))) {
    throw new Error(`${disc.iso}: the data index does not match the data pages`);
  }

  const text = (ids: number[]): string | null => {
    const out: string[] = [];
    for (const id of ids) {
      const w = words.get(id);
      if (w === null) return null;
      out.push(w);
    }
    return out.join(" ");
  };
  let records = 0;
  let pages = 0;
  const bad: AbiReport["malformed"] = { decode: 0, city: 0, word: 0, sic: 0, name: 0 };
  for (const [id, bytes, last] of dataRecords(data, dbd.data.start, subset)) {
    if (last) pages++;
    records = id + 1;
    counts.rows++;
    let r: AbiRecord;
    try {
      r = decodeRecord(disc.layout, bytes, last);
    } catch {
      counts.malformed++;
      bad.decode++;
      continue;
    }
    const cityText = cities.get(r.city);
    const place = cityText === null ? null : parseCity(disc.layout, cityText);
    let name = text(r.company);
    if (name === "" && typeof r.contactFirst !== "string") {
      const first = text(r.contactFirst);
      const lastName = text(r.contactLast);
      name =
        first === null || lastName === null ? null : [first, lastName].filter(Boolean).join(" ");
    }
    const street = text(r.street);
    const house = text(r.house);
    const unit = text(r.unit);
    const codes: string[] = [];
    let sicOk = true;
    for (const s of r.sics) {
      const e = sics?.get(s) ?? null;
      if (e === null || !/^\d{6}/.test(e)) sicOk = false;
      else codes.push(e.slice(0, 6));
    }
    const why = !place
      ? "city"
      : name === null || street === null || house === null || unit === null
        ? "word"
        : !sicOk
          ? "sic"
          : !name
            ? "name"
            : null;
    if (why || !place || name === null || street === null || house === null || unit === null) {
      bad[why ?? "word"]++;
      counts.malformed++;
      continue;
    }
    const line = [house, street].filter(Boolean).join(" ") + (unit ? ` # ${unit}` : "");
    counts.business++;
    counts.byState[place.st] = (counts.byState[place.st] ?? 0) + 1;
    emit({
      year: disc.year,
      ...(r.fax && r.fax <= 9999999 ? { fax: place.ac + String(r.fax).padStart(7, "0") } : {}),
      name,
      street: line,
      city: place.city,
      st: place.st,
      zip: place.zip,
      zip4: r.zip4 > 0 && r.zip4 <= 9999 ? String(r.zip4).padStart(4, "0") : "",
      phone: r.phone > 0 ? place.ac + String(r.phone).padStart(7, "0") : "",
      sic: [...new Set(codes)],
      since: "",
    });
  }
  return { records, indexKeys: keys.size, dataPages: pages, malformed: bad };
}
