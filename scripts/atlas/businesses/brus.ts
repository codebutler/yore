// scripts/atlas/businesses/brus.ts — the reader for infoUSA's Business Credit
// Ratings USA 2002 disc (BrUsV21, spec
// docs/superpowers/specs/2026-11-22-atlas-phonebook-sources.md). The disc is
// business-only (its StatesByType count has one column, "Businesses"); the
// only way in is still this reader, and a record it cannot decode exactly is
// counted as malformed and never echoed.
//
// Everything below was read out of the disc's own engine (ENGINER.dll and
// DATAR.dll, decompiled with r2), and checked against the viewer itself: run
// in the wine-assembly runner, its CIuRecordSpec::Set was traced to give the
// engine's decoded fields next to each record's raw nybbles, and every field
// this reader keeps matched on every traced record.
//
// The database, BrUsV21.iu, is a PackFile: a directory at 0x808 (u32 kind,
// u8 name length, name, then nine u32: [2] is the offset, [4] the size) and
// property lists (u32 type, u32 name length, name, value).
//
//   - The listings are the Name B-tree: 8 KiB blocks of front-coded nybble
//     records (low nybble first). A block's first record is
//     GetUIntCompressed + 1 nybbles; each later one is n = uint + 1 new
//     nybbles after keeping `keep` = uint of the previous record. The Name
//     Index's leaf pages (8 KiB, a 12-byte header, then u16 length, u32 =
//     records before the block in its low 24 bits, u32, separator key) give
//     every block's record count; the Name B-tree's `Records` is the total.
//   - A record is its key (the business name, CIuNybbleString with the
//     BusinessName codec), then the rest is read two ways at once: as a bit
//     stream from its first nybble (LSB first) — 24 fixed bits, then the
//     variable bit fields from bit 24 — and as a nybble stream from its last
//     nybble backwards. The engine checks that the fixed bits are exactly 24
//     and that ceil(variable bits / 4) + backward nybbles is exactly what
//     follows the key; so does this reader, on every record.
//   - Field order (CIuBTreeCodec::DeCompress with this codec's settings):
//     geography (16-bit ZIP index, a city correction, a coordinate
//     correction, the 15-bit ZIP+4), the address (a street from the
//     69,643-name street table, RR/HC/PO BOX, a literal or a numbered
//     street; house number, unit, suffix and directions), the two
//     no-solicitation bits, the business fields (credit rating, SICs as
//     14-bit SIC-table indexes with franchise codes, ad size and years in
//     the database), then the phone (raw, area code from the ZIP, or one of
//     the ZIP's exchanges).
//   - The ZIP, city, state and area-code tables are nybble-coded element
//     lists (strings, GetUIntCompressed values and range lists); the SIC
//     table is front-coded nybble records; the street table is plain
//     strings, each after a byte of default directions and a suffix byte.
//
// The string codecs' character and token tables (DATAR.dll's
// nsBusinessName, nsAlpha and nsNumeric) are in data/brus-codecs.json.
//
// Headless; reads the ISO with sdk's ISO 9660 parser.
import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";
import codecs from "./data/brus-codecs.json" with { type: "json" };
import { clean, phoneDigits, type Listing, type ListingYear, type ReadCounts } from "./read.ts";

export interface BrusDisc {
  year: ListingYear;
  /** The ISO, relative to the Phonebooks share. */
  iso: string;
  /** The PackFile on it. */
  file: string;
}

/** One nybble source: `get(i)` is nybble i. */
export type Nybbles = (i: number) => number;

/** Nybble i of a byte array, low nybble first. */
export function nybbleOf(b: Uint8Array, i: number): number {
  const c = b[i >> 1] ?? 0;
  return i & 1 ? c >> 4 : c & 15;
}

function n32(get: Nybbles, pos: number, n: number): number {
  let v = 0;
  for (let k = 0; k < n; k++) v += get(pos + k) * 16 ** k;
  return v;
}

/** CIuNybbleInt::GetUIntCompressed: [value, nybbles used]. */
export function getUInt(get: Nybbles, pos: number): [number, number] {
  const t = get(pos);
  if (t < 8) return [t, 1];
  if ((t & 0xe) === 8) return [8 + ((t & 1) | (get(pos + 1) << 1)), 2];
  if ((t & 0xe) === 10) return [0x28 + ((t & 1) | (n32(get, pos + 1, 2) << 1)), 3];
  if (t === 0xc) return [0x228 + n32(get, pos + 1, 3), 4];
  if (t === 0xd) return [0x1228 + n32(get, pos + 1, 4), 5];
  if (t === 0xe) return [0x11228 + n32(get, pos + 1, 6), 7];
  return [n32(get, pos + 1, 8), 9];
}

/** CIuNybbleInt::GetIntCompressed: the unsigned bands folded around zero. */
export function getInt(get: Nybbles, pos: number): [number, number] {
  const [u, n] = getUInt(get, pos);
  if (u >= 0x1011228) return [u - 0x808914, n];
  const bands: [number, number, number, number][] = [
    [0x11228, 0x800000, 0x808914, 0x7f76ec],
    [0x1228, 0x8000, 0x8914, 0x76ec],
    [0x228, 0x800, 0x914, 0x6ec],
    [0x28, 0x100, 0x114, 0xec],
    [8, 0x10, 0x14, 0xc],
  ];
  for (const [base, half, neg, pos2] of bands) {
    if (u >= base) {
      const d = u - base;
      return [d >= half ? d - pos2 : d - neg, n];
    }
  }
  return [u - 4, n];
}

interface CodecTables {
  type: number;
  spaceFlag: number;
  c28: string;
  c2c: string;
  c30: string;
  c34: string;
  tokens: string[][];
}

/** One CIuNybbleStringCodec: a nybble-coded string up to its 0 nybble. */
export class StringCodec {
  constructor(private readonly t: CodecTables) {}

  private tok(table: number, i: number): string {
    const v = this.t.tokens[table]?.[i];
    if (v === undefined) throw new Error("token out of range");
    return v;
  }

  private chr(s: string, i: number): string {
    const c = s[i];
    if (c === undefined || c === "\0") throw new Error("character out of range");
    return c;
  }

  /** [string, position after its terminator]. Throws past `end`. */
  read(get: Nybbles, pos: number, end: number): [string, number] {
    const t = this.t;
    let out = "";
    for (;;) {
      if (pos >= end) throw new Error("string overruns");
      const n = get(pos++);
      if (n === 0) return [out, pos];
      if (t.type === 1) {
        if ((n & 0xc) === 0xc) {
          const v = ((n & 3) << 4) | get(pos++);
          if ((v & 0x3e) === 0x3e) out += this.chr(t.c30, ((v & 1) << 4) | get(pos++));
          else out += this.chr(t.c2c, v);
        } else if (n === 0xb) {
          const v = (get(pos) << 4) | get(pos + 1);
          pos += 2;
          out += this.tok(0, v);
        } else out += this.chr(t.c28, n);
      } else if (n === 0xb) {
        const v = (get(pos) << 8) | (get(pos + 1) << 4) | get(pos + 2);
        pos += 3;
        if (t.spaceFlag) out += (v & 0x800 ? " " : "") + this.tok(2, v & 0x7ff);
        else out += this.tok(2, v & 0xfff);
      } else if (n === 0xc) out += this.chr(t.c2c, get(pos++));
      else if (n === 0xd) out += this.chr(t.c30, get(pos++));
      else if (n === 0xe) {
        const k = get(pos++);
        if (k < 0xc) out += this.chr(t.c34, k);
        else if (t.spaceFlag) out += (k & 2 ? " " : "") + this.tok(0, k & 1);
        else out += this.tok(0, k & 3);
      } else if (n === 0xf) {
        let v = (get(pos) << 4) | get(pos + 1);
        pos += 2;
        if (t.spaceFlag) {
          if (v & 0x80) out += " ";
          v &= 0x7f;
        }
        out += this.tok(1, v);
      } else out += this.chr(t.c28, n);
    }
  }
}

const C = codecs as Record<"bus" | "alpha" | "num", CodecTables>;
export const BUSINESS_NAME = new StringCodec(C.bus);
export const ALPHA = new StringCodec(C.alpha);
export const NUMERIC = new StringCodec(C.num);

/** Range lists inside a geography element: consumed, not kept. */
function skipRanges(get: Nybbles, pos: number): number {
  for (;;) {
    const [a, n] = getUInt(get, pos);
    pos += n;
    if (a !== 0) continue;
    const [b, n2] = getUInt(get, pos);
    pos += n2;
    if (b === 0) return pos;
    pos += getUInt(get, pos)[1];
  }
}

export interface ZipElement {
  zip: string;
  /** Latitude and longitude (west positive) in 1e-5 degrees. */
  lat: number;
  lon: number;
  /** Indexes into the area-code, city and state tables. */
  areaCode: number;
  city: number;
  state: number;
  /** The ZIP's exchanges, for phones stored as an exchange index. */
  exchanges: number[];
}

/** Reads `count` elements with `each`, insisting they use exactly `nybbles`. */
function elements<T>(
  bytes: Uint8Array,
  nybbles: number,
  count: number,
  each: (get: Nybbles, pos: number) => [T, number],
): T[] {
  const get: Nybbles = (i) => {
    if (i >= nybbles) throw new Error("table overruns");
    return nybbleOf(bytes, i);
  };
  const out: T[] = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    const [v, p] = each(get, pos);
    out.push(v);
    pos = p;
  }
  if (pos !== nybbles) throw new Error(`table ends at ${String(pos)} of ${String(nybbles)}`);
  return out;
}

export function zipTable(bytes: Uint8Array, nybbles: number, count: number): ZipElement[] {
  return elements(bytes, nybbles, count, (get, pos0) => {
    let [zip, pos] = ALPHA.read(get, pos0, nybbles);
    const v: number[] = [];
    for (let k = 0; k < 14; k++) {
      const [x, n] = getUInt(get, pos);
      v.push(x);
      pos += n;
    }
    const exchanges: number[] = [];
    for (let k = 0; k < (v[13] ?? 0); k++) {
      const [x, n] = getUInt(get, pos);
      exchanges.push(x);
      pos += n;
    }
    // Stored order (the element's fields): lat, lat min, lat max, lon, lon
    // min, lon max, home value, income, MSA + 1, area code + 1, county + 1,
    // city + 1, state + 1, exchange count.
    return [
      {
        zip,
        lat: v[0] ?? 0,
        lon: v[3] ?? 0,
        areaCode: (v[9] ?? 0) - 1,
        city: (v[11] ?? 0) - 1,
        state: (v[12] ?? 0) - 1,
        exchanges,
      },
      pos,
    ];
  });
}

/** City names, each prefixed by its state code ("MAAGAWAM"). */
export function cityTable(bytes: Uint8Array, nybbles: number, count: number): string[] {
  return elements(bytes, nybbles, count, (get, pos0) => {
    let [name, pos] = ALPHA.read(get, pos0, nybbles);
    pos += getUInt(get, pos)[1];
    return [name, skipRanges(get, pos)];
  });
}

/** State codes ("MA"); also area codes ("413"): a code, a name, a number or not, ranges. */
export function codeTable(
  bytes: Uint8Array,
  nybbles: number,
  count: number,
  withNumber: boolean,
): string[] {
  return elements(bytes, nybbles, count, (get, pos0) => {
    let [code, pos] = ALPHA.read(get, pos0, nybbles);
    pos = ALPHA.read(get, pos, nybbles)[1];
    if (withNumber) pos += getUInt(get, pos)[1];
    return [code, skipRanges(get, pos)];
  });
}

/** SIC codes in table order: front-coded records, the code first. */
export function sicTable(bytes: Uint8Array, count: number): string[] {
  const nybbles = bytes.length * 2;
  const get: Nybbles = (i) => {
    if (i >= nybbles) throw new Error("SIC table overruns");
    return nybbleOf(bytes, i);
  };
  const out: string[] = [];
  let prev: number[] = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    const [fresh, n] = getUInt(get, pos);
    pos += n;
    let keep = 0;
    if (i > 0) {
      const [k, n2] = getUInt(get, pos);
      keep = k;
      pos += n2;
    }
    if (keep > prev.length) throw new Error("SIC record keeps too much");
    const rec = prev.slice(0, keep);
    for (let k = 0; k < fresh; k++) rec.push(get(pos + k));
    pos += fresh;
    prev = rec;
    const code = NUMERIC.read((j) => rec[j] ?? 0, 0, rec.length)[0];
    if (!/^\d{6}$/.test(code)) throw new Error("SIC code is not six digits");
    out.push(code);
  }
  if (pos !== nybbles) throw new Error("SIC table does not end at its end");
  return out;
}

export interface StreetName {
  pre: number;
  post: number;
  suffix: number;
  name: string;
}

/** The address table: suffixes, then street names after a dirs byte and a suffix byte. */
export function addressTable(
  b: Uint8Array,
  suffixCount: number,
  streetCount: number,
): { suffixes: string[]; streets: StreetName[] } {
  const latin = new TextDecoder("latin1");
  let p = 0;
  const cstr = (from: number): [string, number] => {
    const e = b.indexOf(0, from);
    if (e < 0) throw new Error("address table string overruns");
    return [latin.decode(b.subarray(from, e)), e + 1];
  };
  const suffixes: string[] = [];
  for (let i = 0; i < suffixCount; i++) {
    const [s, q] = cstr(p);
    suffixes.push(s);
    p = q;
  }
  const streets: StreetName[] = [];
  for (let i = 0; i < streetCount; i++) {
    const d = b[p] ?? 0;
    const suffix = b[p + 1] ?? 0;
    const [name, q] = cstr(p + 2);
    streets.push({ pre: d >> 4, post: d & 15, suffix, name });
    p = q;
  }
  if (p !== b.length) throw new Error("address table does not end at its end");
  return { suffixes, streets };
}

const DIRS = ["N", "S", "E", "W", "NE", "NW", "SE", "SW", ""];

export interface BrusTables {
  zips: ZipElement[];
  cities: string[];
  states: string[];
  areaCodes: string[];
  sics: string[];
  suffixes: string[];
  streets: StreetName[];
}

/** One decoded listing's fields, before the reader turns it into a Listing. */
export interface BrusRecord {
  name: string;
  zip: string;
  zip4: string;
  city: string;
  st: string;
  /** House number, or a PO box's or a rural route's number. */
  house: string;
  pre: string;
  street: string;
  suffix: string;
  post: string;
  /** Unit, or a rural route's box number. */
  unit: string;
  kind: "street" | "pobox" | "route" | "none";
  sics: string[];
  phone: string;
  /** Degrees; west negative. The record's own point, or its ZIP's centre. */
  lat: number;
  lon: number;
  /**
   * Whether the record carries its own point (a coordinate correction off
   * its ZIP's centre). Measured on Connecticut, every such point is an
   * address point: shared or not within its ZIP+4, it lies a median 120–132 m
   * from our TIGER interpolation (Select Phone 2000's address points: 138 m),
   * while an uncorrected record's ZIP centre lies a median 4.2 km away.
   */
  ownPoint: boolean;
}

/**
 * The raw precision codes a 2002 listing's point carries in the spill
 * (Listing.prec): an address point (a corrected record), or the ZIP's centre
 * the disc leaves an uncorrected record at.
 */
export const BRUS_ADDRESS_POINT = 1;
export const BRUS_ZIP_POINT = 0;

const LATLONG_SHIFT = 3; // the Name B-tree's LatLongPrecision

/** Decodes one record's nybbles. Throws on anything the engine would not accept. */
export function decodeRecord(
  nyb: Uint8Array,
  t: BrusTables,
  branches?: (tag: string) => void,
): BrusRecord {
  const tag = branches ?? ((_: string) => undefined);
  const cnt = nyb.length;
  const fwd: Nybbles = (i) => {
    const v = nyb[i];
    if (v === undefined) throw new Error("record overruns");
    return v;
  };
  const [name, kpos] = BUSINESS_NAME.read(fwd, 0, cnt);
  const rem = cnt - kpos;
  const nbits = rem * 4;
  let f = 0; // fixed bits
  let vb = 24; // variable bits
  let r = 0; // nybbles from the end
  const bits = (at: number, n: number): number => {
    if (at + n > nbits) throw new Error("bits overrun");
    let v = 0;
    for (let k = 0; k < n; k++) {
      const b = at + k;
      v |= (((nyb[kpos + (b >> 2)] ?? 0) >> (b & 3)) & 1) << k;
    }
    return v;
  };
  const F = (n: number): number => {
    const v = bits(f, n);
    f += n;
    return v;
  };
  const V = (n: number): number => {
    const v = bits(vb, n);
    vb += n;
    return v;
  };
  const back: Nybbles = (i) => {
    const j = cnt - 1 - i;
    if (j < kpos) throw new Error("backward read overruns");
    return nyb[j] ?? 0;
  };
  const RN = (n: number): number => {
    const v = n32(back, r, n);
    r += n;
    return v;
  };
  const RU = (): number => {
    const [v, n] = getUInt(back, r);
    r += n;
    return v;
  };
  const RI = (): number => {
    const [v, n] = getInt(back, r);
    r += n;
    return v;
  };
  const RS = (codec: StringCodec): string => {
    const [s, p] = codec.read(back, r, rem);
    r = p;
    return s;
  };

  // Geography.
  const z = t.zips[F(16)];
  if (!z) throw new Error("ZIP index");
  let cityAdj = 0;
  let noCity = false;
  if (F(1)) {
    const v = RI();
    if (v === 0) noCity = true;
    else cityAdj = v;
    tag(v === 0 ? "city:none" : "city:adjust");
  }
  let lat = z.lat;
  let lon = z.lon;
  const ownPoint = F(1) === 1;
  if (ownPoint) {
    const dlat = RI();
    const dlon = RI();
    tag("coords:corrected");
    lat += dlat * 2 ** LATLONG_SHIFT;
    lon += dlon * 2 ** LATLONG_SHIFT;
  }
  const zip4 = V(15);
  const st = t.states[z.state];
  if (st === undefined) throw new Error("state index");
  let city = "";
  if (!noCity) {
    const c = t.cities[z.city + cityAdj];
    if (c === undefined) throw new Error("city index");
    if (c.slice(0, 2) !== st) throw new Error("city is in another state");
    city = c.slice(2);
  }

  // Address.
  let kind: BrusRecord["kind"] = "none";
  let street = "";
  let hasNumber = false;
  let hasSuffix = false;
  let hasDirs = false;
  let defPre = 8;
  let defPost = 8;
  let defSuffix = 1;
  let any = false;
  const sel = F(2);
  let idx = -1;
  if (sel === 0) {
    const n = RN(1);
    tag(`street:${String(n)}`);
    if (n === 0xb) {
      // no street
    } else if (n === 0xc || n === 0xd) {
      street = n === 0xc ? "RR" : "HC";
      kind = "route";
      hasNumber = any = true;
    } else if (n === 0xe) {
      street = "PO BOX";
      kind = "pobox";
      any = true;
    } else if (n === 0xf) {
      street = RS(ALPHA);
      kind = "street";
      hasNumber = hasSuffix = hasDirs = any = true;
    } else idx = n;
  } else if (sel === 1) idx = RN(3) + 0xb;
  else if (sel === 2) idx = RN(4) + 0x100b;
  else {
    const wide = V(1);
    tag(`street:numbered${String(wide)}`);
    const v = wide === 0 ? RN(1) : RN(2);
    const h = v % 100;
    const ord = h >= 4 && h <= 20 ? "TH" : (["TH", "ST", "ND", "RD"][v % 10] ?? "TH");
    street = String(v) + ord;
    kind = "street";
    hasNumber = hasSuffix = hasDirs = any = true;
  }
  if (idx >= 0) {
    const s = t.streets[idx];
    if (!s) throw new Error("street index");
    street = s.name;
    defPre = s.pre;
    defPost = s.post;
    defSuffix = s.suffix;
    kind = "street";
    hasNumber = hasSuffix = hasDirs = any = true;
  }
  let house = "";
  if (any) {
    const u = V(2);
    tag(`house:${String(u)}`);
    if (u === 3) house = RS(NUMERIC);
    else {
      const v = u === 0 ? RN(2) : u === 1 ? RN(3) + 0x100 : RN(4) + 0x1100;
      if (v > 0) house = String(v - 1);
    }
  }
  let unit = "";
  if (hasNumber && V(1)) {
    const lit = V(1);
    tag(`unit:${String(lit)}`);
    unit = lit === 0 ? String(RN(3)) : RS(NUMERIC);
  }
  let suffix = "";
  if (hasSuffix) {
    let s = defSuffix;
    if (V(1) === 1) {
      s = V(3);
      if (s >= 7) s = RN(2) + 7;
      tag(s >= 7 ? "suffix:wide" : "suffix:explicit");
    }
    if (s !== 255) {
      const v = t.suffixes[s];
      if (v === undefined) throw new Error("suffix index");
      suffix = v;
    }
  }
  let pre = "";
  let post = "";
  if (hasDirs) {
    let p = defPre;
    let q = defPost;
    if (V(1) === 1) {
      if (V(1) === 0) {
        p = RN(1);
        tag("dirs:pre");
      } else if (V(1) === 1) {
        p = RN(1);
        q = RN(1);
        tag("dirs:both");
      } else {
        q = RN(1);
        tag("dirs:post");
      }
    }
    const a = DIRS[p];
    const b = DIRS[q];
    if (a === undefined || b === undefined) throw new Error("direction");
    pre = a;
    post = b;
  }

  // No-solicitation (phone, mail): read, not kept.
  F(2);

  // Business: credit rating, SICs (index, franchise codes, ad size, years).
  r++;
  const nsic = RU();
  const sics: string[] = [];
  for (let i = 0; i < nsic; i++) {
    const s = t.sics[V(14)];
    if (s === undefined) throw new Error("SIC index");
    if (V(1)) {
      tag("sic:franchise");
      while (RU() !== 0);
    }
    V(3);
    r++;
    sics.push(s);
  }

  // Phone.
  const pt = F(2);
  tag(`phone:${String(pt)}`);
  if (nsic > 1) tag("sic:several");
  const acText = t.areaCodes[z.areaCode];
  const ac = acText === undefined ? 0 : Number(acText);
  let phone = 0;
  if (pt === 3) phone = RN(9);
  else if (pt === 2) phone = RN(6) + ac * 1e7;
  else if (pt === 1) {
    const v = RN(4);
    const ex = z.exchanges[Math.floor(v / 10000)];
    if (ex === undefined) throw new Error("exchange index");
    phone = ex * 10000 + (v % 10000) + ac * 1e7;
  }

  if (f !== 24) throw new Error("fixed bits");
  if (Math.ceil(vb / 4) + r !== rem) throw new Error("record not consumed exactly");
  if (r > rem) throw new Error("record overruns");
  return {
    name,
    zip: z.zip,
    zip4: zip4 > 0 && zip4 <= 9999 ? String(zip4).padStart(4, "0") : "",
    city,
    st,
    house,
    pre,
    street,
    suffix,
    post,
    unit,
    kind,
    sics,
    phone: phone > 0 ? String(phone) : "",
    lat: lat / 1e5,
    lon: -lon / 1e5,
    ownPoint,
  };
}

/** The address line as the engine writes it ("5645 WATERBURY WAY #D201"). */
export function addressLine(r: BrusRecord): string {
  if (r.kind === "pobox") return r.house ? `PO BOX ${r.house}` : "";
  if (r.kind === "route") {
    return [r.street, r.house].filter(Boolean).join(" ") + (r.unit ? ` BOX ${r.unit}` : "");
  }
  const line = [r.house, r.pre, r.street, r.suffix, r.post].filter(Boolean).join(" ");
  if (!r.unit) return line;
  return `${line} ${r.unit.startsWith("#") ? "" : "#"}${r.unit}`;
}

/** The front-coded records of one Name Data block. */
export function* blockRecords(block: Uint8Array, count: number): Generator<Uint8Array> {
  const total = block.length * 2;
  const get: Nybbles = (i) => {
    if (i >= total) throw new Error("block overruns");
    return nybbleOf(block, i);
  };
  let pos = 0;
  let prev = new Uint8Array(0);
  for (let i = 0; i < count; i++) {
    let keep = 0;
    let fresh: number;
    if (i === 0) {
      const [x, n] = getUInt(get, pos);
      pos += n;
      fresh = x + 1;
    } else {
      const [a, n] = getUInt(get, pos);
      pos += n;
      const [k, n2] = getUInt(get, pos);
      pos += n2;
      fresh = a + 1;
      keep = k;
      if (keep > prev.length) throw new Error("record keeps more than its predecessor has");
    }
    const rec = new Uint8Array(keep + fresh);
    rec.set(prev.subarray(0, keep));
    for (let k = 0; k < fresh; k++) rec[keep + k] = get(pos + k);
    pos += fresh;
    prev = rec;
    yield rec;
  }
}

/** The Name Index's leaf pages: records before each block. */
export function blockStarts(index: Uint8Array, blocks: number): number[] {
  const dv = new DataView(index.buffer, index.byteOffset, index.byteLength);
  const starts: number[] = [];
  for (let page = 0; starts.length < blocks; page++) {
    const base = page * 8192;
    if (base + 8192 > index.length) throw new Error("name index ends early");
    let o = base + 12;
    let n = 0;
    while (o + 10 <= base + 8192) {
      const len = dv.getUint16(o, true);
      if (len < 10 || len > 200 || o + len > base + 8192) break;
      starts.push(dv.getUint32(o + 2, true) & 0xffffff);
      o += len;
      n++;
    }
    if (n === 0) throw new Error("name index page with no entries");
  }
  if (starts.length !== blocks) throw new Error("name index has extra entries");
  for (let i = 1; i < starts.length; i++) {
    if ((starts[i] ?? 0) < (starts[i - 1] ?? 0)) throw new Error("name index out of order");
  }
  return starts;
}

/** The PackFile directory: name → [offset, size]. */
export function packDirectory(head: Uint8Array): Map<string, [number, number]> {
  const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const latin = new TextDecoder("latin1");
  const out = new Map<string, [number, number]>();
  let o = 0x808;
  while (o + 5 < head.length) {
    const len = head[o + 4] ?? 0;
    if (len === 0 || len > 120) break;
    const name = latin.decode(head.subarray(o + 5, o + 5 + len));
    const tail = o + 5 + len;
    out.set(name, [dv.getUint32(tail + 8, true), dv.getUint32(tail + 16, true)]);
    o = tail + 36;
  }
  return out;
}

/**
 * Integer properties in a property list, in order, under `name` (a u32
 * length before the name, a u32 value after it).
 */
export function propertyInts(list: Uint8Array, name: string): number[] {
  const want = new TextEncoder().encode(name);
  const dv = new DataView(list.buffer, list.byteOffset, list.byteLength);
  const out: number[] = [];
  outer: for (let i = 4; i + want.length + 4 <= list.length; i++) {
    for (let k = 0; k < want.length; k++) if (list[i + k] !== want[k]) continue outer;
    if (dv.getUint32(i - 4, true) !== want.length) continue;
    out.push(dv.getUint32(i + want.length, true));
  }
  return out;
}

export interface BrusReport {
  records: number;
  blocks: number;
  /** Records the engine's own checks would reject. */
  malformed: number;
}

function findFile(root: IsoNode, path: string): IsoNode | null {
  let node: IsoNode = root;
  for (const part of path.split("/").filter(Boolean)) {
    const next = node.children?.find(
      (c) => c.name.replace(/;\d+$/, "").toLowerCase() === part.toLowerCase(),
    );
    if (!next) return null;
    node = next;
  }
  return node;
}

/** An opened disc: its tables, its record count and its Name Data blocks. */
export interface BrusOpened {
  tables: BrusTables;
  /** The Name B-tree's `Records`. */
  total: number;
  /** Records before each Name Data block, from the Name Index. */
  starts: number[];
  /** Reads `n` blocks from block `b`. */
  blocks: (b: number, n: number) => Promise<Uint8Array>;
}

/** Opens the disc's PackFile and reads its tables and its Name Index. */
export async function openBrusDisc(disc: BrusDisc, root: string): Promise<BrusOpened> {
  const img = Bun.file(`${root}/${disc.iso}`);
  const iso = await parseIso(img);
  const node = findFile(iso.root, disc.file);
  if (!node || node.isDir) throw new Error(`${disc.iso}: no ${disc.file}`);
  const start = node.lba * 2048;
  const slice = async (off: number, size: number): Promise<Uint8Array> =>
    new Uint8Array(await img.slice(start + off, start + off + size).arrayBuffer());
  const dir = packDirectory(await slice(0, 0x8000));
  const entry = (name: string): [number, number] => {
    const e = dir.get(name);
    if (!e) throw new Error(`${disc.file}: no ${name}`);
    return e;
  };
  const part = (name: string): Promise<Uint8Array> => {
    const [off, size] = entry(name);
    return slice(off, size);
  };
  const geo = await part("/Geo/762D12EA/Geo");
  // State, County, ZIP, MSA, City, AreaCode, Exchange.
  const n = propertyInts(geo, "Count");
  const z = propertyInts(geo, "Size");
  if (n.length !== 7 || z.length !== 7) throw new Error("geography property list");
  const at = (a: number[], i: number): number => {
    const v = a[i];
    if (v === undefined || v <= 0) throw new Error("geography property list");
    return v;
  };
  const address = await part("/Address/762D12EA/Address");
  const tables: BrusTables = {
    states: codeTable(await part("/Data/Geo/762D12EA/BrUsV21 Geo State"), at(z, 0), at(n, 0), true),
    zips: zipTable(await part("/Data/Geo/762D12EA/BrUsV21 Geo ZIP"), at(z, 2), at(n, 2)),
    cities: cityTable(await part("/Data/Geo/762D12EA/BrUsV21 Geo City"), at(z, 4), at(n, 4)),
    areaCodes: codeTable(
      await part("/Data/Geo/762D12EA/BrUsV21 Geo AreaCode"),
      at(z, 5),
      at(n, 5),
      false,
    ),
    sics: sicTable(
      await part("/Data/Sic/762D12EA/BrUsV21 SIC"),
      at(propertyInts(await part("/Sic/762D12EA/SIC"), "SicCount"), 0),
    ),
    ...addressTable(
      await part("/Data/Address/762D12EA/BrUsV21 Address"),
      at(propertyInts(address, "SuffixCount"), 0),
      at(propertyInts(address, "StreetNameCount"), 0),
    ),
  };
  const total = at(propertyInts(await part("/BTree/8EA31239/Name"), "Records"), 0);
  const [dataOff, dataSize] = entry("/Data/BTree/8EA31239/BrUsV21 Name Data");
  const count = dataSize / 8192;
  if (!Number.isInteger(count)) throw new Error("Name Data is not whole blocks");
  const starts = blockStarts(await part("/Data/BTree/8EA31239/BrUsV21 Name Index"), count);
  if (starts[0] !== 0 || (starts[count - 1] ?? Infinity) >= total)
    throw new Error("the Name Index does not fit the record count");
  return {
    tables,
    total,
    starts,
    blocks: (b, k) => slice(dataOff + b * 8192, k * 8192),
  };
}

/** Every record's nybbles, in Name B-tree order, checked against the Name Index. */
export async function* brusRecords(d: BrusOpened): AsyncGenerator<Uint8Array> {
  const blocks = d.starts.length;
  let seen = 0;
  const CHUNK = 1024; // blocks per read
  for (let b0 = 0; b0 < blocks; b0 += CHUNK) {
    const n = Math.min(CHUNK, blocks - b0);
    const chunk = await d.blocks(b0, n);
    for (let k = 0; k < n; k++) {
      const b = b0 + k;
      const count = (d.starts[b + 1] ?? d.total) - (d.starts[b] ?? 0);
      if (count <= 0) throw new Error(`Name Data block ${String(b)} has no records`);
      for (const rec of blockRecords(chunk.subarray(k * 8192, (k + 1) * 8192), count)) {
        seen++;
        yield rec;
      }
    }
  }
  if (seen !== d.total)
    throw new Error(`read ${String(seen)} records, the disc says ${String(d.total)}`);
}

/**
 * Reads every listing on the disc. The block counts must match the Name
 * Index and their sum the Name B-tree's `Records`, or the read throws.
 */
export async function readBrusDisc(
  disc: BrusDisc,
  root: string,
  counts: ReadCounts,
  emit: (l: Listing) => void,
): Promise<BrusReport> {
  const d = await openBrusDisc(disc, root);
  let records = 0;
  let malformed = 0;
  for await (const rec of brusRecords(d)) {
    records++;
    counts.rows++;
    let r: BrusRecord;
    let name: string;
    try {
      r = decodeRecord(rec, d.tables);
      // A name's codec can spell tabs and line breaks; the listing keeps
      // what comes before them, as every other reader does (read.ts clean).
      name = clean(r.name);
      if (!name) throw new Error("no name");
    } catch {
      malformed++;
      counts.malformed++;
      continue;
    }
    counts.business++;
    counts.byState[r.st] = (counts.byState[r.st] ?? 0) + 1;
    emit({
      year: disc.year,
      name,
      street: clean(addressLine(r)),
      city: clean(r.city),
      st: r.st,
      zip: r.zip,
      zip4: r.zip4,
      phone: phoneDigits(r.phone),
      sic: [...new Set(r.sics)],
      since: "",
      // The disc's own point (an owner's ruling, as for Select Phone 2000).
      // A record without one is only at its ZIP's centre: the street discs
      // place it instead, and its ZIP point is kept for when they cannot.
      lon: r.lon,
      lat: r.lat,
      prec: r.ownPoint ? BRUS_ADDRESS_POINT : BRUS_ZIP_POINT,
    });
  }
  return { records, blocks: d.starts.length, malformed };
}
