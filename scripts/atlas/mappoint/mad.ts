// scripts/atlas/mappoint/mad.ts — a strict reader for the geometry in
// Microsoft MapPoint / Streets & Trips `.mad` files (the 0x2711 container,
// 2004–2009). Spec: docs/superpowers/specs/2026-11-24-atlas-commercial-atlases.md § 5.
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

/** The stream directory of a 0x2711 `.mad` (its first 64 KiB suffice). */
export function readDirectory(head: Uint8Array): MadDirectory {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const version = v.getUint32(0, true);
  if (version !== 0x2711) throw new MadError(`not a 0x2711 .mad (version ${version.toString(16)})`);
  const count = v.getUint32(4, true);
  const tag = cstr(head, 8, 0x40);
  const streams: MadStream[] = [];
  for (let i = 0; i < count; i++) {
    const e = 0x40 + 48 * i;
    if (e + 48 > head.length) throw new MadError("directory runs past the header");
    streams.push({
      offset: v.getUint32(e, true),
      size: v.getUint32(e + 4, true),
      name: cstr(head, e + 8, e + 48),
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
    parts.push({ object, sub, type: typeIds[p] ?? 0, xy });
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
function u32Column(cb: Codebook, b: CellBits, desc: number, count: number): Uint32Array {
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
