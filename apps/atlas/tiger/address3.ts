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
//   dictionary  three deflate-raw JSON arrays, each uvarint length + bytes:
//               zips (strings), places ([place, cousub]), variants ([dirp, type, dirs])
//   blocks      each deflate-raw; inflated: uvarint core groups, per group
//               uvarint prefix bytes shared with the previous core of the block
//               (0 for the first), uvarint suffix bytes + suffix, uvarint
//               posting count, the postings.
//
// A posting is one (chain, name variant):
//   uvarint chain id − previous posting's of this core group (0 at the first)
//   u8 flags: 1 left present, 2 right present, 4 left has several ranges,
//             8 right has several ranges (a count − 2 follows)
//   uvarint variant id
//   per range, left side then right: svarint from − previous from (0 before the
//   posting's first), svarint to − from (negative when to < from), u8 flags
//   (1 imputed, 2 zip id follows, 4 place id follows; an id absent means the
//   previous range's, 0 before the first), then the ids.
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
  addressShardReader,
  cmp,
  entryJson,
  type AddressEntry,
  type AddressShard,
} from "./format.ts";

const MAGIC = "ATA3";
const V1_MAGIC = "ATA1";
const WHAT = "address shard";
export const ADDRESS_BLOCK_BYTES = 8192;
const FIXED = 24; // header, three u32s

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

/** Postings of one shard, filed one at a time; `finish` sorts, cuts and encodes. */
export class AddressShard3Builder {
  #postings: AddressPosting[] = [];
  #count = 0;

  add(p: AddressPosting): void {
    checkInt(p.chainId, "chain id");
    if (p.L.length + p.R.length === 0) throw new Error(`${WHAT}: ${p.core} posting has no range`);
    for (const r of ranges(p)) {
      checkInt(r.from, "range from");
      checkInt(r.to, "range to");
    }
    this.#postings.push({ ...p, L: p.L.map((r) => ({ ...r })), R: p.R.map((r) => ({ ...r })) });
    this.#count += p.L.length + p.R.length;
  }

  /** Entries added (one per range). */
  get count(): number {
    return this.#count;
  }

  /** The shard's bytes; the builder is empty afterwards. */
  finish(deflate: Deflate): Uint8Array {
    const postings = this.#postings;
    this.#postings = [];
    this.#count = 0;

    const dict = (keys: Set<string>): { list: string[]; id: Map<string, number> } => {
      const list = [...keys].sort(cmp);
      return { list, id: new Map(list.map((k, i) => [k, i])) };
    };
    const zipKeys = new Set<string>();
    const placeKeys = new Set<string>();
    const variantKeys = new Set<string>();
    const placeKey = (r: PostingRange): string => JSON.stringify([r.place, r.cousub]);
    const variantKey = (p: AddressPosting): string => JSON.stringify([p.dirp, p.type, p.dirs]);
    for (const p of postings) {
      variantKeys.add(variantKey(p));
      for (const r of ranges(p)) {
        zipKeys.add(r.zip);
        placeKeys.add(placeKey(r));
      }
    }
    const zips = dict(zipKeys);
    const places = dict(placeKeys);
    const variants = dict(variantKeys);
    const idOf = (d: { id: Map<string, number> }, k: string): number => {
      const v = d.id.get(k);
      if (v === undefined) throw new Error(`${WHAT}: dictionary lacks ${k}`);
      return v;
    };

    const keyed = postings.map((p) => ({
      p,
      variant: idOf(variants, variantKey(p)),
      tie: JSON.stringify([p.L, p.R]),
    }));
    keyed.sort(
      (a, b) =>
        cmp(a.p.core, b.p.core) ||
        a.p.chainId - b.p.chainId ||
        a.variant - b.variant ||
        cmp(a.tie, b.tie),
    );

    const encodePosting = (p: AddressPosting, variant: number, prevChain: number): Uint8Array => {
      const w = new ByteWriter();
      w.uvarint(p.chainId - prevChain);
      w.u8(
        (p.L.length > 0 ? 1 : 0) |
          (p.R.length > 0 ? 2 : 0) |
          (p.L.length > 1 ? 4 : 0) |
          (p.R.length > 1 ? 8 : 0),
      );
      w.uvarint(variant);
      if (p.L.length > 1) w.uvarint(p.L.length - 2);
      if (p.R.length > 1) w.uvarint(p.R.length - 2);
      let prevFrom = 0;
      let prevZip = 0;
      let prevPlace = 0;
      for (const r of ranges(p)) {
        w.svarint(r.from - prevFrom);
        w.svarint(r.to - r.from);
        const zip = idOf(zips, r.zip);
        const place = idOf(places, placeKey(r));
        w.u8((r.imputed ? 1 : 0) | (zip !== prevZip ? 2 : 0) | (place !== prevPlace ? 4 : 0));
        if (zip !== prevZip) w.uvarint(zip);
        if (place !== prevPlace) w.uvarint(place);
        prevFrom = r.from;
        prevZip = zip;
        prevPlace = place;
      }
      return w.finish();
    };

    // Cut blocks: a block closes once its encoded postings pass the target.
    interface Group {
      core: string;
      chunks: Uint8Array[];
      prevChain: number;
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
        let shared = 0;
        const max = Math.min(prev.length, name.length);
        while (shared < max && prev[shared] === name[shared]) shared++;
        w.uvarint(shared)
          .uvarint(name.length - shared)
          .bytes(name.subarray(shared));
        w.uvarint(g.chunks.length);
        for (const c of g.chunks) w.bytes(c);
        prev = name;
      }
      blocks.push({ first: atIndex(groups, 0).core, bytes: deflate(w.finish()) });
      groups = [];
      size = 0;
    };
    for (const k of keyed) {
      let g = groups.at(-1);
      if (g?.core !== k.p.core) {
        g = { core: k.p.core, chunks: [], prevChain: 0 };
        groups.push(g);
      }
      const bytes = encodePosting(k.p, k.variant, g.prevChain);
      g.chunks.push(bytes);
      g.prevChain = k.p.chainId;
      size += bytes.length;
      if (size > ADDRESS_BLOCK_BYTES) seal();
    }
    seal();

    const dir = new ByteWriter();
    for (const b of blocks) {
      const name = utf8.encode(b.first);
      dir.uvarint(name.length).bytes(name).uvarint(b.bytes.length);
    }
    const dirBytes = dir.finish();
    const dictW = new ByteWriter();
    const rows: unknown[][] = [
      zips.list,
      places.list.map((k) => JSON.parse(k) as unknown),
      variants.list.map((k) => JSON.parse(k) as unknown),
    ];
    for (const rowsOf of rows) {
      const packed = deflate(utf8.encode(JSON.stringify(rowsOf)));
      dictW.uvarint(packed.length).bytes(packed);
    }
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
}

interface Dictionaries {
  zips: string[];
  places: [string, string][];
  variants: [string, string, string][];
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
  if (!r.done) throw new Error(`${WHAT}: bytes left after the dictionaries`);
  return {
    zips: strings(parts[0], 0, `${WHAT}: zip dictionary`).map((x) => atIndex(x, 0)),
    places: strings(parts[1], 2, `${WHAT}: place dictionary`) as [string, string][],
    variants: strings(parts[2], 3, `${WHAT}: variant dictionary`) as [string, string, string][],
  };
}

/** A block's postings for `core`, as entries before ordering. */
function decodeBlock(
  inflated: Uint8Array,
  core: string,
  first: string,
  d: Dictionaries,
  homeTile: (chainId: number) => [number, number],
  what: string,
): AddressEntry[] {
  const r = new ByteReader(inflated, what);
  const groups = r.uvarint();
  if (groups < 1 || groups > inflated.length)
    throw new Error(`${what}: bad core count ${String(groups)}`);
  const out: AddressEntry[] = [];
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
    const n = r.uvarint();
    if (n < 1 || n > inflated.length) throw new Error(`${what}: bad posting count ${String(n)}`);
    let chain = 0;
    for (let i = 0; i < n; i++) {
      chain += r.uvarint();
      if (!Number.isSafeInteger(chain)) throw new Error(`${what}: chain id passes 2^53`);
      const flags = r.u8();
      if (
        (flags & ~15) !== 0 ||
        (flags & 3) === 0 ||
        ((flags & 4) !== 0 && (flags & 1) === 0) ||
        ((flags & 8) !== 0 && (flags & 2) === 0)
      )
        throw new Error(`${what}: bad posting flags ${String(flags)}`);
      const v = d.variants[r.uvarint()];
      if (!v) throw new Error(`${what}: variant id outside the dictionary`);
      const counts = [0, 0];
      for (const [s, bit, multi] of [
        [0, 1, 4],
        [1, 2, 8],
      ] as const) {
        if ((flags & bit) === 0) continue;
        counts[s] = (flags & multi) !== 0 ? r.uvarint() + 2 : 1;
        if (counts[s] > inflated.length)
          throw new Error(`${what}: bad range count ${String(counts[s])}`);
      }
      let prevFrom = 0;
      let zip = 0;
      let place = 0;
      for (const [s, side] of (["L", "R"] as const).entries()) {
        for (let k = 0; k < (counts[s] ?? 0); k++) {
          const from = prevFrom + r.svarint();
          const to = from + r.svarint();
          if (from < 0 || to < 0 || !Number.isSafeInteger(from) || !Number.isSafeInteger(to))
            throw new Error(`${what}: range ${String(from)}-${String(to)} is not a house number`);
          const rf = r.u8();
          if ((rf & ~7) !== 0) throw new Error(`${what}: bad range flags ${String(rf)}`);
          if (rf & 2) zip = r.uvarint();
          if (rf & 4) place = r.uvarint();
          const z = d.zips[zip];
          const p = d.places[place];
          if (z === undefined || !p)
            throw new Error(`${what}: zip or place id outside the dictionary`);
          prevFrom = from;
          if (text !== core) continue;
          out.push({
            core: text,
            dirp: v[0],
            type: v[1],
            dirs: v[2],
            side,
            from,
            to,
            imputed: (rf & 1) !== 0,
            zip: z,
            place: p[0],
            cousub: p[1],
            tlid: chain,
            tile: homeTile(chain),
          });
        }
      }
    }
  }
  if (!r.done) throw new Error(`${what}: bytes left after the last core`);
  return out;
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
    cores() {
      throw new Error(`${WHAT}: a v3 shard lists no cores (only each block's first)`);
    },
    async lookup(core) {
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
  };
}

/** Opens a v1 ("ATA1") or v3 ("ATA3") shard; anything else throws. */
export async function openAddressShard(
  blob: Blob,
  homeTile: (chainId: number) => [number, number],
): Promise<AddressShard> {
  const magic = new TextDecoder().decode(await readRange(blob, 0, 4, WHAT));
  if (magic === V1_MAGIC) return addressShardReader(blob);
  if (magic === MAGIC) return readV3(blob, homeTile);
  throw new Error(`${WHAT}: magic ${JSON.stringify(magic)} is neither ${V1_MAGIC} nor ${MAGIC}`);
}
