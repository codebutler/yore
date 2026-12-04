import { atIndex } from "../../../apps/atlas/must.ts";
// scripts/atlas/mappoint/mad.ts — a strict reader for Microsoft MapPoint /
// Streets & Trips / Expedia Streets `.mad` files: the 0x2711 container
// (2004–2009) and MOBB 2.0/3.0 (1996–97, `mapobj03.dll`, the "97" readers). Spec: docs/superpowers/specs/2026-11-24-atlas-commercial-atlases.md § 5.
//
// Everything here was read out of MapPoint Europe 2006's own engine,
// Mobb200.dll (6.0.0.x, built 2006-06-13), decompiled with r2ghidra. The
// addresses are that DLL's, so each rule can be checked against it:
//
//   - The container: u32 0x2711, u32 stream count, a tag (`EU.ZE.CD.0905`),
//     and from byte 0x40 48-byte entries: u32 offset, u32 size, name.
//   - A grid stream opens with a codebook (0x6015969c): u16 table count, each
//     table `u32 size` + bytes; then u16 descriptor count, each descriptor
//     u8 variants, u8 post-filter mode, u16 marker, u8 modulus, variants×4
//     u8 table indexes, then u16 phrase count, each u16 length + u16 values.
//     A table's bytes are `u32 entry`, rows of {u32 limit, i32 base, u32
//     length} from byte 4, the entry row at `entry`, then u32 symbol count
//     and the u16 symbols (the decoder reads them at entry row + 16).
//   - A Huffman symbol (0x6013493d): the bit stream is little-endian u32
//     words read MSB first; peek 32 bits, walk rows from the entry row back
//     while the peek exceeds the row's limit, take `len` bits, index
//     `(peek >>> (32 - len)) + base`. A cell whose length is not a multiple
//     of 4 has its last bytes moved to the high end of the last word
//     (0x60134a40).
//   - A section (0x60134ab0) is `count` u16 values from one descriptor: the
//     variant (ceil(log2 variants) bits when there are 2 or more), then
//     symbols from table 3. 0xffff/0xfffe are 11/16-bit literals (also in
//     the other tables); 0xfffb/0xfffa repeat the previous/second-previous
//     value (count from table 2); 0xfffd/0xfffc copy forward/backward from
//     a distance (table 0) for a length (table 1); 0xfefb and up are the
//     descriptor's phrases. Mode 2 is a running sum biased by -32000, mode
//     1 replaces the marker by the previous value. The section returns
//     variant % modulus.
//   - The HD file's `…Lookup` is an `INDX` index (0x60142b9e): u32 page
//     count, u32 last cell id per page, then 2 KiB pages, each a u32 offset
//     and byte codes giving each cell's block size, or runs of empty cells,
//     or runs of cells sharing the previous block.
//   - A GeoGemGrid cell (0x6012e155): sections 0 (N geometries), 1 (M),
//     2 (M values: run codes giving each geometry's object id and sub index,
//     0x6012d49b), 3 (N part counts), 4 (a type per part), 5 (a vertex count
//     for each part whose PDCAttribute flag is set, 0x6012ddc3/0x6012de04),
//     6 (2 × vertices: x, y interleaved, or all x then all y when its
//     variant is 1). Coordinates are second-order deltas (0x6012ceb0).
//   - `PDCAttribute` (HD) is 62-byte type records (0x6017caf6): u16, a
//     skipped byte, the u8 vertex flag at byte 3, …, a 48-byte name.
//   - `GeoFaceScale` (HD) is 10-byte level records (u32 max scale, u32 min
//     scale, u16 shift); level k has 8 planes of 2^shift × 2^shift cells,
//     ids consecutive (0x60167800). A cell's corner is (row, col) × (π/2)/n
//     and a vertex adds (y, x) / 1023 of that (0x601354f0); plane bits 0, 1
//     and 2 negate the sphere's x, y and z (0x6012d870).
//
// Headless and allocation-light; every count is checked, and a stream that
// does not end exactly where its cell does is an error, never a guess.

export class MadError extends Error {}

export interface MadStream {
  name: string;
  offset: number;
  size: number;
  /** MOBB 2.0/3.0 only (2 marks a stream the engine decompresses whole); 0 for 0x2711. */
  flags: number;
}

export interface MadDirectory {
  version: number;
  tag: string;
  streams: MadStream[];
}

const latin1 = new TextDecoder("latin1");

function cstr(b: Uint8Array, start: number, end: number): string {
  let e = start;
  while (e < end && b[e] !== 0) e++;
  return latin1.decode(b.subarray(start, e));
}

/**
 * The stream directory of a `.mad` (its first 64 KiB suffice). 0x2711
 * (2004 on): 48-byte entries of u32 offset, u32 size, name. 0x65, "MOBB -
 * Version 2.0"/"3.0" (1996–97): the magic 0xabcd1234 at byte 0x1b, then
 * 32-byte entries of u32 offset, u32 size, u32 flags, name[20].
 */
export function readDirectory(head: Uint8Array): MadDirectory {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const version = v.getUint32(0, true);
  const old = version === 0x65;
  // Streets & Trips 2001 (0x1f46) already uses 48-byte directory entries.
  if (!old && version !== 0x1f46 && version !== 0x2329 && version !== 0x2711)
    throw new MadError(`unknown .mad version ${version.toString(16)}`);
  if (old && v.getUint32(0x1b, true) !== 0xabcd1234)
    throw new MadError("MOBB header without its magic");
  const count = v.getUint32(4, true);
  const tag = cstr(head, 8, old ? 0x1b : 0x40);
  const stride = old ? 32 : 48;
  const streams: MadStream[] = [];
  for (let i = 0; i < count; i++) {
    const e = 0x40 + stride * i;
    if (e + stride > head.length) throw new MadError("directory runs past the header");
    streams.push({
      offset: v.getUint32(e, true),
      size: v.getUint32(e + 4, true),
      name: old ? cstr(head, e + 12, e + 32) : cstr(head, e + 8, e + 48),
      flags: old ? v.getUint32(e + 8, true) : 0,
    });
  }
  return { version, tag, streams };
}

export function stream(dir: MadDirectory, name: string): MadStream {
  const s = dir.streams.find((x) => x.name === name);
  if (!s) throw new MadError(`no stream ${name}`);
  return s;
}

// ---------------------------------------------------------------- codebook

export interface HuffTable {
  /** Row limits, bases and lengths, in file order (longest code first). */
  limit: Uint32Array;
  base: Int32Array;
  len: Uint8Array;
  symbols: Uint16Array;
}

export interface Descriptor {
  variants: number;
  mode: number;
  marker: number;
  modulus: number;
  /** variants × 4 table indexes: distance, length, run count, symbol. */
  tables: number[];
  phrases: Uint16Array[];
}

export interface Codebook {
  tables: HuffTable[];
  descriptors: Descriptor[];
  /** Bytes the codebook occupies at the start of its grid stream. */
  size: number;
}

/** The codebook at the start of a grid stream (0x6015969c). */
export function readCodebook(b: Uint8Array): Codebook {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  const need = (n: number) => {
    if (o + n > b.length) throw new MadError("codebook runs past its data");
  };
  need(2);
  const nTables = v.getUint16(o, true);
  o += 2;
  const tables: HuffTable[] = [];
  for (let i = 0; i < nTables; i++) {
    need(4);
    const size = v.getUint32(o, true);
    const t = o + 4;
    need(4 + size);
    const entry = v.getUint32(t, true);
    if ((entry - 4) % 12 !== 0 || entry + 16 > size)
      throw new MadError(`table ${String(i)}: bad entry row ${String(entry)}`);
    const rows = (entry - 4) / 12 + 1;
    const limit = new Uint32Array(rows);
    const base = new Int32Array(rows);
    const len = new Uint8Array(rows);
    for (let r = 0; r < rows; r++) {
      limit[r] = v.getUint32(t + 4 + 12 * r, true);
      base[r] = v.getInt32(t + 8 + 12 * r, true);
      const l = v.getUint32(t + 12 + 12 * r, true);
      if (l < 1 || l > 32) throw new MadError(`table ${String(i)}: code length ${String(l)}`);
      len[r] = l;
    }
    const nsym = v.getUint32(t + entry + 12, true);
    if (entry + 16 + 2 * nsym > size)
      throw new MadError(`table ${String(i)}: ${String(nsym)} symbols overrun`);
    const symbols = new Uint16Array(nsym);
    for (let k = 0; k < nsym; k++) symbols[k] = v.getUint16(t + entry + 16 + 2 * k, true);
    tables.push({ limit, base, len, symbols });
    o = t + size;
  }
  need(2);
  const nDesc = v.getUint16(o, true);
  o += 2;
  const descriptors: Descriptor[] = [];
  for (let i = 0; i < nDesc; i++) {
    need(5);
    const variants = b[o] ?? 0;
    const mode = b[o + 1] ?? 0;
    const marker = v.getUint16(o + 2, true);
    const modulus = b[o + 4] ?? 0;
    o += 5;
    need(variants * 4 + 2);
    const tbl = Array.from(b.subarray(o, o + variants * 4));
    for (const x of tbl)
      if (x >= tables.length)
        throw new MadError(
          `descriptor ${String(i)}: table ${String(x)} of ${String(tables.length)}`,
        );
    o += variants * 4;
    const nPhrases = v.getUint16(o, true);
    o += 2;
    const phrases: Uint16Array[] = [];
    for (let k = 0; k < nPhrases; k++) {
      need(2);
      const n = v.getUint16(o, true);
      need(2 + 2 * n);
      const p = new Uint16Array(n);
      for (let j = 0; j < n; j++) p[j] = v.getUint16(o + 2 + 2 * j, true);
      phrases.push(p);
      o += 2 + 2 * n;
    }
    if (variants < 1) throw new MadError(`descriptor ${String(i)}: no variants`);
    descriptors.push({ variants, mode, marker, modulus, tables: tbl, phrases });
  }
  return { tables, descriptors, size: o };
}

// ---------------------------------------------------------------- bits

/** The engine's bit reader over one cell (0x60134a40, 0x6013493d, 0x601349b0). */
export class CellBits {
  private readonly w: Uint32Array;
  pos = 0;
  readonly bits: number;

  constructor(data: Uint8Array) {
    const words = Math.ceil(data.length / 4);
    const buf = new Uint8Array(words * 4 + 8);
    const whole = data.length & ~3;
    buf.set(data.subarray(0, whole), 0);
    const r = data.length & 3;
    // The tail's bytes go to the high end of the last word.
    if (r) buf.set(data.subarray(whole), whole + 4 - r);
    this.w = new Uint32Array(buf.buffer);
    this.bits = data.length * 8;
  }

  private word(i: number): number {
    return this.w[i] ?? 0;
  }

  read(n: number): number {
    if (n === 0) return 0;
    const sh = this.pos & 31;
    let v = (this.word(this.pos >>> 5) << sh) >>> 0;
    const rem = 32 - sh;
    if (rem <= n && n !== rem) v = (v | (this.word((this.pos >>> 5) + 1) >>> rem)) >>> 0;
    this.pos += n;
    if (this.pos > this.bits + 31) throw new MadError("read past the cell");
    return n === 32 ? v : v >>> (32 - n);
  }

  symbol(t: HuffTable): number {
    const sh = this.pos & 31;
    let peek = (this.word(this.pos >>> 5) << sh) >>> 0;
    let i = t.limit.length - 1;
    while (peek > (t.limit[i] ?? 0xffffffff)) i--;
    const rem = 32 - sh;
    if ((t.len[i] ?? 0) >= rem) {
      if (t.len[i] !== rem) peek = (peek | (this.word((this.pos >>> 5) + 1) >>> rem)) >>> 0;
      while (peek > (t.limit[i] ?? 0xffffffff)) i--;
    }
    if (i < 0) throw new MadError("no code row");
    const len = t.len[i] ?? 0;
    this.pos += len;
    if (this.pos > this.bits + 31) throw new MadError("symbol past the cell");
    const idx = (len === 32 ? peek : peek >>> (32 - len)) + (t.base[i] ?? 0);
    const s = t.symbols[idx];
    if (s === undefined)
      throw new MadError(`symbol index ${String(idx)} of ${String(t.symbols.length)}`);
    return s;
  }
}

function clog2(n: number): number {
  for (let i = 0; i < 32; i++) if (n <= 1 << i) return i;
  return 32;
}

/** One value from a table, with the 11/16-bit literal escapes. */
function value(b: CellBits, t: HuffTable): number {
  const v = b.symbol(t);
  if (v === 0xffff) return b.read(11);
  if (v === 0xfffe) return b.read(16);
  return v;
}

export interface Section {
  values: Uint16Array;
  /** variant % modulus (0 when the descriptor has one variant). */
  kind: number;
}

/** A u16 section of `count` values (0x60134ab0). */
export function section(cb: Codebook, b: CellBits, desc: number, count: number): Section {
  const d = cb.descriptors[desc];
  if (!d) throw new MadError(`no descriptor ${String(desc)}`);
  const sel = d.variants >= 2 ? b.read(clog2(d.variants)) : 0;
  if (sel >= d.variants)
    throw new MadError(
      `descriptor ${String(desc)}: variant ${String(sel)} of ${String(d.variants)}`,
    );
  const T = (k: number): HuffTable => {
    const t = cb.tables[d.tables[sel * 4 + k] ?? -1];
    if (!t) throw new MadError("missing table");
    return t;
  };
  const tDist = T(0);
  const tLen = T(1);
  const tRun = T(2);
  const tSym = T(3);
  const out = new Uint16Array(count);
  let n = 0;
  const put = (x: number) => {
    if (n >= count) throw new MadError(`section ${String(desc)} overruns ${String(count)}`);
    out[n++] = x;
  };
  while (n < count) {
    const v = value(b, tSym);
    if (v === 0xfffa || v === 0xfffb) {
      const k = v === 0xfffa ? 2 : 1;
      if (n < k) throw new MadError("repeat before data");
      const rep = out[n - k] ?? 0;
      const c = value(b, tRun);
      for (let i = 0; i < c; i++) put(rep);
    } else if (v === 0xfffc || v === 0xfffd) {
      const dist = value(b, tDist);
      const c = value(b, tLen);
      let src = v === 0xfffc ? n - dist - 1 : n - dist - 2;
      for (let i = 0; i < c; i++) {
        if (src < 0 || src >= n) throw new MadError("copy outside the section");
        put(out[src] ?? 0);
        src += v === 0xfffc ? -1 : 1;
      }
    } else if (v < 0xfefb) put(v);
    else {
      const p = d.phrases[v - 0xfefb];
      if (!p) throw new MadError(`phrase ${String(v - 0xfefb)} of ${String(d.phrases.length)}`);
      for (const x of p) put(x);
    }
  }
  if (d.mode === 2)
    for (let i = 1; i < count; i++) out[i] = ((out[i] ?? 0) + (out[i - 1] ?? 0) - 32000) & 0xffff;
  else if (d.mode === 1)
    for (let i = 1; i < count; i++) if (out[i] === d.marker) out[i] = out[i - 1] ?? 0;
  return { values: out, kind: sel === 0 ? 0 : sel % (d.modulus || 1) };
}

// ---------------------------------------------------------------- lookup

export interface Block {
  offset: number;
  size: number;
}

export interface Lookup {
  /** Highest cell id. */
  lastCell: number;
  /** Cell id → block, for every cell with data. */
  cells: Map<number, Block>;
  /** The distinct blocks, in stream order. */
  blocks: Block[];
}

/** An `INDX` cell index (0x60142fd2, 0x60142b9e). */
export function readLookup(b: Uint8Array): Lookup {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (latin1.decode(b.subarray(0, 4)) !== "INDX") throw new MadError("not an INDX lookup");
  const pages = v.getUint32(4, true);
  const base = 8 + 4 * pages;
  if (base + pages * 0x800 !== b.length)
    throw new MadError(
      `lookup is ${String(b.length)} bytes, ${String(pages)} pages want ${String(base + pages * 0x800)}`,
    );
  const last = (p: number) => v.getUint32(8 + 4 * p, true);
  const cells = new Map<number, Block>();
  const blocks: Block[] = [];
  for (let p = 0; p < pages; p++) {
    const pg = base + p * 0x800;
    const end = pg + 0x800;
    let cid = p === 0 ? 0 : last(p - 1) + 1;
    const stop = last(p);
    let off = v.getUint32(pg, true);
    let size = 0;
    let i = pg + 4;
    const at = (k: number) => {
      if (i + k >= end) throw new MadError(`page ${String(p)} runs out`);
      return b[i + k] ?? 0;
    };
    const one = (s: number, n: number) => {
      off += size;
      size = s;
      i += n;
      // A page's base offset may restate the previous page's last block, so
      // two cells can point at the same bytes: keep one block for them.
      const prev = blocks[blocks.length - 1];
      let blk: Block;
      if (prev && prev.offset === off) {
        if (prev.size !== size)
          throw new MadError(
            `block @${String(off)} restated with size ${String(size)}, was ${String(prev.size)}`,
          );
        blk = prev;
      } else {
        blk = { offset: off, size };
        blocks.push(blk);
      }
      cells.set(cid++, blk);
    };
    const share = (k: number) => {
      const blk = blocks[blocks.length - 1];
      if (!blk) throw new MadError("shared run before any block");
      for (let j = 0; j < k; j++) cells.set(cid + j, blk);
      cid += k;
    };
    while (cid <= stop) {
      const c = at(0);
      if (c < 0x80) one((c << 8) | at(1), 2);
      else if ((c & 0xfc) === 0xfc) one(((c & 3) << 16) | (at(1) << 8) | at(2), 3);
      else if ((c & 0xf8) === 0xf0)
        one((at(1) & 0x7f) * 0x1000000 + ((at(2) << 16) | (at(3) << 8) | at(4)), 5);
      else if ((c & 0xe0) === 0x80) {
        cid += c & 0x1f;
        i += 1;
      } else if ((c & 0xe0) === 0xa0) {
        if (c & 0x10) {
          cid += (c & 0xf) * 0x1000000 + ((at(1) << 16) | (at(2) << 8) | at(3));
          i += 4;
        } else {
          cid += ((c & 0xf) << 8) | at(1);
          i += 2;
        }
      } else if ((c & 0xe0) === 0xc0) {
        i += 1;
        share(c & 0x1f);
      } else if ((c & 0xf0) === 0xe0) {
        if (c & 8) {
          const k = ((c & 7) << 16) | (at(1) << 8) | at(2);
          i += 3;
          share(k);
        } else {
          const k = ((c & 7) << 8) | at(1);
          i += 2;
          share(k);
        }
      } else throw new MadError(`page ${String(p)}: code ${c.toString(16)}`);
    }
    if (cid !== stop + 1)
      throw new MadError(
        `page ${String(p)} ended at cell ${String(cid)}, wants ${String(stop + 1)}`,
      );
  }
  return { lastCell: pages ? last(pages - 1) : -1, cells, blocks };
}

// ---------------------------------------------------------------- types, levels

export interface FeatureType {
  id: number;
  /** Non-zero: parts of this type carry a vertex count (lines, areas). */
  flag: number;
  name: string;
}

/** `PDCAttribute`: 62-byte type records (0x6017caf6). */
export function readTypes(b: Uint8Array): FeatureType[] {
  if (b.length % 62 !== 0)
    throw new MadError(`PDCAttribute is ${String(b.length)} bytes, not 62 × n`);
  const out: FeatureType[] = [];
  for (let i = 0; i < b.length / 62; i++) {
    const r = i * 62;
    out.push({ id: i, flag: b[r + 3] ?? 0, name: cstr(b, r + 14, r + 62) });
  }
  return out;
}

export interface Level {
  level: number;
  first: number;
  last: number;
  /** Cells per plane side. */
  n: number;
  maxScale: number;
  minScale: number;
}

/** `GeoFaceScale`: 10-byte level records (0x60167800). */
export function readLevels(b: Uint8Array): Level[] {
  if (b.length % 10 !== 0) throw new MadError(`GeoFaceScale is ${String(b.length)} bytes`);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Level[] = [];
  let first = 0;
  for (let k = 0; k < b.length / 10; k++) {
    const shift = v.getUint16(10 * k + 8, true);
    const n = 2 ** shift;
    out.push({
      level: k,
      first,
      last: first + 8 * n * n - 1,
      n,
      maxScale: v.getUint32(10 * k, true),
      minScale: v.getUint32(10 * k + 4, true),
    });
    first += 8 * n * n;
  }
  return out;
}

export interface CellPlace {
  level: number;
  plane: number;
  row: number;
  col: number;
  n: number;
}

export function placeCell(levels: Level[], cell: number): CellPlace {
  for (const l of levels) {
    if (cell >= l.first && cell <= l.last) {
      const r = cell - l.first;
      const pp = l.n * l.n;
      return {
        level: l.level,
        plane: Math.floor(r / pp),
        row: Math.floor((r % pp) / l.n),
        col: (r % pp) % l.n,
        n: l.n,
      };
    }
  }
  throw new MadError(`cell ${String(cell)} is past the last level`);
}

/** Cell-local (x, y) in 0..1023 → [lon, lat] degrees (0x601354f0, 0x6012d870). */
export function toLonLat(p: CellPlace, x: number, y: number): [number, number] {
  const q = 90 / p.n;
  const lonQ = (p.col + x / 1023) * q;
  const latQ = (p.row + y / 1023) * q;
  const pl = p.plane & 3;
  const lon = pl === 0 ? lonQ : pl === 1 ? 180 - lonQ : pl === 2 ? -lonQ : lonQ - 180;
  return [lon, p.plane & 4 ? -latQ : latQ];
}

/** The cell holding [lon, lat] at a level (the inverse of the above, for picking cells). */
export function cellAt(l: Level, lon: number, lat: number): number {
  const plane = (lat < 0 ? 4 : 0) + (lon >= 90 ? 1 : lon >= 0 ? 0 : lon >= -90 ? 2 : 3);
  const pl = plane & 3;
  const lonQ = pl === 0 ? lon : pl === 1 ? 180 - lon : pl === 2 ? -lon : lon + 180;
  const latQ = Math.abs(lat);
  const q = 90 / l.n;
  const col = Math.min(l.n - 1, Math.floor(lonQ / q));
  const row = Math.min(l.n - 1, Math.floor(latQ / q));
  return l.first + plane * l.n * l.n + row * l.n + col;
}

// ---------------------------------------------------------------- geometry cells

export interface Part {
  /** Index of the geometry this part belongs to, within its cell. */
  geometry: number;
  /** The object this part's geometry belongs to (GeoObjGrid join key). */
  object: number;
  sub: number;
  type: number;
  /** Cell-local vertices, x then y, 0..1023. */
  xy: Int32Array;
}

export interface GeometryCell {
  geometries: number;
  parts: Part[];
  vertices: number;
  /** sec6 laid out planar (all x then all y). */
  planar: boolean;
  /** Run codes seen in section 2, for coverage. */
  runCodes: Set<number>;
}

/** Section 2's run codes → (object, sub) per geometry (0x6012d49b). */
function objectRuns(v: Uint16Array, count: number, seen: Set<number>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let i = 0;
  let obj = 0;
  let sub = 0;
  const at = () => {
    const x = v[i++];
    if (x === undefined) throw new MadError("object runs overrun section 2");
    return x;
  };
  while (out.length < count) {
    const c = at();
    let run = 0;
    if (c >= 0x100) seen.add(c);
    if (c === 0x100) {
      obj += 1 + at();
      sub = 0;
    } else if (c === 0x101) {
      obj += at() * 0x100 + at() + 1;
      sub = 0;
    } else if (c === 0x102) {
      obj += (at() * 0x100 + at()) * 0x100 + at() + 1;
      sub = 0;
    } else if (c === 0x103) {
      obj += ((at() * 0x100 + at()) * 0x100 + at()) * 0x100 + at() + 1;
      sub = 0;
    } else if (c === 0x104) sub += 1 + at();
    else if (c === 0x105) sub += at() * 0x100 + at() + 1;
    else if (c === 0x107) run = at() * 0x100 + 1 + at();
    else if (c >= 0x100) throw new MadError(`object run code ${c.toString(16)}`);
    else run = c + 1;
    for (let k = 0; k < run; k++) out.push([obj, sub++]);
  }
  if (out.length !== count)
    throw new MadError(`object runs give ${String(out.length)}, want ${String(count)}`);
  if (i !== v.length) throw new MadError(`object runs use ${String(i)} of ${String(v.length)}`);
  return out;
}

/** Second-order delta coordinates (0x6012ceb0). */
function undelta(vals: Uint16Array, n: number, planar: boolean): { x: Int32Array; y: Int32Array } {
  const x = new Int32Array(n);
  const y = new Int32Array(n);
  const prev = [0, 0];
  const acc = [0, 0];
  const step = (k: 0 | 1, v: number) => {
    const a = acc[k] ?? 0;
    const s = prev[k] ?? 0;
    prev[k] = a;
    if (v > 0x3f) acc[k] = v - 0x40;
    else {
      let d = a - s;
      if (d > 4) acc[k] = a + v - 0x1c;
      else {
        if (d < -4) d = -4;
        acc[k] = a + d - 0x20 + v;
      }
    }
  };
  for (let i = 0; i < n; i++) {
    step(0, (planar ? vals[i] : vals[2 * i]) ?? 0);
    step(1, (planar ? vals[n + i] : vals[2 * i + 1]) ?? 0);
    x[i] = acc[0] ?? 0;
    y[i] = acc[1] ?? 0;
  }
  return { x, y };
}

/** One GeoGemGrid block (0x6012e155). Throws unless it ends exactly at the block's end. */
export function readGeometryCell(
  cb: Codebook,
  types: FeatureType[],
  data: Uint8Array,
): GeometryCell {
  const b = new CellBits(data);
  const N = section(cb, b, 0, 1).values[0] ?? 0;
  const M = section(cb, b, 1, 1).values[0] ?? 0;
  const runCodes = new Set<number>();
  const geo = objectRuns(section(cb, b, 2, M).values, N, runCodes);
  const partCounts = section(cb, b, 3, N).values;
  let nParts = 0;
  for (const c of partCounts) nParts += c;
  const typeIds = section(cb, b, 4, nParts).values;
  let flagged = 0;
  for (const t of typeIds) {
    const ft = types[t];
    if (!ft) throw new MadError(`type ${String(t)} of ${String(types.length)}`);
    if (ft.flag) flagged++;
  }
  const counts = flagged ? section(cb, b, 5, flagged).values : new Uint16Array(0);
  const nv: number[] = [];
  let fi = 0;
  let P = 0;
  for (const t of typeIds) {
    const k = types[t]?.flag ? (counts[fi++] ?? 0) : 1;
    nv.push(k);
    P += k;
  }
  const s6 = section(cb, b, 6, 2 * P);
  const planar = s6.kind !== 0;
  const { x, y } = undelta(s6.values, P, planar);
  if (b.pos > b.bits || b.pos <= b.bits - 32)
    throw new MadError(`cell ends at bit ${String(b.pos)} of ${String(b.bits)}`);
  const parts: Part[] = [];
  let g = 0;
  let left = partCounts[0] ?? 0;
  let vi = 0;
  for (let p = 0; p < nParts; p++) {
    while (left === 0) left = partCounts[++g] ?? 0;
    left--;
    const [object, sub] = geo[g] ?? [0, 0];
    const k = nv[p] ?? 0;
    const xy = new Int32Array(2 * k);
    for (let j = 0; j < k; j++) {
      xy[2 * j] = x[vi + j] ?? 0;
      xy[2 * j + 1] = y[vi + j] ?? 0;
    }
    vi += k;
    parts.push({ geometry: g, object, sub, type: typeIds[p] ?? 0, xy });
  }
  return { geometries: N, parts, vertices: P, planar, runCodes };
}

// ---------------------------------------------------------------- object cells

export interface ObjectRow {
  a: number;
  kind: number;
  b: number;
  c: number;
  d: number;
  e: number;
  name: string;
}

/** A u32 column made of four byte sections, high byte first (0x601353a0). */
export function u32Column(cb: Codebook, b: CellBits, desc: number, count: number): Uint32Array {
  const out = new Uint32Array(count);
  for (let k = 0; k < 4; k++) {
    const s = section(cb, b, desc + k, count).values;
    for (let i = 0; i < count; i++)
      out[i] = (out[i] ?? 0) + ((((s[i] ?? 0) & 0xff) << (24 - 8 * k)) >>> 0);
  }
  return out;
}

/**
 * One GeoObjGrid<lcid> block (the reader at 0x6013279c): K objects, columns
 * A (u32), kind (byte), B (u32); for rows with B ≠ 0, C (u32), D and E
 * (u16); then name lengths (byte) and the names' UTF-16 units.
 * Byte sections are this reader's u16 sections masked to 8 bits (0x60134f10).
 */
export function readObjectCell(cb: Codebook, data: Uint8Array): ObjectRow[] {
  const b = new CellBits(data);
  const K = section(cb, b, 0, 1).values[0] ?? 0;
  const a = u32Column(cb, b, 1, K);
  const kind = section(cb, b, 5, K).values;
  const bcol = u32Column(cb, b, 6, K);
  let withB = 0;
  for (const x of bcol) if (x) withB++;
  const c = withB ? u32Column(cb, b, 10, withB) : new Uint32Array(0);
  const d = withB ? section(cb, b, 14, withB).values : new Uint16Array(0);
  const e = withB ? section(cb, b, 15, withB).values : new Uint16Array(0);
  const lens = section(cb, b, 16, K).values;
  let total = 0;
  for (const l of lens) total += l & 0xff;
  const chars = total ? section(cb, b, 17, total).values : new Uint16Array(0);
  if (b.pos > b.bits || b.pos <= b.bits - 32)
    throw new MadError(`object cell ends at bit ${String(b.pos)} of ${String(b.bits)}`);
  const rows: ObjectRow[] = [];
  let ci = 0;
  let bi = 0;
  for (let i = 0; i < K; i++) {
    const has = (bcol[i] ?? 0) !== 0;
    const n = (lens[i] ?? 0) & 0xff;
    rows.push({
      a: a[i] ?? 0,
      kind: (kind[i] ?? 0) & 0xff,
      b: bcol[i] ?? 0,
      c: has ? (c[bi] ?? 0) : 0,
      d: has ? (d[bi] ?? 0) : 0,
      e: has ? (e[bi] ?? 0) : 0,
      name: String.fromCharCode(...chars.subarray(ci, ci + n)),
    });
    if (has) bi++;
    ci += n;
  }
  return rows;
}

// ---------------------------------------------------------------- find-index cells

export interface FindRow {
  id: number;
  x: number;
  y: number;
  b0: number;
  b1: number;
  b2: number;
  text: string;
}

/**
 * One `Find Grid<lcid>` block, the place/POI/postcode search index (the
 * reader at 0x6012cb68; indexed by `Find Ndx<lcid>`): K (from a u16 section),
 * a u32 column, two u16 columns, three byte columns, then the text: a byte
 * section of `hi * 0x8000 + lo` bytes holding K NUL-terminated strings.
 */
export function readFindCell(cb: Codebook, data: Uint8Array): FindRow[] {
  const b = new CellBits(data);
  const K = section(cb, b, 0, 1).values[0] ?? 0;
  const id = u32Column(cb, b, 1, K);
  const x = section(cb, b, 5, K).values;
  const y = section(cb, b, 6, K).values;
  const b0 = section(cb, b, 7, K).values;
  const b1 = section(cb, b, 8, K).values;
  const b2 = section(cb, b, 9, K).values;
  const hi = section(cb, b, 10, 1).values[0] ?? 0;
  const lo = section(cb, b, 11, 1).values[0] ?? 0;
  const n = hi * 0x8000 + lo;
  const text = n ? section(cb, b, 12, n).values : new Uint16Array(0);
  if (b.pos > b.bits || b.pos <= b.bits - 32)
    throw new MadError(`find cell ends at bit ${String(b.pos)} of ${String(b.bits)}`);
  const rows: FindRow[] = [];
  let p = 0;
  for (let i = 0; i < K; i++) {
    let e = p;
    while (e < text.length && (text[e] ?? 0) !== 0) e++;
    if (e >= text.length)
      throw new MadError(`find row ${String(i)} of ${String(K)} has no terminator`);
    rows.push({
      id: id[i] ?? 0,
      x: x[i] ?? 0,
      y: y[i] ?? 0,
      b0: (b0[i] ?? 0) & 0xff,
      b1: (b1[i] ?? 0) & 0xff,
      b2: (b2[i] ?? 0) & 0xff,
      text: Array.from(text.subarray(p, e), (c) => String.fromCharCode(c & 0xff)).join(""),
    });
    p = e + 1;
  }
  if (p !== text.length) throw new MadError(`find text has ${String(text.length - p)} bytes left`);
  return rows;
}

// ---------------------------------------------------------------- MOBB 3.0 (1997)

// Expedia Streets 98's engine, mapobj03.dll (built 1997-07-02), reads its
// GeoGemGrid differently. Everything below is from that DLL:
//
//   - The stream opens with exactly four Huffman tables (u32 size + bytes,
//     the same row format; the u32 after the entry row is not a count) and
//     no descriptors: table 0 gives part counts, 1 types, 2 vertex counts,
//     3 coordinates. Symbols are used raw: there are no literal escapes.
//   - A cell (0x110074df): N as a byte, or two bytes big-endian & 0x7fff
//     when the first has its high bit (0x110074a2); object runs as plain
//     bytes keyed by their top three bits (0x11007870); then a bit stream
//     from the next byte, MSB first in little-endian u32 words, whose end is
//     rounded up to a whole word (0x1100a790).
//   - Part counts (0x110079cd): 0xff k = k + 3 geometries of one part each;
//     0xfe hi lo = one geometry of hi·256 + lo + 1 parts; v = v + 1 parts.
//   - Types (0x11007a7c): 0x7ff n t = n + 1 parts of type t; v = one part.
//   - Vertex counts (0x11007ae1): a symbol for each part whose GeoDraw kind
//     is non-zero; otherwise 1. GeoDraw (HD) is 41-byte records (0x11007277)
//     whose first byte is the kind.
//   - Coordinates (0x11007b90): two symbols per vertex, latitude first, each
//     a second-order delta whose previous step is clamped to ±4
//     (0x11007b40; v ≥ 0x40 is absolute v − 0x40); 0x4ad/0x4ae copy
//     16-/10-bit distance, 8-/5-bit + 3 points forward from n − d − len;
//     0x4af/0x4b0 copy them backward from n − d − 1. Copies leave the delta
//     state alone.
//   - Projection: f = (π/2)/n; lat = row·f + a·f/1023; lon = col·f +
//     (b·f/1023) / (ceil(1023·cos lat)/1023: the FPU rounds up), so a cell's x stretches by
//     its row's quantised 1/cos; plane bits as above.

/** The four tables at the head of a MOBB 3.0 GeoGemGrid, and where cells begin. */
export function readTables97(b: Uint8Array): { tables: HuffTable[]; size: number } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tables: HuffTable[] = [];
  let o = 0;
  for (let i = 0; i < 4; i++) {
    const size = v.getUint32(o, true);
    const t = o + 4;
    if (t + size > b.length) throw new MadError(`table ${String(i)} runs past its data`);
    const entry = v.getUint32(t, true);
    if ((entry - 4) % 12 !== 0 || entry + 16 > size)
      throw new MadError(`table ${String(i)}: bad entry row ${String(entry)}`);
    const rows = (entry - 4) / 12 + 1;
    const limit = new Uint32Array(rows);
    const base = new Int32Array(rows);
    const len = new Uint8Array(rows);
    for (let r = 0; r < rows; r++) {
      limit[r] = v.getUint32(t + 4 + 12 * r, true);
      base[r] = v.getInt32(t + 8 + 12 * r, true);
      const l = v.getUint32(t + 12 + 12 * r, true);
      if (l < 1 || l > 32) throw new MadError(`table ${String(i)}: code length ${String(l)}`);
      len[r] = l;
    }
    const nsym = Math.floor((size - entry - 16) / 2);
    const symbols = new Uint16Array(nsym);
    for (let k = 0; k < nsym; k++) symbols[k] = v.getUint16(t + entry + 16 + 2 * k, true);
    tables.push({ limit, base, len, symbols });
    o = t + size;
  }
  return { tables, size: o };
}

/** GeoDraw (HD): 31-byte MOBB 2.0 or 41-byte MOBB 3.0 records whose first byte is the kind (0 = point). */
export function readDrawKinds(b: Uint8Array, stride: 31 | 41 = 41): Uint8Array {
  if (b.length % stride !== 0)
    throw new MadError(`GeoDraw is ${String(b.length)} bytes, not ${String(stride)} × n`);
  const out = new Uint8Array(b.length / stride);
  for (let i = 0; i < out.length; i++) out[i] = b[stride * i] ?? 0;
  return out;
}

export interface GeometryCell97 {
  /** How many times each copy code (0x4ad–0x4b0) fired. */
  copies: [number, number, number, number];
  geometries: number;
  parts: Part[];
  vertices: number;
  /** Bytes the cell used, rounded up to a word as the engine advances. */
  used: number;
}

function readGeometryRuns(byte: () => number) {
  let N = byte();
  if (N & 0x80) N = ((N << 8) | byte()) & 0x7fff;
  // Object runs (0x11007870).
  const geo: Array<[number, number]> = [];
  let obj = 0;
  let sub = 0;
  while (geo.length < N) {
    const c = byte();
    const x = c & 0x1f;
    let run = 0;
    switch (c & 0xe0) {
      case 0x00:
        obj += 1 + x;
        sub = 0;
        break;
      case 0x20:
        obj += 1 + (x << 8) + byte();
        sub = 0;
        break;
      case 0x40: {
        const b1 = byte();
        obj += 1 + (x * 0x100 + b1) * 0x100 + byte();
        sub = 0;
        break;
      }
      case 0x60: {
        const v = (byte() << 16) | (byte() << 8) | byte();
        obj += x * 0x1000000 + 1 + v;
        sub = 0;
        break;
      }
      case 0x80:
        sub += 1 + x;
        break;
      case 0xa0:
        sub += 1 + (x << 8) + byte();
        break;
      case 0xc0:
        run = x + 1;
        break;
      default:
        run = (x << 8) + 1 + byte();
    }
    for (let k = 0; k < run; k++) geo.push([obj, sub++]);
  }
  if (geo.length !== N)
    throw new MadError(`object runs give ${String(geo.length)}, want ${String(N)}`);
  return geo;
}

/** One MOBB 3.0 GeoGemGrid cell (0x110074df). `xy` holds (b, a) = (x, y) per vertex. */
export function readGeometryCell97(
  tables: HuffTable[],
  kinds: Uint8Array,
  data: Uint8Array,
): GeometryCell97 {
  const [t0, t1, t2, t3] = tables;
  if (!t0 || !t1 || !t2 || !t3) throw new MadError("four tables needed");
  let p = 0;
  const byte = () => {
    const x = data[p++];
    if (x === undefined) throw new MadError("cell header runs out");
    return x;
  };
  const geo = readGeometryRuns(byte);
  const N = geo.length;
  // The bit stream starts at the next byte.
  const start = p;
  const rest = data.subarray(start);
  const padded = new Uint8Array(Math.ceil(rest.length / 4) * 4 + 8);
  padded.set(rest);
  const b = new CellBits(padded);
  const sym = (t: HuffTable) => b.symbol(t);
  // Part counts.
  const partCounts: number[] = [];
  while (partCounts.length < N) {
    const v = sym(t0);
    if (v === 0xff) {
      const k = sym(t0) + 3;
      for (let i = 0; i < k; i++) partCounts.push(1);
    } else if (v === 0xfe) {
      const hi = sym(t0);
      partCounts.push(hi * 0x100 + sym(t0) + 1);
    } else partCounts.push(v + 1);
  }
  if (partCounts.length !== N)
    throw new MadError(
      `part counts give ${String(partCounts.length)} geometries, want ${String(N)}`,
    );
  let nParts = 0;
  for (const c of partCounts) nParts += c;
  // Types.
  const types: number[] = [];
  while (types.length < nParts) {
    const v = sym(t1);
    if (v === 0x7ff) {
      const n = (sym(t1) & 0xffff) + 1;
      const t = sym(t1);
      for (let i = 0; i < n; i++) types.push(t);
    } else types.push(v);
  }
  if (types.length !== nParts)
    throw new MadError(`types give ${String(types.length)}, want ${String(nParts)}`);
  // Vertex counts.
  const nv: number[] = [];
  let P = 0;
  for (const t of types) {
    if (t >= kinds.length) throw new MadError(`type ${String(t)} of ${String(kinds.length)}`);
    const k = kinds[t] ? sym(t2) & 0xffff : 1;
    nv.push(k);
    P += k;
  }
  // Coordinates.
  const xs = new Int32Array(P);
  const ys = new Int32Array(P);
  const st = { pa: 0, a: 0, pb: 0, b: 0 };
  const step = (prev: number, acc: number, v: number): [number, number] => {
    if (v > 0x3f) return [acc, v - 0x40];
    let d = acc - prev;
    if (d > 4) d = 4;
    if (d < -4) d = -4;
    return [acc, ((d + v - 0x20 + acc) << 16) >> 16];
  };
  let n = 0;
  const copies: [number, number, number, number] = [0, 0, 0, 0];
  while (n < P) {
    const s = sym(t3);
    if (s < 0x4ad) {
      [st.pa, st.a] = step(st.pa, st.a, s);
      [st.pb, st.b] = step(st.pb, st.b, sym(t3));
      ys[n] = st.a;
      xs[n] = st.b;
      n++;
    } else if (s <= 0x4b0) {
      copies[s - 0x4ad] = (copies[s - 0x4ad] ?? 0) + 1;
      const wide = s === 0x4ad || s === 0x4af;
      const d = b.read(wide ? 16 : 10);
      const len = b.read(wide ? 8 : 5) + 3;
      if (n + len > P) throw new MadError("copy past the vertex count");
      if (s <= 0x4ae) {
        const src = n - d - len;
        if (src < 0) throw new MadError("copy before the cell");
        for (let j = 0; j < len; j++) {
          xs[n + j] = xs[src + j] ?? 0;
          ys[n + j] = ys[src + j] ?? 0;
        }
      } else {
        for (let j = 0; j < len; j++) {
          const src = n - d - 1 - j;
          if (src < 0) throw new MadError("copy before the cell");
          xs[n + j] = xs[src] ?? 0;
          ys[n + j] = ys[src] ?? 0;
        }
      }
      n += len;
    } else throw new MadError(`coordinate symbol ${s.toString(16)}`);
  }
  const used = start + Math.floor((Math.floor((b.pos + 7) / 8) + 3) / 4) * 4;
  const parts: Part[] = [];
  let g = 0;
  let left = partCounts[0] ?? 0;
  let vi = 0;
  for (let k = 0; k < nParts; k++) {
    while (left === 0) left = partCounts[++g] ?? 0;
    left--;
    const [object, s] = geo[g] ?? [0, 0];
    const c = nv[k] ?? 0;
    const xy = new Int32Array(2 * c);
    for (let j = 0; j < c; j++) {
      xy[2 * j] = xs[vi + j] ?? 0;
      xy[2 * j + 1] = ys[vi + j] ?? 0;
    }
    vi += c;
    parts.push({ geometry: g, object, sub: s, type: types[k] ?? 0, xy });
  }
  return { copies, geometries: N, parts, vertices: P, used };
}

/** Inflated MOBB 2.0 geometry (MapObj01 0x11015023). Coordinates persist across parts. */
export function readGeometryCell96(kinds: Uint8Array, data: Uint8Array) {
  const reader = new Bytes97(data);
  const byte = () => reader.u8();
  const geo = readGeometryRuns(byte);
  const counts: number[] = [];
  let partCount = 0;
  while (counts.length < geo.length) {
    const c = byte();
    if (c < 128) {
      for (let i = 0; i <= c; i++) counts.push(1);
      partCount += c + 1;
    } else {
      const count = 1 + (c < 192 ? c & 63 : (c & 63) * 256 + byte());
      counts.push(count);
      partCount += count;
    }
  }
  if (counts.length !== geo.length) throw new MadError("geometry count overrun");
  const types: number[] = [];
  while (types.length < partCount) {
    let type = byte();
    let count = 1;
    if (type === 255) {
      count = byte() + 1;
      type = byte();
    }
    if (type >= 248) type = ((type & 7) << 8) + byte();
    if (type >= kinds.length) throw new MadError("unknown geometry type");
    for (let i = 0; i < count; i++) types.push(type);
  }
  if (types.length !== partCount) throw new MadError("geometry type overrun");
  // A byte below 144 packs two base-12 counts, skipping intervening point parts.
  const lengths: number[] = [];
  let pending: number | undefined;
  for (const type of types) {
    const kind = kinds[type];
    if (kind === 0) {
      lengths.push(1);
      continue;
    }
    let delta = pending;
    pending = undefined;
    if (delta === undefined) {
      const c = byte();
      if (c < 144) {
        delta = Math.floor(c / 12);
        pending = c % 12;
      } else if (c < 255) delta = c - 144;
      else {
        const hi = byte();
        delta = 111 + (hi < 224 ? hi : ((hi & 31) << 8) + byte());
      }
    }
    lengths.push(delta + (kind === 2 ? 2 : kind === 3 ? 3 : 1));
  }
  if (pending !== undefined) throw new MadError("unpaired vertex count");
  const parts: Part[] = [];
  let x = 0;
  let y = 0;
  let vertices = 0;
  for (const [geometry, [object, sub]] of geo.entries()) {
    for (let i = 0; i < (counts[geometry] ?? 0); i++) {
      const type = types[parts.length] ?? 0;
      const count = lengths[parts.length] ?? 0;
      const xy = new Int32Array(2 * count);
      for (let j = 0; j < xy.length; j += 2) {
        const c = byte();
        const hi = c >> 4;
        const lo = c & 15;
        if (hi === 8) {
          const absolute = (lo << 16) + byte() + (byte() << 8);
          x = absolute >> 10;
          y = absolute & 1023;
        } else if (lo === 8) {
          const pair = ((hi > 8 ? hi - 1 : hi) << 8) + byte();
          const dx = Math.floor(pair / 61);
          const dy = pair % 61;
          x += dx > 30 ? 30 - dx : dx;
          y += dy > 30 ? 30 - dy : dy;
        } else {
          x += hi > 7 ? hi - 16 : hi;
          y += lo > 7 ? lo - 16 : lo;
        }
        xy[j] = x;
        xy[j + 1] = y;
      }
      vertices += count;
      parts.push({ geometry, object, sub, type, xy });
    }
  }
  if (reader.p !== data.length) throw new MadError("trailing geometry bytes");
  return { parts, vertices, used: reader.p };
}

/** Last encoded column on a cosine-scaled row (MOBB 3.0 and 0x1f46). */
export function rowWidth97(p: CellPlace, y: number): number {
  const f = Math.PI / 2 / p.n;
  return Math.ceil(1023 * Math.cos(p.row * f + (y * f) / 1023));
}

/**
 * Cell-local (x, y) → [lon, lat] for MOBB 3.0 (0x1100a930, 0x11007b90). The
 * in-cell x is divided by ceil(1023·cos lat)/1023: 0x11007b90 sets the FPU
 * to round up (`_controlfp(0x200, 0x300)`) before its `frndint`, so with
 * round-to-nearest half of the east–west cell edges miss by one unit.
 */
export function toLonLat97(p: CellPlace, x: number, y: number): [number, number] {
  const f = Math.PI / 2 / p.n;
  const lat = p.row * f + (y * f) / 1023;
  const k = rowWidth97(p, y) / 1023;
  const lonQ = ((p.col * f + (x * f) / 1023 / k) * 180) / Math.PI;
  const latQ = (lat * 180) / Math.PI;
  const pl = p.plane & 3;
  const lon = pl === 0 ? lonQ : pl === 1 ? 180 - lonQ : pl === 2 ? -lonQ : lonQ - 180;
  return [lon, p.plane & 4 ? -latQ : latQ];
}

/** Select the vertex projection for the 48-byte-directory formats. */
export function modernProjection(version: number): typeof toLonLat {
  if (version === 0x1f46) return toLonLat97;
  if (version === 0x2329 || version === 0x2711) return toLonLat;
  throw new MadError("Unknown modern projection for version " + version.toString(16));
}

/** GeoFaceScale (MOBB 3.0): 5-byte level records, u16 max/1000, u16 min/1000, u8 shift. */
export function readLevels97(b: Uint8Array): Level[] {
  if (b.length % 5 !== 0) throw new MadError(`GeoFaceScale is ${String(b.length)} bytes`);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Level[] = [];
  let first = 0;
  for (let k = 0; k < b.length / 5; k++) {
    const n = 2 ** (b[5 * k + 4] ?? 0);
    out.push({
      level: k,
      first,
      last: first + 8 * n * n - 1,
      n,
      maxScale: v.getUint16(5 * k, true) * 1000,
      minScale: v.getUint16(5 * k + 2, true) * 1000,
    });
    first += 8 * n * n;
  }
  return out;
}

// ---------------------------------------------------------------- labels (GeoTag)

export interface LabelGroup {
  /** The label group (s3): its `GeoTagDirType` row names the geometry the references index. */
  group: number;
  labels: Array<{
    text: string;
    /** Part indices inside that group's geometry. */ refs: number[];
    style: number;
    /** One-based indexes into GeoTagDirType.words (zero is absent). */
    type: number;
    prefix: number;
    suffix: number;
  }>;
}

/**
 * One GeoTag block (the reader at 0x60125400): two u16 preamble lists, K
 * groups (u16 group id, u16 label count), then per label three u16 columns,
 * a byte text length, the text as u16 characters (codes below 0x20 are
 * shield markers), a u16 reference count, the u16 references, and a byte
 * style. A reference is a part index within the cell's geometry for that
 * group's road category: `GeoTagDirType`'s table names it per group as (object, sub)
 * (`readTagDirType`; spec § 5.3).
 */
export function readLabelCell(cb: Codebook, data: Uint8Array): LabelGroup[] {
  const b = new CellBits(data);
  const S = (k: number, n: number) => section(cb, b, k, n).values;
  for (const k of [0, 1]) {
    const n = S(k, 1)[0] ?? 0;
    if (n) S(k, n);
  }
  const K = S(2, 1)[0] ?? 0;
  const groupIds = S(3, K);
  const counts = S(4, K);
  let n = 0;
  for (const c of counts) n += c;
  const type = S(5, n);
  const prefix = S(6, n);
  const suffix = S(7, n);
  const lens = S(8, n);
  let chars = 0;
  for (const x of lens) chars += x & 0xff;
  const text = S(9, chars);
  const refCounts = S(10, n);
  let nRefs = 0;
  for (const x of refCounts) nRefs += x;
  const refs = S(11, nRefs);
  const style = S(12, n);
  if (b.pos > b.bits || b.pos <= b.bits - 32)
    throw new MadError(`label cell ends at bit ${String(b.pos)} of ${String(b.bits)}`);
  const out: LabelGroup[] = [];
  let li = 0;
  let ci = 0;
  let ri = 0;
  for (let k = 0; k < K; k++) {
    const g: LabelGroup = { group: groupIds[k] ?? 0, labels: [] };
    for (let j = 0; j < (counts[k] ?? 0); j++, li++) {
      const len = (lens[li] ?? 0) & 0xff;
      const rc = refCounts[li] ?? 0;
      g.labels.push({
        text: String.fromCharCode(...text.subarray(ci, ci + len)),
        refs: Array.from(refs.subarray(ri, ri + rc)),
        type: type[li] ?? 0,
        prefix: prefix[li] ?? 0,
        suffix: suffix[li] ?? 0,
        style: (style[li] ?? 0) & 0xff,
      });
      ci += len;
      ri += rc;
    }
    out.push(g);
  }
  return out;
}

// ---------------------------------------------------------------- MOBB 2.0/3.0 compressed blocks

/**
 * One block of a MOBB 2.0/3.0 stream flagged 2 (GeoObjGrid, GeoTag, and
 * 1996's GeoGemGrid), as `mapobj03.dll` reads it: a block over 0x8000 bytes
 * is stored as is (0x11003c91); anything else is a raw deflate stream
 * (0x11016f9e → 0x11021503). MOBB 3.0's stored blocks carry only LEN, never
 * NLEN (0x11021a00); MOBB 2.0's are standard. Every block must end exactly
 * at its last byte.
 */
export function inflateBlock97(
  data: Uint8Array,
  inflateRaw: (b: Uint8Array) => { out: Uint8Array; used: number },
): Uint8Array {
  if (data.length > 0x8000) return data;
  if (((data[0] ?? 0) & 7) === 1) {
    // BFINAL with BTYPE 0. MOBB 3.0's stored block carries LEN only; a block
    // that also has NLEN (MOBB 2.0's) is a standard one and inflates below.
    const len = (data[1] ?? 0) | ((data[2] ?? 0) << 8);
    if (3 + len === data.length) return data.subarray(3);
  }
  const { out, used } = inflateRaw(data);
  if (used !== data.length)
    throw new MadError(`deflate ends at byte ${String(used)} of ${String(data.length)}`);
  return out;
}

/** Shared byte reader for the MOBB 3.0 byte-coded cells. */
class Bytes97 {
  p = 0;
  constructor(readonly d: Uint8Array) {}
  u8(): number {
    const x = this.d[this.p++];
    if (x === undefined) throw new MadError("cell runs out");
    return x;
  }
  /** 0x110074a2: one byte, or 0x80 set: a big-endian u16 & 0x7fff. */
  n15(): number {
    const c = this.u8();
    return c & 0x80 ? ((c << 8) | this.u8()) & 0x7fff : c;
  }
  /** 0x1102f1fd: one byte, or the top two bits set: a big-endian u16 & 0x3fff. */
  n14(): number {
    const c = this.u8();
    return (c & 0xc0) === 0xc0 ? ((c << 8) | this.u8()) & 0x3fff : c;
  }
  cstr(): string {
    let s = "";
    for (;;) {
      const c = this.u8();
      if (!c) return s;
      s += String.fromCharCode(c);
    }
  }
}

export interface TagDirType97 {
  /** Direction and street-type abbreviations ("N", "Ave", …), in file order. */
  words: string[];
  /** Per label group: the geometry its references index, as (object, sub). */
  groups: Array<{ object: number; sub: number }>;
}

/**
 * `GeoTagDirType` (MOBB 2.0/3.0, read by 0x110206b4): a 4-byte tag, a u16
 * byte length of NUL-terminated words, the words, a byte group count, then
 * per group a u32 object and u16 sub: the geometry (object, sub) whose parts
 * a label of that group references (0x1102f32a copies the 6 bytes into the
 * group). The stream must end exactly after the last group.
 */
export function readTagDirType97(b: Uint8Array): TagDirType97 {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 7) throw new MadError("GeoTagDirType too short");
  const len = v.getUint16(4, true);
  const words: string[] = [];
  let p = 6;
  const end = 6 + len;
  while (p < end) {
    let w = "";
    while (p < end && b[p]) w += String.fromCharCode(b[p++] ?? 0);
    if (b[p] !== 0) throw new MadError("GeoTagDirType word runs past its block");
    p++;
    words.push(w);
  }
  const n = b[p++] ?? 0;
  const groups: TagDirType97["groups"] = [];
  for (let i = 0; i < n; i++, p += 6)
    groups.push({ object: v.getUint32(p, true), sub: v.getUint16(p + 4, true) });
  if (p !== b.length)
    throw new MadError(`GeoTagDirType ends at ${String(p)} of ${String(b.length)}`);
  return { words, groups };
}

export interface ObjectRow97 {
  name: string;
  /** The row's u32 (an external id). */
  id: number;
  /** Flag 8's byte, or null. */
  extra: number | null;
  /** Flag 2's u16 and 8-byte point, as [u16, x, y], or null. */
  anchor: [number, number, number] | null;
  /** Flag 4: the outline's rings, each its point count. */
  rings: number[];
}

/**
 * One inflated MOBB 2.0/3.0 GeoObjGrid block (0x11009b5b): a header (0x11009ada)
 * of a row count (`n15`), the names' total size with NULs (0x11009b1d: one
 * byte, 0x80 → a u16 & 0x3fff, 0xc0 → three bytes & 0x3fffff), a ring count
 * (`n15`) and, when that is not 0, a point count (`n15`). Then each row
 * (0x110099cb): a byte below 0xf0 is the name length, else its low nibble
 * is the flags and the next byte the length; the name; a u32; flag 8 a
 * byte; flag 2 a u16 and an 8-byte point; flag 4 a byte whose low 7 bits
 * count rings, a 4-byte header per ring (u16 point count at +2), then 8
 * bytes per point. Every count must agree with the header and the block
 * must end at its last byte.
 */
export function readObjectCell97(data: Uint8Array, version: 2 | 3 = 3): ObjectRow97[] {
  const r = new Bytes97(data);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const rows = r.n15();
  const c0 = r.u8();
  let strBytes = c0;
  if ((c0 & 0xc0) === 0x80) strBytes = ((c0 << 8) | r.u8()) & 0x3fff;
  else if ((c0 & 0xc0) === 0xc0) strBytes = ((c0 << 16) | (r.u8() << 8) | r.u8()) & 0x3fffff;
  const nRings = r.n15();
  const nPoints = nRings ? r.n15() : 0;
  const out: ObjectRow97[] = [];
  let names = 0;
  let rings = 0;
  let points = 0;
  for (let i = 0; i < rows; i++) {
    let len = r.u8();
    let flags = 0;
    if (len >= 0xf0) {
      flags = len & 0x0f;
      len = r.u8();
    }
    // MapObj01 0x11011266 reads the external id only with flag 1.
    const hasId = version === 3 || !!(flags & 1);
    if (r.p + len + (hasId ? 4 : 0) > data.length) throw new MadError("object row runs out");
    let name = "";
    for (let k = 0; k < len; k++) name += String.fromCharCode(data[r.p + k] ?? 0);
    r.p += len;
    names += len + 1;
    const id = hasId ? v.getUint32(r.p, true) : 0;
    if (hasId) r.p += 4;
    const extra = flags & 8 ? r.u8() : null;
    let anchor: ObjectRow97["anchor"] = null;
    if (flags & 2) {
      if (r.p + 10 > data.length) throw new MadError("object anchor runs out");
      anchor = [v.getUint16(r.p, true), v.getUint32(r.p + 2, true), v.getUint32(r.p + 6, true)];
      r.p += 10;
    }
    const ringPoints: number[] = [];
    if (flags & 4) {
      const n = r.u8() & 0x7f;
      let pts = 0;
      for (let k = 0; k < n; k++) {
        if (r.p + 4 > data.length) throw new MadError("ring header runs out");
        const c = v.getUint16(r.p + 2, true);
        ringPoints.push(c);
        pts += c;
        r.p += 4;
      }
      r.p += 8 * pts;
      if (r.p > data.length) throw new MadError("ring points run out");
      rings += n;
      points += pts;
    }
    out.push({ name, id, extra, anchor, rings: ringPoints });
  }
  if (names !== strBytes)
    throw new MadError(`names take ${String(names)} bytes, header says ${String(strBytes)}`);
  if (rings !== nRings || points !== nPoints)
    throw new MadError(
      `rings ${String(rings)}/${String(points)}, header ${String(nRings)}/${String(nPoints)}`,
    );
  if (r.p !== data.length)
    throw new MadError(`object cell ends at byte ${String(r.p)} of ${String(data.length)}`);
  return out;
}

export interface LabelGroup97 {
  /** The group's byte (0x1102f32a): an index into the engine's label-style table. */
  group: number;
  labels: Array<{ text: string; a: number; b: number; refs: number[] }>;
}

/**
 * One inflated MOBB 3.0 GeoTag block (0x1102f51c): a name count (`n15`) and
 * that many NUL-terminated names; a byte group count; per group a byte (the
 * style index) and a label count (`n14`); per label (0x1102f110) a name index
 * (`n15`), two bytes, a reference count (`n14`) and the references, each a
 * byte: low 6 bits (14 with 0x40 and a second byte); with 0x80 the cursor
 * skips that many and one reference follows, else that many consecutive
 * references follow; the cursor runs on across the label.
 */
export function readLabelCell97(data: Uint8Array): LabelGroup97[] {
  const r = new Bytes97(data);
  const names: string[] = [];
  const n = r.n15();
  for (let i = 0; i < n; i++) names.push(r.cstr());
  const G = r.u8();
  const out: LabelGroup97[] = [];
  for (let g = 0; g < G; g++) {
    const group = r.u8();
    const count = r.n14();
    const labels: LabelGroup97["labels"] = [];
    for (let j = 0; j < count; j++) {
      const ni = r.n15();
      const text = names[ni];
      if (text === undefined) throw new MadError(`name ${String(ni)} of ${String(n)}`);
      const a = r.u8();
      const b = r.u8();
      const total = r.n14();
      const refs: number[] = [];
      let cur = 0;
      while (refs.length < total) {
        const c = r.u8();
        let v = c & 0x3f;
        if (c & 0x40) v = (v << 8) | r.u8();
        let k = v;
        if (c & 0x80) {
          cur += v;
          k = 1;
        }
        for (let i = 0; i < k; i++) refs.push(cur++);
      }
      if (refs.length !== total)
        throw new MadError(`label gives ${String(refs.length)} references, want ${String(total)}`);
      labels.push({ text, a, b, refs });
    }
    out.push({ group, labels });
  }
  if (r.p !== data.length)
    throw new MadError(`label cell ends at byte ${String(r.p)} of ${String(data.length)}`);
  return out;
}

/**
 * `GeoTagDirType` of the 0x2711 container (2004+): the same layout as MOBB
 * 3.0's (`readTagDirType97`), but the words block is a u16 word count and
 * NUL-terminated UTF-16 words. The trailing table is again one (u32 object,
 * u16 sub) per label group: the geometry a group's references index.
 */
export function readTagDirType(b: Uint8Array): TagDirType97 {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 9) throw new MadError("GeoTagDirType too short");
  const len = v.getUint16(4, true);
  const end = 6 + len;
  const count = v.getUint16(6, true);
  const words: string[] = [];
  let p = 8;
  for (let i = 0; i < count; i++) {
    let w = "";
    for (;;) {
      if (p + 2 > end) throw new MadError("GeoTagDirType word runs past its block");
      const c = v.getUint16(p, true);
      p += 2;
      if (!c) break;
      w += String.fromCharCode(c);
    }
    words.push(w);
  }
  if (p !== end)
    throw new MadError(`GeoTagDirType words end at ${String(p)}, block at ${String(end)}`);
  const n = b[p++] ?? 0;
  const groups: TagDirType97["groups"] = [];
  for (let i = 0; i < n; i++, p += 6)
    groups.push({ object: v.getUint32(p, true), sub: v.getUint16(p + 4, true) });
  if (p !== b.length)
    throw new MadError(`GeoTagDirType ends at ${String(p)} of ${String(b.length)}`);
  return { words, groups };
}

// ---------------------------------------------------------------- street names (GeoStreetBody)

export interface StreetName {
  name: string;
  /** Level-9 cells the name occurs in. Each pair selects a country geometry and counts its consecutive NP rows. */
  cells: Array<{ cell: number; refs: Array<[number, number]> }>;
}

/**
 * One GeoStreetBody<geoid> block (the reader at 0x601334b5): N names
 * front-coded (keep-prefix bytes in section 9, new-character counts in 10,
 * characters in 11); per name a count of cells (1), the cells as u32
 * (2–5), per cell a count (6) of (s7, s8) u16 pairs (7, 8).
 */
export function readStreetNames(cb: Codebook, data: Uint8Array): StreetName[] {
  const b = new CellBits(data);
  const S = (k: number, n: number) => section(cb, b, k, n).values;
  const N = S(0, 1)[0] ?? 0;
  const cellCounts = S(1, N);
  let T = 0;
  for (const x of cellCounts) T += x;
  const cells = u32Column(cb, b, 2, T);
  const pairCounts = S(6, T);
  let P = 0;
  for (const x of pairCounts) P += x;
  const s7 = S(7, P);
  const s8 = S(8, P);
  const keep = new Uint16Array(N);
  if (N > 1) keep.set(S(9, N - 1), 1);
  const add = S(10, N);
  let C = 0;
  for (const x of add) C += x & 0xff;
  const chars = section(cb, b, 11, C).values;
  if (b.pos > b.bits || b.pos <= b.bits - 32)
    throw new MadError(`street-name cell ends at bit ${String(b.pos)} of ${String(b.bits)}`);
  const out: StreetName[] = [];
  let prev = "";
  let ci = 0;
  let ti = 0;
  let pi = 0;
  for (let i = 0; i < N; i++) {
    const k = (keep[i] ?? 0) & 0xff;
    const a = (add[i] ?? 0) & 0xff;
    if (k > prev.length)
      throw new MadError(`name ${String(i)} keeps ${String(k)} of ${String(prev.length)}`);
    const name =
      prev.slice(0, k) +
      Array.from(chars.subarray(ci, ci + a), (c) => String.fromCharCode(c & 0xff)).join("");
    ci += a;
    prev = name;
    const entry: StreetName = { name, cells: [] };
    for (let j = 0; j < (cellCounts[i] ?? 0); j++, ti++) {
      const refs: Array<[number, number]> = [];
      for (let q = 0; q < (pairCounts[ti] ?? 0); q++, pi++) refs.push([s7[pi] ?? 0, s8[pi] ?? 0]);
      entry.cells.push({ cell: cells[ti] ?? 0, refs });
    }
    out.push(entry);
  }
  return out;
}

/** The compact US grid in Streets & Trips 2005 (MOBB110.dll, 0x60125e70).
 * Body names supply the cell, geometry and number of consecutive rows.
 * The row selects a part and a vertex span within it. The two locality
 * indexes address GeoStCountryData's five-byte ZIP/place/state table.
 */
export interface USStreetPiece {
  part: number;
  first: number;
  count: number;
  prefix: number;
  type: number;
  suffix: number;
  a: { from: number; to: number; locality: number };
  b: { from: number; to: number; locality: number };
}

export function readUSStreetPieces(cb: Codebook, data: Uint8Array): USStreetPiece[] {
  if (cb.descriptors.length !== 17) throw new MadError("expected compact street pieces");
  const bits = new CellBits(data);
  const S = (k: number, n: number) => section(cb, bits, k, n).values;
  const n = S(0, 1)[0] ?? 0;
  const part = S(1, n),
    first = S(2, n),
    count = S(3, n);
  const prefix = S(4, n),
    type = S(5, n),
    suffix = S(6, n);
  const hundreds = S(7, n),
    units = S(8, n),
    endDelta = S(9, n),
    endUnits = S(10, n);
  const locality = S(11, n),
    otherDelta = S(12, n);
  const absent = 0xfa00;
  let explicit = 0;
  for (const delta of otherDelta) if (delta !== absent) explicit++;
  const extra = (k: number) => (explicit ? S(k, explicit) : new Uint16Array());
  const otherUnits = extra(13),
    otherEnd = extra(14),
    otherEndUnits = extra(15);
  const otherLocality = S(16, n);
  if (bits.pos > bits.bits || bits.pos <= bits.bits - 32)
    throw new MadError(`street-piece cell ends at bit ${String(bits.pos)} of ${String(bits.bits)}`);
  // MOBB110 0x60125c10 and 0x60125ce0: both 0 and 1 encode zero.
  const delta = (x: number) => (x & 1 ? -(x >>> 1) : x >>> 1);
  const rows: USStreetPiece[] = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const h = atIndex(hundreds, i);
    const from = 100 * h + (atIndex(units, i) & 255);
    const to = 100 * (h + delta(atIndex(endDelta, i))) + (atIndex(endUnits, i) & 255);
    let otherFrom = from,
      otherTo = to;
    if (otherDelta[i] !== absent) {
      const otherH = h + delta(atIndex(otherDelta, i));
      otherFrom = 100 * otherH + (atIndex(otherUnits, j) & 255);
      otherTo =
        100 * (Math.trunc(otherFrom / 100) + delta(atIndex(otherEnd, j))) +
        (atIndex(otherEndUnits, j) & 255);
      j++;
    } else if ((from & 1) === (to & 1) && (from || to)) {
      const adjustment = from & 1 ? -1 : 1;
      otherFrom += adjustment;
      otherTo += adjustment;
    }
    rows.push({
      part: atIndex(part, i),
      first: atIndex(first, i),
      count: atIndex(count, i),
      prefix: atIndex(prefix, i),
      type: atIndex(type, i),
      suffix: atIndex(suffix, i),
      a: { from, to, locality: atIndex(locality, i) },
      b: {
        from: otherFrom,
        to: otherTo,
        locality: otherLocality[i] === absent ? atIndex(locality, i) : atIndex(otherLocality, i),
      },
    });
  }
  return rows;
}

/**
 * One GeoStreetNP<geoid> block (the reader at 0x60134390): N rows of street
 * pieces with house-number ranges (0x60133da0/0x60133e30 combine hundreds
 * and units, zigzag offsets and the odd/even rules). Only the framing is
 * checked here: the columns are decoded and the block must end exactly.
 */
export function readStreetPieces(cb: Codebook, data: Uint8Array): number {
  if (cb.descriptors.length === 17) return readUSStreetPieces(cb, data).length;
  if (cb.descriptors.length !== 30) throw new MadError("unknown street-piece layout");
  const b = new CellBits(data);
  const S = (k: number, n: number) => section(cb, b, k, n).values;
  const N = S(0, 1)[0] ?? 0;
  for (let k = 1; k <= 11; k++) S(k, N);
  S(12, N);
  S(13, N);
  u32Column(cb, b, 14, N);
  const c18 = S(18, N);
  let M = 0;
  for (const x of c18) if (x !== 0xfa00) M++;
  if (M) {
    S(19, M);
    S(20, M);
    S(21, M);
  }
  for (const k of [22, 23, 24]) S(k, N);
  u32Column(cb, b, 25, N);
  S(29, N);
  if (b.pos > b.bits || b.pos <= b.bits - 32)
    throw new MadError(`street-piece cell ends at bit ${String(b.pos)} of ${String(b.bits)}`);
  return N;
}

// ---- GeoStreetFind (MOBB 3.0, Expedia Streets 98): the address index ----

/** A front-coded name list of `GeoStreetFindLookup` ("FLNI"), as read by 0x11003e10. */
export interface NameList97 {
  names: string[];
  /** Per name its varint payload (the street list: its chunk's byte length), else 0. */
  payload: Uint32Array;
  /** Per 4 KiB block: its u32 (the street list: the GeoStreetFind offset of its first chunk). */
  blockStart: number[];
}

export interface StreetFindLookup97 {
  /** The 6-byte (u32 object, u16 sub) table a record's geometry byte indexes (`this+0x158`). */
  geometries: Array<{ object: number; sub: number }>;
  /** Street types ("Aly", "Ave", …): index 0 is empty. */
  types: string[];
  /** Directions ("N", "NE", …): index 0 is empty. */
  dirs: string[];
  /** State abbreviations: index 0 is empty. */
  states: string[];
  /** Place (city) names: index 0 is empty. */
  places: string[];
  /** Street names in byte order, each with its GeoStreetFind byte range. */
  streets: { names: string[]; offset: Float64Array; length: Uint32Array };
}

/** 0x11009b1d: one byte below 0x80, 0x80 → a big-endian u16 & 0x3fff, 0xc0 → three bytes & 0x3fffff. */
function v22(b: Uint8Array, p: { p: number }): number {
  const c = b[p.p++];
  if (c === undefined) throw new MadError("varint runs out");
  if (c < 0x80) return c;
  const c1 = b[p.p++] ?? 0;
  if ((c & 0xc0) === 0x80) return ((c << 8) | c1) & 0x3fff;
  return ((c << 16) | (c1 << 8) | (b[p.p++] ?? 0)) & 0x3fffff;
}

/**
 * One FLNI name list (0x11003e10): a 32-byte header (u32 "FLNI", u32 0,
 * u32 data offset, u32 last id, u32 block count, u32 bytes of block-first
 * names, u32, u32), a u32 last id per block, the blocks' first names
 * (NUL-terminated), then 4 KiB blocks (0x110041bf). A block is a u32 and
 * entries (0x11003d78): a byte (high nibble: characters kept from the
 * previous name; low nibble: new characters, 15 → the next byte), the new
 * characters, and with `payload` a varint; 0xff ends the block. Every
 * block must hold exactly the ids its last-id entry gives.
 */
export function readNameList97(b: Uint8Array, off: number, payload: boolean | "u32"): NameList97 {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint32(off, true) !== 0x494e4c46) throw new MadError(`no FLNI at ${String(off)}`);
  const dataOff = v.getUint32(off + 8, true);
  const lastId = v.getUint32(off + 12, true);
  const nBlocks = v.getUint32(off + 16, true);
  const firstBytes = v.getUint32(off + 20, true);
  if (dataOff !== 32 + 4 * nBlocks + firstBytes)
    throw new MadError(
      `FLNI at ${String(off)}: data offset ${String(dataOff)} does not follow its index`,
    );
  const firsts: string[] = [];
  for (let p = off + 32 + 4 * nBlocks; p < off + dataOff; ) {
    let s = "";
    while (b[p]) s += String.fromCharCode(b[p++] ?? 0);
    p++;
    firsts.push(s);
  }
  if (firsts.length !== nBlocks)
    throw new MadError(
      `FLNI at ${String(off)}: ${String(firsts.length)} first names for ${String(nBlocks)} blocks`,
    );
  const names: string[] = [];
  const pay: number[] = [];
  const blockStart: number[] = [];
  let prevLast = -1;
  for (let bi = 0; bi < nBlocks; bi++) {
    const base = off + dataOff + bi * 0x1000;
    if (base + 4 > b.length) throw new MadError("FLNI block past the stream");
    blockStart.push(v.getUint32(base, true));
    const last = v.getUint32(off + 32 + 4 * bi, true);
    const cur = { p: base + 4 };
    let name = "";
    let n = 0;
    for (;;) {
      const c = b[cur.p++];
      if (c === undefined || cur.p > base + 0x1000) throw new MadError("FLNI block runs out");
      if (c === 0xff) break;
      const keep = c >> 4;
      let add = c & 15;
      if (add === 15) add = b[cur.p++] ?? 0;
      if (keep > name.length) throw new MadError("FLNI keeps more than the previous name");
      name = name.slice(0, keep) + latin1.decode(b.subarray(cur.p, cur.p + add));
      cur.p += add;
      if (payload === "u32") {
        pay.push(v.getUint32(cur.p, true));
        cur.p += 4;
      } else pay.push(payload ? v22(b, cur) : 0);
      // The index holds a prefix of each block's first name (0x110040de searches it).
      if (n === 0 && !name.toUpperCase().startsWith((firsts[bi] ?? "").toUpperCase()))
        throw new MadError(
          `FLNI block ${String(bi)} starts "${name}", index says "${firsts[bi] ?? ""}"`,
        );
      names.push(name);
      n++;
    }
    if (n !== last - prevLast)
      throw new MadError(
        `FLNI block ${String(bi)} holds ${String(n)} names, index says ${String(last - prevLast)}`,
      );
    prevLast = last;
  }
  if (prevLast !== lastId)
    throw new MadError(`FLNI ends at id ${String(prevLast)}, header says ${String(lastId)}`);
  return { names, payload: Uint32Array.from(pay), blockStart };
}

/**
 * `GeoStreetFindLookup` (0x1102c1a1): a 0x58-byte header of u32s (0x0deadace;
 * then offset and size of the geometry table, offsets of the street, place
 * and state name lists, a 0, offset and size of the street types, offset and
 * size of the directions, then zeros), the geometry table (8 bytes per entry in 2.0, 6 in 3.0), zero
 * padding, the NUL-separated types and directions, and the three FLNI lists.
 * The street list's payload is each street's chunk length: the chunks are
 * contiguous in name order from offset 0 (0x1102c2d0 adds them up from each
 * block's u32), and they must cover `streamSize` exactly.
 */
export function readStreetFindLookup97(
  b: Uint8Array,
  streamSize: number,
  version: 2 | 3 = 3,
): StreetFindLookup97 {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const h = (i: number) => v.getUint32(i * 4, true);
  if (h(0) !== 0x0deadace) throw new MadError("GeoStreetFindLookup: no 0x0deadace");
  for (let i = 11; i < 22; i++)
    if (h(i)) throw new MadError(`GeoStreetFindLookup header word ${String(i)} is not 0`);
  if (h(6)) throw new MadError("GeoStreetFindLookup header word 6 is not 0");
  const [gOff, gSize, sOff, pOff, stOff, tOff, tSize, dOff, dSize] = [
    1, 2, 3, 4, 5, 7, 8, 9, 10,
  ].map(h) as [number, number, number, number, number, number, number, number, number];
  const stride = version === 2 ? 8 : 6;
  if (gOff !== 0x58 || gSize % stride)
    throw new MadError("GeoStreetFindLookup: bad geometry table");
  for (let p = gOff + gSize; p < tOff; p++)
    if (b[p])
      throw new MadError(`GeoStreetFindLookup: byte ${String(p)} before the types is not 0`);
  if (tOff + tSize !== dOff || dOff + dSize !== stOff || stOff >= pOff || pOff >= sOff)
    throw new MadError("GeoStreetFindLookup: parts are not in the expected order");
  const geometries: StreetFindLookup97["geometries"] = [];
  for (let p = gOff; p < gOff + gSize; p += stride)
    geometries.push({ object: v.getUint32(p, true), sub: v.getUint16(p + 4, true) });
  const words = (o: number, n: number) => {
    if (b[o + n - 1] !== 0) throw new MadError("GeoStreetFindLookup: word list not NUL-terminated");
    return latin1.decode(b.subarray(o, o + n - 1)).split("\0");
  };
  const types = words(tOff, tSize);
  const dirs = words(dOff, dSize);
  const states = readNameList97(b, stOff, false);
  const places = readNameList97(b, pOff, false);
  const streets = readNameList97(b, sOff, true);
  const ends = (start: number) => {
    // Each list's 4 KiB blocks end where the next list begins.
    const dataOff = v.getUint32(start + 8, true);
    const n = v.getUint32(start + 16, true);
    return start + dataOff + n * 0x1000;
  };
  if (ends(stOff) !== pOff || ends(pOff) !== sOff || ends(sOff) !== b.length)
    throw new MadError("GeoStreetFindLookup: name lists do not tile the stream");
  const n = streets.names.length;
  const offset = new Float64Array(n);
  let o = 0;
  let bi = 0;
  let nextBlockFirst = 0;
  const v2 = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const lastOf = (k: number) => v2.getUint32(sOff + 32 + 4 * k, true);
  for (let i = 0; i < n; i++) {
    if (i === nextBlockFirst) {
      if (streets.blockStart[bi] !== o)
        throw new MadError(
          `street block ${String(bi)} says offset ${String(streets.blockStart[bi])}, chunks give ${String(o)}`,
        );
      nextBlockFirst = lastOf(bi) + 1;
      bi++;
    }
    offset[i] = o;
    o += streets.payload[i] ?? 0;
  }
  if (o !== streamSize)
    throw new MadError(`street chunks end at ${String(o)}, GeoStreetFind is ${String(streamSize)}`);
  return {
    geometries,
    types,
    dirs,
    states: states.names,
    places: places.names,
    streets: { names: streets.names, offset, length: streets.payload },
  };
}

/** Geometry and address locality tables of GeoStCountryData00f4. */
export function readUSStreetCountry(b: Uint8Array) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u32 = (p: number) => v.getUint32(p, true);
  const geometries: Array<{ object: number; sub: number }> = [];
  if (u32(8) % 6 !== 0) throw new MadError("partial US street geometry reference");
  for (let i = 0; i < u32(8); i += 6) {
    const p = u32(4) + i;
    geometries.push({ object: u32(p), sub: v.getUint16(p + 4, true) });
  }
  const states = readNameList97(b, u32(28), "u32").names;
  const places = readNameList97(b, u32(12), "u32").names;
  const localities: Array<{ zip: number; place: number; state: number }> = [];
  if (u32(48) % 5 !== 0) throw new MadError("partial US street locality");
  for (let i = 0; i < u32(48); i += 5) {
    const p = u32(44) + i;
    const packed = u32(p);
    const place = packed >>> 17,
      zip = packed & 0x1ffff,
      state = v.getUint8(p + 4);
    if (places[place] === undefined || states[state] === undefined || zip > 99999)
      throw new MadError("invalid US street locality");
    localities.push({ place, zip, state });
  }
  const dictionary = (offset: number, size: number) => {
    const bytes = b.subarray(offset, offset + size);
    if (bytes.length !== size || bytes.at(-1) !== 0)
      throw new MadError("unterminated address word table");
    return latin1.decode(bytes.subarray(0, -1)).split("\0");
  };
  const typeTable = u32(60);
  const typeCount = v.getUint16(typeTable, true);
  const types = dictionary(typeTable + 6 + 5 * typeCount, u32(typeTable + 2));
  if (types.length !== typeCount) throw new MadError("wrong number of address types");
  const directions = dictionary(u32(52), u32(56));
  return { geometries, states, places, localities, types, directions };
}

/** One side of an address run: house numbers `from`→`to`, and its place, state and ZIP. */
export interface AddressSide97 {
  from: number;
  to: number;
  /** Index into `places` (0: none). */
  place: number;
  /** Index into `states` (0: none). */
  state: number;
  zip: number;
}

/**
 * One record of a street's chunk (0x1102cf75): vertices `first`..`first +
 * count - 1` of part `part` of geometry `geometries[geometry]` in level-9
 * cell `cell`, with a house-number range on each side. `a` is the range the
 * engine reads at +0x24 (side 0), `b` the one at +0x14 (side 1). Side 0 is
 * the right of the vertex order: against TIGER 1999 its parity is the right
 * side's in 92–98% of matched runs in five counties
 * (scripts/atlas/mappoint/address-check.ts).
 */
export interface AddressRun97 {
  cell: number;
  geometry: number;
  part: number;
  first: number;
  count: number;
  /** Indexes into `types` and `dirs` (0: none). */
  type: number;
  prefix: number;
  suffix: number;
  /** Whether the record carries house numbers (flags 0xc0); else both sides are 0–0. */
  numbered: boolean;
  a: AddressSide97;
  b: AddressSide97;
}

/**
 * One street's chunk of `GeoStreetFind` (0x1102d737): sub-chunks of a delta
 * added to a running level-9 cell id (0x1102d234: top bits 01 → four bytes
 * & 0x3fffffff, else 0x11009b1d), an `n15` byte length and that many bytes of
 * records. The record state is zeroed at each sub-chunk (0x1102ed40). A
 * record (0x1102cf75) is a flags byte, then:
 *   - a signed `n15` (low bit the sign, 0x1102d1e9) whose magnitude is the
 *     vertex count; when positive, a signed `n15` vertex offset follows. The
 *     first vertex is that offset plus (with neither flag 8 nor 0x10) the
 *     previous record's first + count − 1;
 *   - flag 4: an `n15`, hi byte = prefix × 10 + suffix direction, lo byte the type;
 *   - flag 8: a byte, the geometry (part reset to 0);
 *   - flag 0x10: an `n15` added to the part index;
 *   - flags 0xc0: house numbers as zigzag varints (0x1102d1fd): side 0's from
 *     (relative to the previous record's side-0 midpoint, which flags 8 and
 *     0x10 reset to 0) and to (relative to from); 0x80 makes side 1 side 0 +
 *     1, 0xc0 side 0 − 1, 0x40 reads side 1's from (relative to side 0's from)
 *     and to (relative to its from);
 *   - flags 3: when 1 a byte (the state), an `n15` (the place) and a zigzag
 *     ZIP delta for side 0; flag 0x20 then a byte, an `n15` and a ZIP delta
 *     (relative to side 0's) for side 1, else side 1 is side 0.
 * Every sub-chunk must end exactly on its last record, and the chunk on its
 * last sub-chunk.
 */
export function readStreetFindChunk97(data: Uint8Array): AddressRun97[] {
  const out: AddressRun97[] = [];
  forEachStreetFindSub97(data, (cell, start, end) => {
    out.push(...readStreetFindRecords97(data, start, end, cell));
  });
  return out;
}

/**
 * A street chunk's sub-chunks (0x1102d737): calls `fn(cell, start, end)`
 * for each, `start`..`end` its records' bytes. Each sub-chunk stands alone
 * (the record state is zeroed at its start), so a build can index them by
 * cell and read one later with `readStreetFindRecords97`.
 */
export function forEachStreetFindSub97(
  data: Uint8Array,
  fn: (cell: number, start: number, end: number) => void,
): void {
  const p = { p: 0 };
  let cell = 0;
  while (p.p < data.length) {
    const c0 = data[p.p] ?? 0;
    if ((c0 & 0xc0) === 0x40) {
      if (p.p + 4 > data.length) throw new MadError("street chunk runs out");
      cell +=
        (((c0 << 24) |
          ((data[p.p + 1] ?? 0) << 16) |
          ((data[p.p + 2] ?? 0) << 8) |
          (data[p.p + 3] ?? 0)) &
          0x3fffffff) >>>
        0;
      p.p += 4;
    } else cell += v22(data, p);
    const c = data[p.p++];
    if (c === undefined) throw new MadError("street chunk runs out");
    const len = c & 0x80 ? ((c << 8) | (data[p.p++] ?? 0)) & 0x7fff : c;
    const end = p.p + len;
    if (end > data.length) throw new MadError("street sub-chunk runs past its chunk");
    fn(cell, p.p, end);
    p.p = end;
  }
}

/** The records of one sub-chunk, `start`..`end` of `data`, in level-9 cell `cell` (see `readStreetFindChunk97`). */
export function readStreetFindRecords97(
  data: Uint8Array,
  start: number,
  end: number,
  cell: number,
): AddressRun97[] {
  const out: AddressRun97[] = [];
  const p = { p: start };
  const u8 = () => {
    if (p.p >= end) throw new MadError("street record runs past its sub-chunk");
    return data[p.p++] ?? 0;
  };
  const n15 = () => {
    const c = u8();
    return c & 0x80 ? ((c << 8) | u8()) & 0x7fff : c;
  };
  const s15 = () => {
    const u = n15();
    return u & 1 ? -(u >> 1) : u >> 1;
  };
  const zz = () => {
    const u = v22(data, p);
    if (p.p > end) throw new MadError("street record runs past its sub-chunk");
    return u & 1 ? -(u >>> 1) : u >>> 1;
  };
  const i16 = (x: number) => (x << 16) >> 16;
  let geometry = 0;
  let part = 0;
  let first = 0;
  let count = 0;
  let type = 0;
  let prefix = 0;
  let suffix = 0;
  let a0 = 0;
  let a1 = 0;
  let sA = 0;
  let pA = 0;
  let zA = 0;
  let sB = 0;
  let pB = 0;
  let zB = 0;
  while (p.p < end) {
    const fl = u8();
    let mid = Math.trunc((a0 + a1) / 2);
    const base = fl & 0x18 ? 0 : i16(first - 1 + count);
    const d = s15();
    let f = base;
    if (d > 0) f = i16(s15() + base);
    if (fl & 4) {
      const u = n15();
      prefix = Math.trunc((u >> 8) / 10);
      suffix = (u >> 8) % 10;
      type = u & 0xff;
    }
    if (fl & 8) {
      part = 0;
      geometry = u8();
      mid = 0;
    }
    if (fl & 0x10) {
      part = (part + n15()) & 0xffff;
      mid = 0;
    }
    let b0 = 0;
    let b1 = 0;
    a0 = 0;
    a1 = 0;
    if (fl & 0xc0) {
      a0 = zz() + mid;
      a1 = zz() + a0;
      const m = fl & 0xc0;
      if (m === 0x80) {
        b0 = a0 + 1;
        b1 = a1 + 1;
      } else if (m === 0xc0) {
        b0 = a0 - 1;
        b1 = a1 - 1;
      } else {
        b0 = zz() + a0;
        b1 = zz() + b0;
      }
    }
    if (fl & 3) {
      if ((fl & 3) === 1) sA = u8();
      pA = n15();
      zA += zz();
      sB = sA;
      pB = pA;
      zB = zA;
      if (fl & 0x20) {
        sB = u8();
        pB = n15();
        zB = zA + zz();
      }
    }
    first = f;
    count = Math.abs(d);
    out.push({
      cell,
      geometry,
      part,
      first,
      count,
      type,
      prefix,
      suffix,
      numbered: (fl & 0xc0) !== 0,
      a: { from: a0, to: a1, place: pA, state: sA, zip: zA },
      b: { from: b0, to: b1, place: pB, state: sB, zip: zB },
    });
  }
  return out;
}
