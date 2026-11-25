// scripts/atlas/businesses/ninedigit.ts — the reader for PhoneDisc 1997's
// "9-DIGIT ZIP CODE Directory" disc (American Business Information's
// Mailer's+4 engine, MP4-16.DLL), spec
// docs/superpowers/specs/2026-11-22-atlas-phonebook-sources.md. The disc is
// the USPS ZIP+4 file of 1996: every ZIP+4 with the address range it covers.
// It holds no listings of anyone, only ranges, street names and, for firm
// records, the firm's name, which this reader does not keep.
//
// Read out of MP4-16.DLL (its third segment, disassembled with its NE
// relocations resolved) and checked against ZIP.EXE itself, run in the
// wine-assembly runner: every range it listed for eight Middlefield, CT
// streets (Algonquin, Bittersweet, Burt, Cherry Hill, Chipeway, Hubbard,
// Kickapoo, Laurel Brook) and Middle Haddam's PO boxes, the ZIP+4 it gave
// 245 DeKoven Drive, Middletown, and the predirections of Middletown's Main
// Streets (none, N, S, E) are what this reader decodes. The diagonal
// directions were read off D.C.'s quadrants in Pro CD 1996's listings.
//
//   - MP4.DAT starts with 100,000 26-byte ZIP records, ZIP n at n × 26:
//     u16, u16, u16, u16, u16, then u32 offset into NATIONAL.STR and u32
//     offset into NATIONAL.DAT (both 0: no ZIP). Neighbouring ZIPs may share
//     one block (06459 is in 06457's); a record's own ZIP is in the stream.
//   - A NATIONAL.STR block: 37 u32 first-letter offsets, then the street
//     names, each high-bit terminated and followed by its id (low 7 bits,
//     then the next 8 bits, little-endian), then one u32 per street plus
//     one: where each street's records start in the DAT block. After that a
//     length byte and the block's default record.
//   - A NATIONAL.DAT block is each street's records in turn, front to back.
//     Every street starts from the default record. A record starts with a
//     byte with the high bit set and runs to the next such byte; each byte is
//     an operation on the running record, its group in bits 4–6:
//       0x00  sub (low nybble): 0 byte (end); 1 u32 ZIP; 2 byte suffix code;
//             3 byte unit designator; 4 firm name (≤ 41, high-bit ended);
//             5 clear firm; 6 carrier string (≤ 7); 7 u16; 8 byte; 9 two
//             bytes and a string (≤ 30); 10 u16 carrier route; 11 byte:
//             predirection (high nybble), postdirection (low); 12 string
//             (≤ 7); 13 nothing.
//       0x10  one more byte (carrier route).
//       0x20  record type = low nybble: 0 firm, 1 general delivery,
//             2 highrise, 4 PO box, 5 rural route, 6 street, 7 alias.
//       0x30  primary parity = bits 2–3 (4 even, 8 odd, 12 both, 0 none,
//             which clears the range); secondary parity = bits 0–1.
//       0x40  the primary range, 0x50 the secondary (unit) range: size in
//             bits 2–3 (0 a front-coded string, 4 i8, 8 i16, 12 i32), what
//             in bits 0–1 (0 low += v, 1 high = low + v, 2 both = low + v).
//       0x60  u16: ZIP+4 low (0), high (1) or both (2).
//       0x70  u8 v, negated when bit 3 is set; bits 0–2: 0 ZIP+4 low += v,
//             1 high = low + v, 2 both += v, 3 range low += v, 4 range both,
//             5 unit low += v, 6 unit both, 7 ZIP += v.
//     A string operand is a byte (keep = high nybble characters of the
//     current low, then at most low nybble new ones, high-bit ended).
//
// Headless; reads the ISO with sdk's ISO 9660 parser, a slice at a time.
import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";

/** One ZIP+4's address range. */
export interface ZipPlus4Range {
  zip: string;
  /** The ZIP+4 add-on codes the range covers (equal for a street range). */
  plus4lo: number;
  plus4hi: number;
  /** 0 firm, 1 general delivery, 2 highrise, 4 PO box, 5 rural route, 6 street, 7 alias. */
  type: number;
  predir: string;
  name: string;
  suffix: string;
  postdir: string;
  /** The primary range, numeric (a range with letters is left out). */
  lo: number;
  hi: number;
  parity: "odd" | "even" | "both";
}

/** Direction codes, as measured against Pro CD 1996 (D.C.'s quadrants decide the diagonals). */
export const DIRECTIONS = ["", "N", "S", "E", "W", "NW", "NE", "SW", "SE"] as const;

/** The running record of a DAT block: every field an operation can set. */
export interface Running {
  lo: number | string;
  hi: number | string;
  slo: number | string;
  shi: number | string;
  par: number;
  spar: number;
  p4lo: number;
  p4hi: number;
  type: number;
  suffix: number;
  pre: number;
  post: number;
  zip: number;
  end: boolean;
}

const fresh = (): Running => ({
  lo: 0,
  hi: 0,
  slo: 0,
  shi: 0,
  par: 0,
  spar: 0,
  p4lo: 0,
  p4hi: 0,
  type: 0,
  suffix: 0,
  pre: 0,
  post: 0,
  zip: 0,
  end: false,
});

class Cursor {
  constructor(
    readonly b: Uint8Array,
    public i: number,
  ) {}
  u8(): number {
    const v = this.b[this.i];
    if (v === undefined) throw new Error("ninedigit: a record runs past its block");
    this.i++;
    return v;
  }
  i8(): number {
    const v = this.u8();
    return v > 127 ? v - 256 : v;
  }
  u16(): number {
    return this.u8() | (this.u8() << 8);
  }
  i16(): number {
    const v = this.u16();
    return v > 32767 ? v - 65536 : v;
  }
  i32(): number {
    return this.u16() | (this.u16() << 16);
  }
  /** At most `max` characters, the last with its high bit set. */
  text(max: number): string {
    let s = "";
    while (s.length < max) {
      const c = this.u8();
      s += String.fromCharCode(c & 0x7f);
      if (c & 0x80) break;
    }
    return s;
  }
}

const num = (v: number | string): number => (typeof v === "number" ? v : 0);

/** Applies one operation at the cursor to the running record. */
function operate(c: Cursor, r: Running): void {
  const op = c.u8();
  const group = op & 0x70;
  const sub = op & 0x0f;
  if (group === 0x00) {
    if (sub === 0) {
      c.u8();
      r.end = true;
    } else if (sub === 1) r.zip = c.i32();
    else if (sub === 2) r.suffix = c.u8();
    else if (sub === 3 || sub === 8) c.u8();
    else if (sub === 4) c.text(0x29);
    else if (sub === 6 || sub === 12) c.text(7);
    else if (sub === 7 || sub === 10) c.u16();
    else if (sub === 9) {
      c.u16();
      c.text(0x1e);
    } else if (sub === 11) {
      const d = c.u8();
      r.pre = d >> 4;
      r.post = d & 15;
    }
    // 5 clears the firm name and 13 to 15 do nothing: no operand.
  } else if (group === 0x10) c.u8();
  else if (group === 0x20) r.type = op & 15;
  else if (group === 0x30) {
    r.par = op & 0x0c;
    r.spar = op & 3;
    if (!r.par) r.lo = r.hi = 0;
    if (!r.spar) r.slo = r.shi = 0;
  } else if (group === 0x40 || group === 0x50) {
    const size = op & 0x0c;
    const what = op & 3;
    const unit = group === 0x50;
    const lo = unit ? r.slo : r.lo;
    let nlo: number | string = lo;
    let nhi: number | string = unit ? r.shi : r.hi;
    if (size === 0) {
      const b = c.u8();
      const keep = b >> 4;
      const max = Math.min((unit ? 9 : 11) - 1 - keep, b & 15);
      const v = (typeof lo === "string" ? lo : "").slice(0, keep) + (max > 0 ? c.text(max) : "");
      if (what === 0) nlo = v;
      else if (what === 1) nhi = v;
      else nlo = nhi = v;
    } else {
      const v = size === 4 ? c.i8() : size === 8 ? c.i16() : c.i32();
      if (what === 0) nlo = num(lo) + v;
      else if (what === 1) nhi = num(lo) + v;
      else nlo = nhi = num(lo) + v;
    }
    if (unit) {
      r.slo = nlo;
      r.shi = nhi;
    } else {
      r.lo = nlo;
      r.hi = nhi;
    }
  } else if (group === 0x60) {
    const v = c.u16();
    if ((sub & 3) === 0) r.p4lo = v;
    else if ((sub & 3) === 1) r.p4hi = v;
    else r.p4lo = r.p4hi = v;
  } else {
    let v = c.u8();
    if (op & 8) v = -v;
    switch (op & 7) {
      case 0:
        r.p4lo += v;
        break;
      case 1:
        r.p4hi = r.p4lo + v;
        break;
      case 2:
        r.p4lo += v;
        r.p4hi = r.p4lo;
        break;
      case 3:
        r.lo = num(r.lo) + v;
        break;
      case 4:
        r.lo = r.hi = num(r.lo) + v;
        break;
      case 5:
        r.slo = num(r.slo) + v;
        break;
      case 6:
        r.slo = r.shi = num(r.slo) + v;
        break;
      default:
        r.zip += v;
    }
  }
}

/** The records of bytes [start, end) from `from` (one street, or the default record). */
export function decodeRecords(b: Uint8Array, start: number, end: number, from: Running): Running[] {
  const r = { ...from, end: false };
  const out: Running[] = [];
  const c = new Cursor(b, start);
  while (c.i < end) {
    if (!((b[c.i] ?? 0) & 0x80)) throw new Error("ninedigit: a record does not start a record");
    operate(c, r);
    while (c.i < end && !r.end && !((b[c.i] ?? 0) & 0x80)) operate(c, r);
    out.push({ ...r });
    if (r.end) break;
  }
  if (c.i > end) throw new Error("ninedigit: a record runs past its street");
  return out;
}

/** A NATIONAL.STR block: street names by id, each street's DAT offsets, the default record. */
export function readStreetBlock(sb: Uint8Array): {
  names: Map<number, string>;
  offsets: number[];
  defaults: Running;
} {
  const names = new Map<number, string>();
  let i = 37 * 4;
  const dv = new DataView(sb.buffer, sb.byteOffset, sb.byteLength);
  // A street with no name (a few blocks, Puerto Rico's among them) sorts
  // first and is its id alone, 00 00, before the next name.
  if (sb[i] === 0 && sb[i + 1] === 0 && (sb[i + 2] ?? 0) !== 0) {
    names.set(0, "");
    i += 2;
  }
  // The names run until the offset table, whose first u32 is 0: a name never
  // starts with a NUL byte.
  while ((sb[i] ?? 0) !== 0) {
    let s = "";
    for (;;) {
      const c = sb[i++];
      if (c === undefined) throw new Error("ninedigit: a street name runs past its block");
      s += String.fromCharCode(c & 0x7f);
      if (c & 0x80) break;
    }
    names.set((sb[i] ?? 0) | ((sb[i + 1] ?? 0) << 7), s);
    i += 2;
  }
  const offsets: number[] = [];
  for (let k = 0; k <= names.size; k++, i += 4) offsets.push(dv.getUint32(i, true));
  // A length byte, then the default record, ended by an end operation.
  const [defaults] = decodeRecords(sb, i + 1, sb.length, fresh());
  if (!defaults) throw new Error("ninedigit: a block without its default record");
  return { names, offsets, defaults: { ...defaults, end: false } };
}

/** The suffix table: code → USPS abbreviation, read out of MP4-16.DLL's data segment. */
export function readSuffixes(dll: Uint8Array): string[] {
  // Each entry is u16 code, u8 flag, then four u16 pointers into the data
  // segment (abbreviation, …, full name, …). Codes run 1 to n without gaps.
  const dv = new DataView(dll.buffer, dll.byteOffset, dll.byteLength);
  const ne = dv.getUint32(0x3c, true);
  const segtab = ne + dv.getUint16(ne + 0x22, true);
  const nseg = dv.getUint16(ne + 0x1c, true);
  const shift = dv.getUint16(ne + 0x32, true);
  const word = (p: number) => dv.getUint16(p, true);
  const str = (base: number, p: number): string => {
    let s = "";
    for (let k = base + p; k < dll.length && dll[k] !== 0; k++)
      s += String.fromCharCode(dll[k] ?? 0);
    return s;
  };
  for (let n = 0; n < nseg; n++) {
    const base = word(segtab + 8 * n) << shift;
    const len = word(segtab + 8 * n + 2);
    const out: string[] = [""];
    for (let j = base; j + 11 <= base + len && out.length < 400; j++) {
      if (word(j) !== out.length || (dll[j + 2] ?? 9) > 3) continue;
      const abbr = str(base, word(j + 3));
      const full = str(base, word(j + 7));
      if (/^[A-Z]{1,5}$/.test(abbr) && /^[A-Z][A-Z ]*$/.test(full)) out.push(abbr);
    }
    if (out.length > 100) return out;
  }
  throw new Error("ninedigit: no suffix table in MP4-16.DLL");
}

function findFile(root: IsoNode, name: string): IsoNode {
  const n = root.children?.find((c) => c.name.replace(/;1$/, "").toUpperCase() === name);
  if (!n) throw new Error(`ninedigit: ${name} is not on the disc`);
  return n;
}

/** The opened disc: ZIP records in memory, blocks read and decoded on demand. */
export class NineDigit {
  readonly #iso: Blob;
  readonly #str: IsoNode;
  readonly #dat: IsoNode;
  readonly #zips: DataView;
  readonly #suffixes: string[];
  readonly #strEnds: number[];
  readonly #datEnds: number[];
  readonly #blocks = new Map<number, Map<string, ZipPlus4Range[]>>();

  private constructor(iso: Blob, str: IsoNode, dat: IsoNode, zips: DataView, suffixes: string[]) {
    this.#iso = iso;
    this.#str = str;
    this.#dat = dat;
    this.#zips = zips;
    this.#suffixes = suffixes;
    const s = new Set<number>();
    const d = new Set<number>();
    for (let z = 0; z < 100000; z++) {
      const so = zips.getUint32(z * 26 + 10, true);
      const dO = zips.getUint32(z * 26 + 14, true);
      if (so && dO) {
        s.add(so);
        d.add(dO);
      }
    }
    this.#strEnds = [...s, str.size].sort((a, b) => a - b);
    this.#datEnds = [...d, dat.size].sort((a, b) => a - b);
  }

  static async open(iso: Blob): Promise<NineDigit> {
    const { root } = await parseIso(iso);
    const slice = async (n: IsoNode, a = 0, b = n.size) =>
      new Uint8Array(await iso.slice(n.lba * 2048 + a, n.lba * 2048 + b).arrayBuffer());
    const mp4 = await slice(findFile(root, "MP4.DAT"), 0, 100000 * 26);
    const dll = await slice(findFile(root, "MP4-16.DLL"));
    return new NineDigit(
      iso,
      findFile(root, "NATIONAL.STR"),
      findFile(root, "NATIONAL.DAT"),
      new DataView(mp4.buffer),
      readSuffixes(dll),
    );
  }

  /** Every ZIP+4 range with a numeric primary range in a ZIP, by ZIP+4. */
  async rangesOf(zip: string): Promise<Map<string, ZipPlus4Range[]>> {
    const z = Number(zip);
    if (!/^\d{5}$/.test(zip)) return new Map();
    const so = this.#zips.getUint32(z * 26 + 10, true);
    const dO = this.#zips.getUint32(z * 26 + 14, true);
    if (!so || !dO) return new Map();
    let block = this.#blocks.get(dO);
    if (!block) {
      block = await this.#decodeBlock(so, dO);
      if (this.#blocks.size > 64) this.#blocks.clear();
      this.#blocks.set(dO, block);
    }
    const out = new Map<string, ZipPlus4Range[]>();
    for (const [k, v] of block) if (k.startsWith(zip)) out.set(k.slice(5), v);
    return out;
  }

  async #decodeBlock(so: number, dO: number): Promise<Map<string, ZipPlus4Range[]>> {
    const next = (ends: number[], v: number) => ends.find((e) => e > v) ?? v;
    const read = async (n: IsoNode, a: number, b: number) =>
      new Uint8Array(await this.#iso.slice(n.lba * 2048 + a, n.lba * 2048 + b).arrayBuffer());
    const sb = await read(this.#str, so, next(this.#strEnds, so));
    const db = await read(this.#dat, dO, next(this.#datEnds, dO));
    const { names, offsets, defaults } = readStreetBlock(sb);
    const out = new Map<string, ZipPlus4Range[]>();
    for (let k = 0; k + 1 < offsets.length; k++) {
      const name = names.get(k) ?? "";
      for (const r of decodeRecords(db, offsets[k] ?? 0, offsets[k + 1] ?? 0, defaults)) {
        if (typeof r.lo !== "number" || typeof r.hi !== "number" || !r.par) continue;
        if (r.type !== 0 && r.type !== 2 && r.type !== 6) continue;
        const range: ZipPlus4Range = {
          zip: String(r.zip).padStart(5, "0"),
          plus4lo: r.p4lo,
          plus4hi: r.p4hi,
          type: r.type,
          predir: DIRECTIONS[r.pre] ?? "",
          name,
          suffix: this.#suffixes[r.suffix] ?? "",
          postdir: DIRECTIONS[r.post] ?? "",
          lo: r.lo,
          hi: r.hi,
          parity: r.par === 4 ? "even" : r.par === 8 ? "odd" : "both",
        };
        for (let p = r.p4lo; p <= r.p4hi && p - r.p4lo < 10000; p++) {
          const key = range.zip + String(p).padStart(4, "0");
          const list = out.get(key);
          if (list) list.push(range);
          else out.set(key, [range]);
        }
      }
    }
    return out;
  }
}

/** The ranges of a ZIP+4 that hold house number `n`, by their parity. */
export function rangesHolding(ranges: readonly ZipPlus4Range[], n: number): ZipPlus4Range[] {
  return ranges.filter(
    (r) =>
      r.lo <= n && n <= r.hi && (r.parity === "both" || (r.parity === "even") === (n % 2 === 0)),
  );
}
