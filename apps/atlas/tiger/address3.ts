// address3.ts — address/<ss>.bin v3 ("ATA3"): postings in ~8 KB deflated blocks.
//
// Layout (all integers little-endian; varints from codec.ts):
//   header      12 bytes (writeStreetHeader "ATA3")
//   u32         block count
//   u32         directory bytes
//   u32         dictionary bytes
//   directory   per block: uvarint core bytes, core UTF-8, uvarint block length
//               (the block's FIRST core; a block's offset is the sum of the
//               lengths before it, so the lengths must add up to the file's end)
//   dictionary  deflate-raw sections, each uvarint length + bytes: three JSON arrays,
//               zips (strings), places ([place, cousub]), variants ([dirp, type, dirs]),
//               then EVERY core, sorted and prefix-compressed (count, then
//               uvarint shared, uvarint suffix length, suffix) so cores() needs no block
//   blocks      each deflate-raw; inflated: uvarint core groups, per group
//               uvarint prefix bytes shared with the previous core of the block
//               (0 for the first), uvarint suffix bytes + suffix, uvarint
//               posting count, the postings.
//
// A posting is one (chain, name variant):
//   uvarint chain id − previous posting's of this core group (0 at the first)
//   u8 flags: 1 left present, 2 right present, 4 left has several ranges,
//             8 right has several ranges (a count − 2 follows),
//             16 every left range imputed, 32 every right range imputed,
//             64 no range changes zip or place, 128 per-range flags (below)
//   uvarint variant id
//   then the counts − 2 of the sides with several ranges, left first
//   per range, left side then right: svarint from − previous from (0 before the
//   posting's first), svarint to − from (negative when to < from), then
//   - with flag 128 (a side whose ranges differ in imputed): u8 range flags
//     (1 imputed, 2 zip id follows, 4 place id follows); flags 16, 32 and 64
//     are then 0;
//   - else, without flag 64: u8 change code (2 zip id follows, 4 place id
//     follows), imputed coming from flags 16 and 32;
//   - else nothing;
//   then the ids that follow. A zip or place id not written is the previous
//   range's, carried across the postings of a core group (0 at the group's
//   first): most of a street's ranges share its zip and place.
// Flags 16 and 32 are set only for a present side; 128 only with 16, 32 and
// 64 clear. The decoder refuses any other combination.
// Cores are sorted by `cmp`, so a core can span blocks; the directory then
// repeats it and a lookup reads every block that may hold it. This module
// loads headless.

import { atIndex } from "../must.ts";
import {
  ByteReader,
  ByteWriter,
  CODEC_DEFLATE_RAW,
  inflateNamed,
  readRange,
  readStreetHeader,
  writeStreetHeader,
  type Deflate,
} from "./codec.ts";
import {
  cmp,
  entryJson,
  type AddressDictionaries,
  type AddressEntry,
  type AddressShard,
} from "./format.ts";

const MAGIC = "ATA3";
const WHAT = "address shard";
export const ADDRESS_BLOCK_BYTES = 8192;
const FIXED = 24; // header, three u32s
/** Blocks `walk` inflates at once. */
const WALK_BATCH = 32;

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder("utf-8", { fatal: true });

export interface PostingRange {
  from: number;
  to: number;
  imputed: boolean;
  zip: string;
  place: string;
  cousub: string;
}

export interface AddressPosting {
  core: string;
  dirp: string;
  type: string;
  dirs: string;
  chainId: number;
  L: PostingRange[];
  R: PostingRange[];
}

function checkInt(n: number, what: string): void {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new RangeError(`${WHAT}: ${what} ${String(n)} is not a non-negative safe integer`);
}

function ranges(p: AddressPosting): PostingRange[] {
  return [...p.L, ...p.R];
}

/** A growable typed array: ranges and postings are kept as numbers, not objects. */
class Column<T extends Float64Array | Uint32Array | Uint8Array> {
  #make: (n: number) => T;
  a: T;
  constructor(make: (n: number) => T) {
    this.#make = make;
    this.a = make(1024);
  }
  set(i: number, v: number): void {
    if (i >= this.a.length) {
      const next = this.#make(Math.max(i + 1, this.a.length * 2));
      next.set(this.a);
      this.a = next;
    }
    this.a[i] = v;
  }
}

/** Strings filed once, each given an id by first sight. */
class Interner {
  list: string[] = [];
  #ids = new Map<string, number>();
  id(key: string): number {
    let v = this.#ids.get(key);
    if (v === undefined) {
      v = this.list.length;
      this.list.push(key);
      this.#ids.set(key, v);
    }
    return v;
  }
  /** Sorted by `cmp` of `order(key)`; rank[id] is the id's place. */
  ranks(order: (key: string) => string): { sorted: string[]; rank: Uint32Array } {
    const keyed = this.list.map((k, id) => ({ k, id, o: order(k) }));
    keyed.sort((a, b) => cmp(a.o, b.o));
    const rank = new Uint32Array(keyed.length);
    keyed.forEach((x, r) => (rank[x.id] = r));
    return { sorted: keyed.map((x) => x.k), rank };
  }
}

const SEP = "\u0000";

/**
 * Postings of one shard, filed one at a time; `finish` sorts, cuts and
 * encodes. A shard is a whole state (California ~4 M ranges), so nothing is
 * held per posting but numbers: names are interned in `add`, a posting is a
 * row of typed columns and its ranges are rows of others.
 */
export class AddressShard3Builder {
  #cores = new Interner();
  #zips = new Interner();
  #places = new Interner(); // place SEP cousub
  #variants = new Interner(); // dirp SEP type SEP dirs
  // One row per posting.
  #pCore = new Column((n) => new Uint32Array(n));
  #pChain = new Column((n) => new Float64Array(n));
  #pVariant = new Column((n) => new Uint32Array(n));
  #pFirst = new Column((n) => new Float64Array(n)); // first range row
  #pL = new Column((n) => new Uint32Array(n));
  #pR = new Column((n) => new Uint32Array(n));
  // One row per range.
  #rFrom = new Column((n) => new Float64Array(n));
  #rTo = new Column((n) => new Float64Array(n));
  #rZip = new Column((n) => new Uint32Array(n));
  #rPlace = new Column((n) => new Uint32Array(n));
  #rImputed = new Column((n) => new Uint8Array(n));
  #postings = 0;
  #count = 0;

  add(p: AddressPosting): void {
    checkInt(p.chainId, "chain id");
    if (p.L.length + p.R.length === 0) throw new Error(`${WHAT}: ${p.core} posting has no range`);
    for (const r of ranges(p)) {
      checkInt(r.from, "range from");
      checkInt(r.to, "range to");
    }
    const n = this.#postings++;
    this.#pCore.set(n, this.#cores.id(p.core));
    this.#pChain.set(n, p.chainId);
    this.#pVariant.set(n, this.#variants.id([p.dirp, p.type, p.dirs].join(SEP)));
    this.#pFirst.set(n, this.#count);
    this.#pL.set(n, p.L.length);
    this.#pR.set(n, p.R.length);
    for (const r of ranges(p)) {
      const k = this.#count++;
      this.#rFrom.set(k, r.from);
      this.#rTo.set(k, r.to);
      this.#rZip.set(k, this.#zips.id(r.zip));
      this.#rPlace.set(k, this.#places.id(r.place + SEP + r.cousub));
      this.#rImputed.set(k, r.imputed ? 1 : 0);
    }
  }

  /** Entries added (one per range). */
  get count(): number {
    return this.#count;
  }

  /** The shard's bytes; the builder is empty afterwards. */
  finish(deflate: Deflate): Uint8Array {
    const total = this.#postings;
    const pCore = this.#pCore.a;
    const pChain = this.#pChain.a;
    const pVariant = this.#pVariant.a;
    const pFirst = this.#pFirst.a;
    const pL = this.#pL.a;
    const pR = this.#pR.a;
    const rFrom = this.#rFrom.a;
    const rTo = this.#rTo.a;
    const rZip = this.#rZip.a;
    const rPlace = this.#rPlace.a;
    const rImputed = this.#rImputed.a;
    const coreIds = this.#cores;
    const zipIds = this.#zips;
    const placeIds = this.#places;
    const variantIds = this.#variants;
    const pair = (k: string): string[] => k.split(SEP);
    const cores = coreIds.ranks((k) => k);
    const zips = zipIds.ranks((k) => k);
    // Sorted as v3's first encoder did: by the JSON text of each row.
    const places = placeIds.ranks((k) => JSON.stringify(pair(k)));
    const variants = variantIds.ranks((k) => JSON.stringify(pair(k)));

    const order = new Uint32Array(total);
    for (let i = 0; i < total; i++) order[i] = i;
    const tie = (a: number, b: number): number => {
      const text = (i: number): string => {
        const first = atIndex(pFirst, i);
        const side = (from: number, n: number): unknown[] =>
          Array.from({ length: n }, (_, k) => {
            const r = first + from + k;
            const place = pair(atIndex(placeIds.list, atIndex(rPlace, r)));
            return {
              from: atIndex(rFrom, r),
              to: atIndex(rTo, r),
              imputed: atIndex(rImputed, r) === 1,
              zip: atIndex(zipIds.list, atIndex(rZip, r)),
              place: place[0],
              cousub: place[1],
            };
          });
        return JSON.stringify([side(0, atIndex(pL, i)), side(atIndex(pL, i), atIndex(pR, i))]);
      };
      return cmp(text(a), text(b));
    };
    order.sort(
      (a, b) =>
        atIndex(cores.rank, atIndex(pCore, a)) - atIndex(cores.rank, atIndex(pCore, b)) ||
        atIndex(pChain, a) - atIndex(pChain, b) ||
        atIndex(variants.rank, atIndex(pVariant, a)) -
          atIndex(variants.rank, atIndex(pVariant, b)) ||
        tie(a, b),
    );

    /** Zip and place carried across a core group's postings. */
    interface Carry {
      zip: number;
      place: number;
    }
    const encodePosting = (i: number, prevChain: number, carry: Carry): Uint8Array => {
      const w = new ByteWriter();
      const nl = atIndex(pL, i);
      const nr = atIndex(pR, i);
      const first = atIndex(pFirst, i);
      // Per side: every range imputed (1), none (0) or mixed (-1).
      const imputedOf = (from: number, n: number): number => {
        if (n === 0) return 0;
        let all = true;
        let none = true;
        for (let k = 0; k < n; k++) {
          if (atIndex(rImputed, first + from + k) === 1) none = false;
          else all = false;
        }
        return all ? 1 : none ? 0 : -1;
      };
      const impL = imputedOf(0, nl);
      const impR = imputedOf(nl, nr);
      const escape = impL < 0 || impR < 0;
      let same = true;
      for (let k = 0; k < nl + nr; k++) {
        const r = first + k;
        if (
          atIndex(zips.rank, atIndex(rZip, r)) !== carry.zip ||
          atIndex(places.rank, atIndex(rPlace, r)) !== carry.place
        )
          same = false;
      }
      w.uvarint(atIndex(pChain, i) - prevChain);
      w.u8(
        (nl > 0 ? 1 : 0) |
          (nr > 0 ? 2 : 0) |
          (nl > 1 ? 4 : 0) |
          (nr > 1 ? 8 : 0) |
          (escape ? 128 : (impL === 1 ? 16 : 0) | (impR === 1 ? 32 : 0) | (same ? 64 : 0)),
      );
      w.uvarint(atIndex(variants.rank, atIndex(pVariant, i)));
      if (nl > 1) w.uvarint(nl - 2);
      if (nr > 1) w.uvarint(nr - 2);
      let prevFrom = 0;
      for (let k = 0; k < nl + nr; k++) {
        const r = first + k;
        const from = atIndex(rFrom, r);
        w.svarint(from - prevFrom);
        w.svarint(atIndex(rTo, r) - from);
        prevFrom = from;
        if (same && !escape) continue;
        const zip = atIndex(zips.rank, atIndex(rZip, r));
        const place = atIndex(places.rank, atIndex(rPlace, r));
        const code = (zip !== carry.zip ? 2 : 0) | (place !== carry.place ? 4 : 0);
        w.u8(code | (escape && atIndex(rImputed, r) === 1 ? 1 : 0));
        if (zip !== carry.zip) w.uvarint(zip);
        if (place !== carry.place) w.uvarint(place);
        carry.zip = zip;
        carry.place = place;
      }
      return w.finish();
    };

    // Cut blocks: a block closes once its encoded postings pass the target.
    interface Group {
      core: string;
      chunks: Uint8Array[];
      prevChain: number;
      carry: Carry;
    }
    const blocks: { first: string; bytes: Uint8Array }[] = [];
    let groups: Group[] = [];
    let size = 0;
    const seal = (): void => {
      if (groups.length === 0) return;
      const w = new ByteWriter();
      w.uvarint(groups.length);
      let prev: Uint8Array = new Uint8Array(0);
      for (const g of groups) {
        const name = utf8.encode(g.core);
        w.uvarint(sharedPrefix(prev, name))
          .uvarint(name.length - sharedPrefix(prev, name))
          .bytes(name.subarray(sharedPrefix(prev, name)));
        w.uvarint(g.chunks.length);
        for (const c of g.chunks) w.bytes(c);
        prev = name;
      }
      blocks.push({ first: atIndex(groups, 0).core, bytes: deflate(w.finish()) });
      groups = [];
      size = 0;
    };
    for (const i of order) {
      const core = atIndex(coreIds.list, atIndex(pCore, i));
      let g = groups.at(-1);
      if (g?.core !== core) {
        g = { core, chunks: [], prevChain: 0, carry: { zip: 0, place: 0 } };
        groups.push(g);
      }
      const bytes = encodePosting(i, g.prevChain, g.carry);
      g.chunks.push(bytes);
      g.prevChain = atIndex(pChain, i);
      size += bytes.length;
      if (size > ADDRESS_BLOCK_BYTES) seal();
    }
    seal();
    this.#reset();

    const dir = new ByteWriter();
    for (const b of blocks) {
      const name = utf8.encode(b.first);
      dir.uvarint(name.length).bytes(name).uvarint(b.bytes.length);
    }
    const dirBytes = dir.finish();
    const dictW = new ByteWriter();
    const rows: unknown[][] = [zips.sorted, places.sorted.map(pair), variants.sorted.map(pair)];
    for (const rowsOf of rows) {
      const packed = deflate(utf8.encode(JSON.stringify(rowsOf)));
      dictW.uvarint(packed.length).bytes(packed);
    }
    // Every core, prefix-compressed: a v3 shard lists its cores without a block read.
    const coreW = new ByteWriter().uvarint(cores.sorted.length);
    let prevCore: Uint8Array = new Uint8Array(0);
    for (const c of cores.sorted) {
      const name = utf8.encode(c);
      const shared = sharedPrefix(prevCore, name);
      coreW
        .uvarint(shared)
        .uvarint(name.length - shared)
        .bytes(name.subarray(shared));
      prevCore = name;
    }
    const packedCores = deflate(coreW.finish());
    dictW.uvarint(packedCores.length).bytes(packedCores);
    const dictBytes = dictW.finish();

    const head = new Uint8Array(FIXED);
    head.set(writeStreetHeader(MAGIC, CODEC_DEFLATE_RAW));
    const view = new DataView(head.buffer);
    view.setUint32(12, blocks.length, true);
    view.setUint32(16, dirBytes.length, true);
    view.setUint32(20, dictBytes.length, true);
    const out = new ByteWriter().bytes(head).bytes(dirBytes).bytes(dictBytes);
    for (const b of blocks) out.bytes(b.bytes);
    return out.finish();
  }

  #reset(): void {
    const fresh = new AddressShard3Builder();
    this.#cores = fresh.#cores;
    this.#zips = fresh.#zips;
    this.#places = fresh.#places;
    this.#variants = fresh.#variants;
    this.#pCore = fresh.#pCore;
    this.#pChain = fresh.#pChain;
    this.#pVariant = fresh.#pVariant;
    this.#pFirst = fresh.#pFirst;
    this.#pL = fresh.#pL;
    this.#pR = fresh.#pR;
    this.#rFrom = fresh.#rFrom;
    this.#rTo = fresh.#rTo;
    this.#rZip = fresh.#rZip;
    this.#rPlace = fresh.#rPlace;
    this.#rImputed = fresh.#rImputed;
    this.#postings = 0;
    this.#count = 0;
  }
}

function sharedPrefix(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  const max = Math.min(a.length, b.length);
  while (n < max && a[n] === b[n]) n++;
  return n;
}

interface Dictionaries extends AddressDictionaries {
  /** Whether the core strings are held now. */
  loaded(): boolean;
  /** Lets the core strings go (they are made again when next asked for). */
  release(): void;
  /** Cores starting with `prefix` (equal to it when `exact`), at most `limit`, read from the list's bytes. */
  starting(prefix: string, exact: boolean, limit: number): string[];
}

function strings(v: unknown, arity: number, what: string): string[][] {
  if (!Array.isArray(v)) throw new Error(`${what}: not an array`);
  return v.map((x: unknown) => {
    const row = arity === 0 ? [x] : x;
    if (
      !Array.isArray(row) ||
      row.length !== Math.max(arity, 1) ||
      !row.every((s) => typeof s === "string")
    )
      throw new Error(`${what}: a row is not ${String(arity)} strings`);
    return row;
  });
}

async function readDictionaries(section: Uint8Array): Promise<Dictionaries> {
  const r = new ByteReader(section, `${WHAT}: dictionaries`);
  const parts: unknown[] = [];
  for (const name of ["zip", "place", "variant"]) {
    const what = `${WHAT}: ${name} dictionary`;
    const bytes = await inflateNamed(r.bytes(r.uvarint()), what);
    try {
      parts.push(JSON.parse(fromUtf8.decode(bytes)));
    } catch (e) {
      throw new Error(`${what}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
  }
  // The core list is kept as its (inflated, prefix-compressed) bytes and
  // made into strings when asked for: `releaseCores` lets the strings go
  // (California's are ~73,000) while the shard stays open for lookups.
  const coreBytes = await inflateNamed(r.bytes(r.uvarint()), `${WHAT}: core list`);
  if (!r.done) throw new Error(`${WHAT}: bytes left after the dictionaries`);
  // Walked once now (no strings made), so a damaged list is refused at open.
  checkCoreList(coreBytes);
  let coreList: string[] | null = null;
  return {
    zips: strings(parts[0], 0, `${WHAT}: zip dictionary`).map((x) => atIndex(x, 0)),
    places: strings(parts[1], 2, `${WHAT}: place dictionary`) as [string, string][],
    variants: strings(parts[2], 3, `${WHAT}: variant dictionary`) as [string, string, string][],
    get cores() {
      return (coreList ??= readCoreList(coreBytes));
    },
    loaded: () => coreList !== null,
    starting: (prefix, exact, limit) => coresStarting(coreBytes, prefix, exact, limit),
    release() {
      coreList = null;
    },
  };
}

function readCoreList(bytes: Uint8Array): string[] {
  const what = `${WHAT}: core list`;
  const r = new ByteReader(bytes, what);
  const n = r.uvarint();
  if (n > bytes.length) throw new Error(`${what}: bad count ${String(n)}`);
  const out: string[] = [];
  let prev: Uint8Array = new Uint8Array(0);
  for (let i = 0; i < n; i++) {
    const shared = r.uvarint();
    if (shared > prev.length) throw new Error(`${what}: bad shared prefix ${String(shared)}`);
    const suffix = r.bytes(r.uvarint());
    const name = new Uint8Array(shared + suffix.length);
    name.set(prev.subarray(0, shared));
    name.set(suffix, shared);
    let text: string;
    try {
      text = fromUtf8.decode(name);
    } catch (e) {
      throw new Error(`${what}: a core is not UTF-8`, { cause: e });
    }
    if (i > 0 && cmp(atIndex(out, i - 1), text) >= 0)
      throw new Error(`${what}: cores are out of order at ${text}`);
    out.push(text);
    prev = name;
  }
  if (!r.done) throw new Error(`${what}: bytes left`);
  return out;
}

/** Walks a core list's bytes, throwing (naming it) when they do not hold one. */
function checkCoreList(bytes: Uint8Array): void {
  const what = `${WHAT}: core list`;
  const r = new ByteReader(bytes, what);
  const n = r.uvarint();
  if (n > bytes.length) throw new Error(`${what}: bad count ${String(n)}`);
  let len = 0;
  for (let i = 0; i < n; i++) {
    const shared = r.uvarint();
    if (shared > len) throw new Error(`${what}: bad shared prefix ${String(shared)}`);
    len = shared + r.bytes(r.uvarint()).length;
  }
  if (!r.done) throw new Error(`${what}: bytes left`);
}

/**
 * The cores starting with `prefix` (equal to it when `exact`), at most
 * `limit`, found by walking the prefix-compressed list's bytes: no string is
 * made for a core that does not match. The whole list is walked (it is
 * sorted by UTF-16 code unit, not by byte), a few ms for California's.
 */
function coresStarting(bytes: Uint8Array, prefix: string, exact: boolean, limit: number): string[] {
  const want = utf8.encode(prefix);
  const r = new ByteReader(bytes, `${WHAT}: core list`);
  const n = r.uvarint();
  const out: string[] = [];
  let name = new Uint8Array(64);
  let len = 0;
  for (let i = 0; i < n && out.length < limit; i++) {
    const shared = r.uvarint();
    const suffix = r.bytes(r.uvarint());
    if (shared > len) throw new Error(`${WHAT}: core list: bad shared prefix ${String(shared)}`);
    if (shared + suffix.length > name.length) {
      const next = new Uint8Array(Math.max(name.length * 2, shared + suffix.length));
      next.set(name.subarray(0, shared));
      name = next;
    }
    name.set(suffix, shared);
    len = shared + suffix.length;
    if (len < want.length || (exact && len !== want.length)) continue;
    let k = 0;
    while (k < want.length && name[k] === want[k]) k++;
    if (k === want.length) out.push(fromUtf8.decode(name.subarray(0, len)));
  }
  return out;
}

/**
 * Walks one inflated block: `group` hears each core as it starts, `range`
 * each range of its postings, as dictionary ids (`variant`, `zip`, `place`),
 * `side` 0 for left and 1 for right, and `rf` the range flags (1 imputed).
 * Every byte is checked whatever the visitor keeps.
 */
function walkBlock(
  inflated: Uint8Array,
  first: string,
  d: Dictionaries,
  what: string,
  group: (core: string) => void,
  range: (
    chain: number,
    variant: number,
    side: 0 | 1,
    from: number,
    to: number,
    rf: number,
    zip: number,
    place: number,
  ) => void,
): void {
  const r = new ByteReader(inflated, what);
  const groups = r.uvarint();
  if (groups < 1 || groups > inflated.length)
    throw new Error(`${what}: bad core count ${String(groups)}`);
  let prev: Uint8Array = new Uint8Array(0);
  let prevName = "";
  for (let gi = 0; gi < groups; gi++) {
    const shared = r.uvarint();
    if (shared > prev.length || (gi === 0 && shared !== 0))
      throw new Error(`${what}: bad shared prefix ${String(shared)}`);
    const suffix = r.bytes(r.uvarint());
    const name = new Uint8Array(shared + suffix.length);
    name.set(prev.subarray(0, shared));
    name.set(suffix, shared);
    let text: string;
    try {
      text = fromUtf8.decode(name);
    } catch (e) {
      throw new Error(`${what}: a core is not UTF-8`, { cause: e });
    }
    if (gi === 0 && text !== first)
      throw new Error(`${what}: first core ${text} is not the directory's ${first}`);
    if (gi > 0 && cmp(prevName, text) >= 0)
      throw new Error(`${what}: cores are out of order at ${text}`);
    prev = name;
    prevName = text;
    group(text);
    const n = r.uvarint();
    if (n < 1 || n > inflated.length) throw new Error(`${what}: bad posting count ${String(n)}`);
    let chain = 0;
    let zip = 0;
    let place = 0;
    for (let i = 0; i < n; i++) {
      chain += r.uvarint();
      if (!Number.isSafeInteger(chain)) throw new Error(`${what}: chain id passes 2^53`);
      const flags = r.u8();
      if (
        (flags & 3) === 0 ||
        ((flags & 4) !== 0 && (flags & 1) === 0) ||
        ((flags & 8) !== 0 && (flags & 2) === 0) ||
        ((flags & 16) !== 0 && (flags & 1) === 0) ||
        ((flags & 32) !== 0 && (flags & 2) === 0) ||
        ((flags & 128) !== 0 && (flags & 112) !== 0)
      )
        throw new Error(`${what}: bad posting flags ${String(flags)}`);
      const escape = (flags & 128) !== 0;
      const same = (flags & 64) !== 0;
      const variant = r.uvarint();
      if (variant >= d.variants.length)
        throw new Error(`${what}: variant id outside the dictionary`);
      let left = 0;
      let right = 0;
      if (flags & 1) left = (flags & 4) !== 0 ? r.uvarint() + 2 : 1;
      if (flags & 2) right = (flags & 8) !== 0 ? r.uvarint() + 2 : 1;
      if (left > inflated.length || right > inflated.length)
        throw new Error(`${what}: bad range count ${String(Math.max(left, right))}`);
      let prevFrom = 0;
      for (let s = 0; s < 2; s++) {
        const sideImputed = (flags & (s === 0 ? 16 : 32)) !== 0;
        const count = s === 0 ? left : right;
        for (let k = 0; k < count; k++) {
          const from = prevFrom + r.svarint();
          const to = from + r.svarint();
          if (from < 0 || to < 0 || !Number.isSafeInteger(from) || !Number.isSafeInteger(to))
            throw new Error(`${what}: range ${String(from)}-${String(to)} is not a house number`);
          let rf = sideImputed ? 1 : 0;
          if (!same) {
            const code = r.u8();
            if ((code & ~(escape ? 7 : 6)) !== 0)
              throw new Error(`${what}: bad range flags ${String(code)}`);
            rf |= code;
          }
          if (rf & 2) zip = r.uvarint();
          if (rf & 4) place = r.uvarint();
          if (zip >= d.zips.length || place >= d.places.length)
            throw new Error(`${what}: zip or place id outside the dictionary`);
          prevFrom = from;
          range(chain, variant, s === 0 ? 0 : 1, from, to, rf, zip, place);
        }
      }
    }
  }
  if (!r.done) throw new Error(`${what}: bytes left after the last core`);
}

/** A block's postings for `core`, as entries before ordering. */
function decodeBlock(
  inflated: Uint8Array,
  core: string | null,
  first: string,
  d: Dictionaries,
  homeTile: (chainId: number) => [number, number],
  what: string,
): AddressEntry[] {
  const out: AddressEntry[] = [];
  let text = "";
  walkBlock(
    inflated,
    first,
    d,
    what,
    (c) => {
      text = c;
    },
    (chain, variant, side, from, to, rf, zip, place) => {
      if (core !== null && text !== core) return;
      const v = atIndex(d.variants, variant);
      const p = atIndex(d.places, place);
      out.push({
        core: text,
        dirp: v[0],
        type: v[1],
        dirs: v[2],
        side: side === 0 ? "L" : "R",
        from,
        to,
        imputed: (rf & 1) !== 0,
        zip: atIndex(d.zips, zip),
        place: p[0],
        cousub: p[1],
        tlid: chain,
        tile: homeTile(chain),
      });
    },
  );
  return out;
}

function hasCore(cores: string[], core: string): boolean {
  let lo = 0;
  let hi = cores.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cmp(atIndex(cores, mid), core) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo < cores.length && cores[lo] === core;
}

async function readV3(
  blob: Blob,
  homeTile: (chainId: number) => [number, number],
): Promise<AddressShard> {
  const head = await readRange(blob, 0, FIXED, WHAT);
  readStreetHeader(head, MAGIC, WHAT);
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const blockCount = view.getUint32(12, true);
  const dirLen = view.getUint32(16, true);
  const dictLen = view.getUint32(20, true);
  if (blockCount * 3 > dirLen)
    throw new Error(
      `${WHAT}: ${String(blockCount)} blocks do not fit a ${String(dirLen)}-byte directory`,
    );
  const section = await readRange(blob, FIXED, dirLen + dictLen, WHAT);
  const dr = new ByteReader(section.subarray(0, dirLen), `${WHAT}: directory`);
  const firsts: string[] = [];
  const offsets: number[] = [];
  const lengths: number[] = [];
  let at = FIXED + dirLen + dictLen;
  for (let i = 0; i < blockCount; i++) {
    const name = dr.bytes(dr.uvarint());
    try {
      firsts.push(fromUtf8.decode(name));
    } catch (e) {
      throw new Error(`${WHAT}: directory entry ${String(i)} is not UTF-8`, { cause: e });
    }
    const len = dr.uvarint();
    offsets.push(at);
    lengths.push(len);
    at += len;
  }
  if (!dr.done) throw new Error(`${WHAT}: bytes left in the directory`);
  for (let i = 1; i < blockCount; i++)
    if (cmp(atIndex(firsts, i - 1), atIndex(firsts, i)) > 0)
      throw new Error(`${WHAT}: directory is out of order at block ${String(i)}`);
  if (at !== blob.size)
    throw new Error(
      `${WHAT}: blocks end at ${String(at)} but the file is ${String(blob.size)} bytes`,
    );
  const dicts = await readDictionaries(section.subarray(dirLen));

  return {
    cores: () => [...dicts.cores],
    async lookup(core) {
      // A core not in the list has no postings; with the strings let go,
      // the blocks say so instead.
      if (dicts.loaded() && !hasCore(dicts.cores, core)) return [];
      // Blocks that may hold `core`: from the last one starting before it
      // (or the first starting at it) through the last starting at or before it.
      let lo = 0;
      let hi = blockCount;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cmp(atIndex(firsts, mid), core) < 0) lo = mid + 1;
        else hi = mid;
      }
      const start = lo > 0 ? lo - 1 : 0;
      const out: AddressEntry[] = [];
      for (let i = start; i < blockCount && cmp(atIndex(firsts, i), core) <= 0; i++) {
        const what = `${WHAT}: ${core} block ${String(i)}`;
        const packed = await readRange(blob, atIndex(offsets, i), atIndex(lengths, i), what);
        const inflated = await inflateNamed(packed, what);
        out.push(...decodeBlock(inflated, core, atIndex(firsts, i), dicts, homeTile, what));
      }
      const keyed = out.map((e) => ({ e, j: JSON.stringify(entryJson(e)) }));
      keyed.sort((a, b) => cmp(a.j, b.j));
      return keyed.map((k) => k.e);
    },
    dictionaries: () => dicts,
    releaseCores: () => {
      dicts.release();
    },
    coresStarting: (prefix, exact, limit) => dicts.starting(prefix, exact, limit),
    async walk(fn) {
      // One read of every block, inflated a batch at a time: per-block reads
      // and inflates one after another cost a round trip each.
      const base = FIXED + dirLen + dictLen;
      const all = await readRange(blob, base, blob.size - base, `${WHAT}: blocks`);
      let core = 0;
      for (let i = 0; i < blockCount; i += WALK_BATCH) {
        const end = Math.min(blockCount, i + WALK_BATCH);
        const batch: Promise<Uint8Array>[] = [];
        for (let b = i; b < end; b++) {
          const at = atIndex(offsets, b) - base;
          batch.push(
            inflateNamed(all.subarray(at, at + atIndex(lengths, b)), `${WHAT}: block ${String(b)}`),
          );
        }
        const inflated = await Promise.all(batch);
        for (let b = i; b < end; b++) {
          const what = `${WHAT}: block ${String(b)}`;
          walkBlock(
            atIndex(inflated, b - i),
            atIndex(firsts, b),
            dicts,
            what,
            (text) => {
              // Cores come in order: the next one in the list, or (a core
              // spread over blocks) the same one again.
              if (dicts.cores[core] !== text) core++;
              if (dicts.cores[core] !== text)
                throw new Error(`${what}: core ${text} is not in the core list`);
            },
            (chain, variant, _side, from, to, _rf, zip, place) => {
              fn(core, chain, variant, from, to, zip, place);
            },
          );
        }
      }
    },
    async scan(fn) {
      // Every block once, every core in it (a whole-shard pass costs one
      // inflate per block, where a lookup per core inflated each block once
      // per core it holds).
      for (let i = 0; i < blockCount; i++) {
        const what = `${WHAT}: block ${String(i)}`;
        const packed = await readRange(blob, atIndex(offsets, i), atIndex(lengths, i), what);
        const inflated = await inflateNamed(packed, what);
        for (const e of decodeBlock(inflated, null, atIndex(firsts, i), dicts, homeTile, what))
          fn(e);
      }
    },
  };
}

/** Opens a v3 ("ATA3") shard; anything else throws. */
export async function openAddressShard(
  blob: Blob,
  homeTile: (chainId: number) => [number, number],
): Promise<AddressShard> {
  const magic = new TextDecoder().decode(await readRange(blob, 0, 4, WHAT));
  if (magic === MAGIC) return readV3(blob, homeTile);
  throw new Error(`${WHAT}: magic ${JSON.stringify(magic)} is not ${MAGIC}`);
}
