// apps/atlas/tiger/street-index.ts
// The street index file ("ATS1"): one state's streets in towns, sorted by
// street core and cut into fixed-size blocks behind a small directory, so a
// prefix lookup reads only the blocks the prefix spans, as a geocoder of the
// CD-ROM era read its index off the disc. Atlas builds one per state in the
// route worker (address-suggest.ts) and keeps it in the browser's private
// file system; a future disc may ship the same files prebuilt, and the
// reader takes any byte source (`ByteSource`) either way. Headless.
//
// Layout (all integers little-endian; varints as codec.ts writes them):
//
//   header, 40 bytes
//     0  "ATS1"
//     4  u32 format version (1)
//     8  u32 block size B (bytes; every block is exactly B, zero padded)
//    12  u32 block count N
//    16  u32 row count
//    20  u32 dictionary offset      24  u32 dictionary length
//    28  u32 directory offset       32  u32 directory length
//    36  u32 blocks offset          (the file is blocks offset + N × B bytes)
//   dictionary  UTF-8 JSON: {"state": FIPS, "towns": [name…],
//               "zips": [zip…], "variants": [[dirp, type, dirs]…]}
//   directory   per block: uvarint byte length + UTF-8 of the block's FIRST
//               core, uvarint the block's row count. Block i starts at
//               blocks offset + i × B.
//   blocks      per block: uvarint row count, then the rows, then zeros.
//
// A row is one street (core, variant) in one town:
//   uvarint bytes shared with the previous row's core in the block (0 for
//   the first), uvarint suffix length, suffix UTF-8; uvarint variant,
//   uvarint town, uvarint zip (indexes into the dictionary's lists);
//   svarint lon, svarint lat (µdeg: the centre of the street's chains);
//   uvarint lowest and uvarint highest house number filed on it.
//
// Rows are sorted by core (code-unit order, `cmp`), so a core may run over
// several blocks; the directory then holds the same first core more than
// once and a lookup reads every block that may hold it.
//
// A writer puts the header last: a file whose header does not read "ATS1"
// with a length that matches the file is not a street index (one cut short
// while it was written is never read).

import { atIndex } from "../must.ts";
import { ByteReader, ByteWriter } from "./codec.ts";
import { cmp } from "./format.ts";

export const STREET_INDEX_MAGIC = "ATS1";
export const STREET_INDEX_VERSION = 1;
export const STREET_INDEX_BLOCK = 4096;
const HEADER = 40;
const WHAT = "street index";

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder("utf-8", { fatal: true });

/** Bytes to read at an offset: an OPFS file, a disc file, memory. */
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** A byte source over bytes in memory. */
export function bytesSource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.length,
    read: (offset, length) => Promise.resolve(bytes.subarray(offset, offset + length)),
  };
}

/** One street in one town, as the index files it. */
export interface StreetRow {
  core: string;
  variant: readonly [string, string, string];
  town: string;
  zip: string;
  /** Degrees. */
  lon: number;
  lat: number;
  lo: number;
  hi: number;
}

/** What `encodeStreetIndex` takes: the rows, sorted by core, and their dictionaries. */
export interface StreetIndexRows {
  state: string;
  towns: readonly string[];
  zips: readonly string[];
  variants: readonly (readonly [string, string, string])[];
  rows: number;
  /** Row r's fields. */
  core(r: number): string;
  variant(r: number): number;
  town(r: number): number;
  zip(r: number): number;
  /** µdeg. */
  lon(r: number): number;
  lat(r: number): number;
  lo(r: number): number;
  hi(r: number): number;
}

function sharedPrefix(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  const max = Math.min(a.length, b.length);
  while (n < max && a[n] === b[n]) n++;
  return n;
}

/** The file's bytes (see the header). */
export function encodeStreetIndex(
  x: StreetIndexRows,
  blockSize: number = STREET_INDEX_BLOCK,
): Uint8Array {
  const blocks: Uint8Array[] = [];
  const dir = new ByteWriter();
  // Rows are written straight into the block (no allocation per row): the
  // count goes in front when the block is sealed, so its room is kept.
  const body = new Uint8Array(blockSize);
  const scratch = new Uint8Array(blockSize);
  let used = 0;
  let count = 0;
  let first = "";
  let prev: Uint8Array = new Uint8Array(0);
  let at = 0;
  const uv = (n: number): void => {
    if (!Number.isSafeInteger(n) || n < 0)
      throw new RangeError(`${WHAT}: ${String(n)} is not a non-negative safe integer`);
    while (n >= 128) {
      scratch[at++] = (n % 128) + 128;
      n = Math.floor(n / 128);
    }
    scratch[at++] = n;
  };
  const sv = (n: number): void => {
    uv(n >= 0 ? n * 2 : -n * 2 - 1);
  };
  const seal = (): void => {
    if (count === 0) return;
    const head = new ByteWriter().uvarint(count).finish();
    if (head.length + used > blockSize)
      throw new Error(`${WHAT}: a block overran ${String(blockSize)}`);
    const block = new Uint8Array(blockSize);
    block.set(head);
    block.set(body.subarray(0, used), head.length);
    blocks.push(block);
    const key = utf8.encode(first);
    dir.uvarint(key.length).bytes(key).uvarint(count);
    count = 0;
    used = 0;
  };
  for (let r = 0; r < x.rows; r++) {
    const core = x.core(r);
    if (r > 0 && cmp(x.core(r - 1), core) > 0)
      throw new Error(`${WHAT}: rows are out of order at ${core}`);
    const name = utf8.encode(core);
    const row = (start: boolean): number => {
      at = 0;
      const shared = start ? 0 : sharedPrefix(prev, name);
      uv(shared);
      uv(name.length - shared);
      if (at + name.length - shared + 64 > blockSize)
        throw new Error(`${WHAT}: the core ${core} is too long for a block`);
      scratch.set(name.subarray(shared), at);
      at += name.length - shared;
      uv(x.variant(r));
      uv(x.town(r));
      uv(x.zip(r));
      sv(x.lon(r));
      sv(x.lat(r));
      uv(x.lo(r));
      uv(x.hi(r));
      return at;
    };
    let n = row(count === 0);
    // The count's varint takes at most 3 bytes in a block; keep that much room.
    if (count > 0 && used + n + 3 > blockSize) {
      seal();
      n = row(true);
    }
    if (count === 0) first = core;
    body.set(scratch.subarray(0, n), used);
    used += n;
    count++;
    prev = name;
  }
  seal();
  const dict = utf8.encode(
    JSON.stringify({ state: x.state, towns: x.towns, zips: x.zips, variants: x.variants }),
  );
  const dirBytes = dir.finish();
  const dictAt = HEADER;
  const dirAt = dictAt + dict.length;
  const blocksAt = dirAt + dirBytes.length;
  const out = new Uint8Array(blocksAt + blocks.length * blockSize);
  out.set(dict, dictAt);
  out.set(dirBytes, dirAt);
  blocks.forEach((b, i) => {
    out.set(b, blocksAt + i * blockSize);
  });
  const v = new DataView(out.buffer);
  out.set(utf8.encode(STREET_INDEX_MAGIC), 0);
  const fields = [
    STREET_INDEX_VERSION,
    blockSize,
    blocks.length,
    x.rows,
    dictAt,
    dict.length,
    dirAt,
    dirBytes.length,
    blocksAt,
  ];
  fields.forEach((n, i) => {
    v.setUint32(4 + 4 * i, n, true);
  });
  return out;
}

/** Recently read blocks, decoded, shared by every open index: at most `maxBytes` of them. */
export class BlockCache {
  #max: number;
  #bytes = 0;
  #map = new Map<string, { rows: StreetRow[]; bytes: number }>();
  hits = 0;
  misses = 0;

  constructor(maxBytes: number) {
    this.#max = maxBytes;
  }

  /** Bytes the cached blocks stand for (their size on file). */
  get bytes(): number {
    return this.#bytes;
  }

  get(key: string): StreetRow[] | undefined {
    const e = this.#map.get(key);
    if (!e) return undefined;
    this.#map.delete(key);
    this.#map.set(key, e);
    this.hits++;
    return e.rows;
  }

  set(key: string, rows: StreetRow[], bytes: number): void {
    this.misses++;
    this.#map.set(key, { rows, bytes });
    this.#bytes += bytes;
    while (this.#bytes > this.#max && this.#map.size > 1) {
      const [k, e] = this.#map.entries().next().value ?? [];
      if (k === undefined || e === undefined) break;
      this.#map.delete(k);
      this.#bytes -= e.bytes;
    }
  }

  /** Forgets one index's blocks (`prefix` is its id). */
  drop(prefix: string): void {
    for (const [k, e] of this.#map)
      if (k.startsWith(prefix)) {
        this.#map.delete(k);
        this.#bytes -= e.bytes;
      }
  }
}

/** An opened index: its directory in memory, its blocks read on demand. */
export interface StreetIndexFile {
  readonly state: string;
  readonly rows: number;
  readonly blocks: number;
  /** Bytes the directory and dictionaries hold (what stays in memory). */
  readonly residentBytes: number;
  /** Calls `fn` for every row whose core starts with `core` (equals it, unless `prefix`). */
  scan(core: string, prefix: boolean, fn: (row: StreetRow) => void): Promise<void>;
}

let openCount = 0;

function isStrings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === "string");
}

/** Opens an index over `src`; throws when it is not a whole ATS1 file. */
export async function openStreetIndex(
  src: ByteSource,
  cache: BlockCache,
): Promise<StreetIndexFile> {
  if (src.size < HEADER) throw new Error(`${WHAT}: ${String(src.size)} bytes is no index`);
  const head = await src.read(0, HEADER);
  if (fromUtf8.decode(head.subarray(0, 4)) !== STREET_INDEX_MAGIC)
    throw new Error(`${WHAT}: not an ATS1 file`);
  const v = new DataView(head.buffer, head.byteOffset, HEADER);
  const u = (i: number) => v.getUint32(4 + 4 * i, true);
  const [version, blockSize, blockCount, rowCount, dictAt, dictLen, dirAt, dirLen, blocksAt] = [
    u(0),
    u(1),
    u(2),
    u(3),
    u(4),
    u(5),
    u(6),
    u(7),
    u(8),
  ];
  if (version !== STREET_INDEX_VERSION)
    throw new Error(
      `${WHAT}: format version ${String(version)} is not ${String(STREET_INDEX_VERSION)}`,
    );
  if (blocksAt + blockCount * blockSize !== src.size)
    throw new Error(`${WHAT}: ${String(src.size)} bytes, the header says otherwise (cut short?)`);
  const dictJson: unknown = JSON.parse(fromUtf8.decode(await src.read(dictAt, dictLen)));
  if (typeof dictJson !== "object" || dictJson === null) throw new Error(`${WHAT}: bad dictionary`);
  const d = dictJson as Record<string, unknown>;
  const state = d.state;
  const towns = d.towns;
  const zips = d.zips;
  const variants = d.variants;
  if (
    typeof state !== "string" ||
    !isStrings(towns) ||
    !isStrings(zips) ||
    !Array.isArray(variants) ||
    !variants.every((x) => isStrings(x) && x.length === 3)
  )
    throw new Error(`${WHAT}: bad dictionary`);
  const vs = variants as [string, string, string][];
  const r = new ByteReader(await src.read(dirAt, dirLen), `${WHAT}: directory`);
  const firsts: string[] = [];
  for (let i = 0; i < blockCount; i++) {
    firsts.push(fromUtf8.decode(r.bytes(r.uvarint())));
    r.uvarint();
  }
  const id = `${String(++openCount)}:`;
  const decode = (bytes: Uint8Array, what: string): StreetRow[] => {
    const br = new ByteReader(bytes, what);
    const n = br.uvarint();
    const out: StreetRow[] = [];
    let prev: Uint8Array = new Uint8Array(0);
    for (let k = 0; k < n; k++) {
      const shared = br.uvarint();
      if (shared > prev.length) throw new Error(`${what}: bad shared prefix`);
      const suffix = br.bytes(br.uvarint());
      const name = new Uint8Array(shared + suffix.length);
      name.set(prev.subarray(0, shared));
      name.set(suffix, shared);
      prev = name;
      const variant = vs[br.uvarint()];
      const town = towns[br.uvarint()];
      const zip = zips[br.uvarint()];
      if (!variant || town === undefined || zip === undefined)
        throw new Error(`${what}: an id outside the dictionary`);
      out.push({
        core: fromUtf8.decode(name),
        variant,
        town,
        zip,
        lon: br.svarint() / 1e6,
        lat: br.svarint() / 1e6,
        lo: br.uvarint(),
        hi: br.uvarint(),
      });
    }
    return out;
  };
  const block = async (i: number): Promise<StreetRow[]> => {
    const key = `${id}${String(i)}`;
    const had = cache.get(key);
    if (had) return had;
    const what = `${WHAT} ${state}: block ${String(i)}`;
    const rows = decode(await src.read(blocksAt + i * blockSize, blockSize), what);
    cache.set(key, rows, blockSize);
    return rows;
  };
  const lowerBound = (key: string): number => {
    let lo = 0;
    let hi = firsts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cmp(atIndex(firsts, mid), key) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return {
    state,
    rows: rowCount,
    blocks: blockCount,
    residentBytes: dictLen * 2 + firsts.reduce((n, s) => n + s.length * 2 + 32, 0) + blockCount * 8,
    async scan(core, prefix, fn) {
      const end = prefix ? `${core}￿` : core;
      // From the last block starting before `core` (it may run into it)
      // through the last block starting at or before its end.
      const start = Math.max(0, lowerBound(core) - 1);
      for (let i = start; i < blockCount && cmp(atIndex(firsts, i), end) <= 0; i++)
        for (const row of await block(i))
          if (prefix ? row.core.startsWith(core) : row.core === core) fn(row);
    },
  };
}
