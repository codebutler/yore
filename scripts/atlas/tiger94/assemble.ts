// scripts/atlas/tiger94/assemble.ts
// One state's GHP items (ghp.ts) assembled into the disc build's chains:
// one unit per state, shaped as `assembleCounty`'s result so
// `TigerDiscBuild.addAssembled` takes it unchanged.
//
// - Copies merge. A chain with a different ZIP code on each side is filed
//   once in each side's ZIP page, carrying that side's ranges; chains are
//   merged by their vertices (either direction), each copy's ranges turned
//   to the kept direction, each range keeping its page's ZIP.
// - Classes (the engine's layers, docs/superpowers/specs/2026-11-24-atlas-
//   tiger94.md § "Classes"): 0 streets, 1 highways, 2 interstates, 3
//   railroads; 4 and 5 are further names of a chain already filed (5 a
//   numbered route's, 4 any other), always on a class 0-3 chain's vertices.
//   Railroads are left out and counted; a further name becomes an alternate
//   name of the chain it repeats, or, where no chain is filed under it, a
//   chain of its own (counted).
// - The disc files no road class a router could trust (a ramp is filed as a
//   street, as are most state routes), so nothing routes: each chain
//   carries a draw code (apps/atlas/tiger/classes.ts `GHP_DRAW_CODES`) and
//   `addressed`, like the 1980 disc.
// - Datum, measured (the spec § "Datum"): NAD27 in the lower 48 and Alaska,
//   converted with NADCON; Hawaii's vertices are already on NAD83 to the
//   file's 11 m grid and are kept as filed. A chain with a vertex no grid
//   covers is a fault in the file; it is left out and listed by its key.
//
// Pure and headless (NADCON's grids are read from the repository).

import { atIndex } from "../../../apps/atlas/must.ts";
import { parseRoute, type Feature } from "../../../apps/atlas/tiger/names.ts";
import type { AssembledCounty, CountyStats, SideRange, TigerChain } from "../tiger/county.ts";
import { inHawaiiGrid, nad27ToNad83Covered } from "../tiger/datum.ts";
import type { GhpItem } from "./ghp.ts";
import { DIRECTIONS, STREET_TYPES } from "./ghp-tables.ts";
import type { ZipChainIndex } from "./ctyst.ts";

/** The engine's layer per class. */
export const GHP_CLASSES = [
  "Streets",
  "Highways",
  "Interstates",
  "Railroads",
  "Alt_Roads",
  "Route names",
] as const;

export interface GhpOffGrid {
  page: number;
  item: number;
  vertex: [number, number];
}

export interface GhpSummary {
  /** Items read, by class. */
  items: Record<string, number>;
  totalItems: number;
  /** Chains on the disc (after merging copies). */
  chains: number;
  /** Item copies merged into a chain already seen. */
  copiesMerged: number;
  /** Railroad chains left out. */
  railroads: number;
  /** Further names folded into their chain. */
  alternates: number;
  /** Further names whose chain is not filed, standing as chains of their own. */
  standalone: number;
  /** Ranges dropped as exact repeats of a range the chain already has. */
  repeatedRanges: number;
  /** Chains shorter than the files' 1e-4 degree grid, every vertex on one point: not drawn. */
  collapsed: number;
  /** The address ranges those chains carried, lost with them. */
  collapsedRanges: number;
  /** Total kept address ranges across all emitted chains. */
  ranges: number;
  /**
   * Chains left out because a vertex lies outside every datum grid: a value
   * the file itself carries out of the country (Alabama's page 938 item 54,
   * which the engine reads the same way). By the first copy's key, with the
   * vertex as filed.
   */
  offGrid: GhpOffGrid[];
  /** Chains by draw code. */
  byCode: Record<string, number>;
  zipChains: ZipChainIndex;
}

export interface GhpAssembly extends Omit<GhpSummary, "totalItems" | "ranges" | "zipChains"> {
  assembled: AssembledCounty;
}

function emptyStats(): CountyStats {
  return {
    chains: 0,
    roads: 0,
    routable: 0,
    byCfcc: {},
    a0xRouted: 0,
    unparsedRouteLike: {},
    skippedRanges: 0,
    excludedSides: 0,
    undocumentedFlags: {},
    unnamedCodes: {},
    nameConflicts: {},
    quirks: {},
  };
}

/** An item's name as a Feature, null when it has none. */
export function ghpFeature(it: GhpItem): Feature | null {
  if (it.name === "") return null;
  return {
    dirp: it.dirp >= 0 ? (DIRECTIONS[it.dirp] ?? "") : "",
    name: it.name,
    type: it.type > 0 ? (STREET_TYPES[it.type - 1] ?? "") : "",
    dirs: it.dirs >= 0 ? (DIRECTIONS[it.dirs] ?? "") : "",
  };
}

/**
 * How a chain draws: its layer, raised by a numbered route it is filed
 * under (its name or a further name): "GHP-P" an Interstate (layer 2),
 * "GHP-S" a highway (layer 1) or a chain filed under an Interstate or US
 * route, "GHP-A" one filed under a state route, "GHP" any other street.
 */
export function ghpDrawCode(layer: number, names: readonly Feature[], state: string): string {
  if (layer === 2) return "GHP-P";
  const kinds = new Set(names.map((f) => parseRoute(f, { sc: state === "45" })?.kind));
  if (layer === 1 || kinds.has("I") || kinds.has("US")) return "GHP-S";
  if (kinds.has("S")) return "GHP-A";
  return "GHP";
}

/** Whether a vertex (1e-4 degree, x positive west) lies in a grid `ghpToNad83` can convert. */
export function onGrid(p: readonly [number, number]): boolean {
  const lon = -p[0] * 100;
  const lat = p[1] * 100;
  return inHawaiiGrid(lon, lat) || nad27ToNad83Covered(lon, lat) !== null;
}

/** A vertex (1e-4 degree, x positive west, NAD27) in µdeg NAD83. Throws where no grid covers it. */
export function ghpToNad83(p: readonly [number, number]): [number, number] {
  const lon = -p[0] * 100;
  const lat = p[1] * 100;
  if (inHawaiiGrid(lon, lat)) return [lon, lat];
  const s = nad27ToNad83Covered(lon, lat);
  if (!s)
    throw new Error(
      `GHP vertex (${String(lon / 1e6)}, ${String(lat / 1e6)}) is outside every NADCON grid`,
    );
  return s;
}

const SLAB_SHIFT = 20;
const SLAB_SIZE = 1 << SLAB_SHIFT;
const SLAB_MASK = SLAB_SIZE - 1;

/** Block-allocated Int32Array coordinate store (4 MiB per block, zero copy on growth). */
class Int32Slab {
  readonly #blocks: Int32Array[] = [];
  length = 0;

  pushPts(pts: readonly (readonly [number, number])[]): number {
    const start = this.length;
    for (const p of pts) {
      this.#pushOne(p[0]);
      this.#pushOne(p[1]);
    }
    return start;
  }

  #pushOne(v: number): void {
    const i = this.length++;
    const bi = i >>> SLAB_SHIFT;
    let block = this.#blocks[bi];
    if (!block) {
      block = new Int32Array(SLAB_SIZE);
      this.#blocks[bi] = block;
    }
    block[i & SLAB_MASK] = v;
  }

  get(i: number): number {
    return atIndex(atIndex(this.#blocks, i >>> SLAB_SHIFT), i & SLAB_MASK);
  }
}

function growInt32(a: Int32Array, minLen: number, fill = 0): Int32Array {
  let cap = a.length;
  while (cap < minLen) cap *= 2;
  const next = new Int32Array(cap);
  next.set(a);
  if (fill !== 0) next.fill(fill, a.length);
  return next;
}

function growUint8(a: Uint8Array, minLen: number): Uint8Array {
  let cap = a.length;
  while (cap < minLen) cap *= 2;
  const next = new Uint8Array(cap);
  next.set(a);
  return next;
}

function mixHash(h: number, v: number): number {
  h ^= v | 0;
  return Math.imul(h, 0x01000193);
}

/** Commutative hash of `pts` so forward and reverse orientations land in the same bucket. */
function hashRawPts(pts: readonly (readonly [number, number])[]): number {
  let hf = 0x811c9dc5;
  let hr = 0x811c9dc5;
  for (let i = 0; i < pts.length; i++) {
    const pf = atIndex(pts, i);
    const pr = atIndex(pts, pts.length - 1 - i);
    hf = mixHash(mixHash(hf, pf[0]), pf[1]);
    hr = mixHash(mixHash(hr, pr[0]), pr[1]);
  }
  return (hf + hr) >>> 0;
}

function hashSlabPts(slab: Int32Slab, off: number, len: number): number {
  let hf = 0x811c9dc5;
  let hr = 0x811c9dc5;
  for (let i = 0; i < len; i++) {
    const fi = off + i * 2;
    const ri = off + (len - 1 - i) * 2;
    hf = mixHash(mixHash(hf, slab.get(fi)), slab.get(fi + 1));
    hr = mixHash(mixHash(hr, slab.get(ri)), slab.get(ri + 1));
  }
  return (hf + hr) >>> 0;
}

/** Chained flat hash table keying vertex lists modulo direction without string keys. */
class PtHashTable {
  readonly #slab: Int32Slab;
  #buckets = new Int32Array(1024).fill(-1);
  #next = new Int32Array(1024);
  #off = new Int32Array(1024);
  #len = new Int32Array(1024);
  #val = new Int32Array(1024);
  #hash = new Uint32Array(1024);
  #count = 0;

  constructor(slab: Int32Slab) {
    this.#slab = slab;
  }

  #eqFwd(e: number, pts: readonly (readonly [number, number])[]): boolean {
    const len = atIndex(this.#len, e);
    if (len !== pts.length) return false;
    const off = atIndex(this.#off, e);
    for (let i = 0; i < len; i++) {
      const p = atIndex(pts, i);
      if (this.#slab.get(off + i * 2) !== p[0] || this.#slab.get(off + i * 2 + 1) !== p[1])
        return false;
    }
    return true;
  }

  #eqRev(e: number, pts: readonly (readonly [number, number])[]): boolean {
    const len = atIndex(this.#len, e);
    if (len !== pts.length) return false;
    const off = atIndex(this.#off, e);
    for (let i = 0; i < len; i++) {
      const p = atIndex(pts, len - 1 - i);
      if (this.#slab.get(off + i * 2) !== p[0] || this.#slab.get(off + i * 2 + 1) !== p[1])
        return false;
    }
    return true;
  }

  #rehash(): void {
    const newCap = this.#buckets.length * 2;
    const nextBuckets = new Int32Array(newCap).fill(-1);
    const mask = newCap - 1;
    for (let e = 0; e < this.#count; e++) {
      const b = atIndex(this.#hash, e) & mask;
      this.#next[e] = atIndex(nextBuckets, b);
      nextBuckets[b] = e;
    }
    this.#buckets = nextBuckets;
  }

  find(
    pts: readonly (readonly [number, number])[],
  ): { val: number; flipped: boolean; off: number } | null {
    const h = hashRawPts(pts);
    const mask = this.#buckets.length - 1;
    for (let e = atIndex(this.#buckets, h & mask); e !== -1; e = atIndex(this.#next, e)) {
      if (atIndex(this.#hash, e) === h && this.#eqFwd(e, pts))
        return { val: atIndex(this.#val, e), flipped: false, off: atIndex(this.#off, e) };
    }
    for (let e = atIndex(this.#buckets, h & mask); e !== -1; e = atIndex(this.#next, e)) {
      if (atIndex(this.#hash, e) === h && this.#eqRev(e, pts))
        return { val: atIndex(this.#val, e), flipped: true, off: atIndex(this.#off, e) };
    }
    return null;
  }

  insert(pts: readonly (readonly [number, number])[], val: number): number {
    if ((this.#count + 1) * 10 > this.#buckets.length * 6) this.#rehash();
    const e = this.#count++;
    if (e >= this.#next.length) {
      this.#next = growInt32(this.#next, e + 1);
      this.#off = growInt32(this.#off, e + 1);
      this.#len = growInt32(this.#len, e + 1);
      this.#val = growInt32(this.#val, e + 1);
      const nh = new Uint32Array(this.#hash.length * 2);
      nh.set(this.#hash);
      this.#hash = nh;
    }
    const off = this.#slab.pushPts(pts);
    const len = pts.length;
    const h = hashSlabPts(this.#slab, off, len);
    const b = h & (this.#buckets.length - 1);
    this.#off[e] = off;
    this.#len[e] = len;
    this.#val[e] = val;
    this.#hash[e] = h;
    this.#next[e] = atIndex(this.#buckets, b);
    this.#buckets[b] = e;
    return off;
  }
}

const sameFeature = (a: Feature, b: Feature): boolean =>
  a.dirp === b.dirp && a.name === b.name && a.type === b.type && a.dirs === b.dirs;

/**
 * Streaming two-pass GHP state assembler backed by flat typed-array columns
 * so large states (California ~2M chains) assemble within container memory.
 */
export class GhpAssembler {
  readonly #state: string;
  readonly #counts: Record<string, number> = {};
  #totalItems = 0;

  #slab: Int32Slab | null = new Int32Slab();
  #byKey: PtHashTable | null;
  #railKeys: PtHashTable | null;

  #draftCount = 0;
  #dFirstPage = new Int32Array(1024);
  #dFirstItem = new Int32Array(1024);
  #dPtsOff = new Int32Array(1024);
  #dPtsLen = new Int32Array(1024);
  #dLayer = new Uint8Array(1024);
  #dRangeHead = new Int32Array(1024).fill(-1);
  #dRangeTail = new Int32Array(1024).fill(-1);
  #dPrimary: (Feature | null)[] = [];
  #dAlts: (Feature[] | null)[] = [];

  #rangeCount = 0;
  #rSide = new Uint8Array(1024);
  #rFrom = new Int32Array(1024);
  #rTo = new Int32Array(1024);
  #rZip = new Int32Array(1024);
  #rNext = new Int32Array(1024).fill(-1);

  #copiesMerged = 0;
  #railroads = 0;
  #alternates = 0;
  #standalone = 0;
  #repeatedRanges = 0;

  constructor(state: string) {
    this.#state = state;
    this.#byKey = new PtHashTable(this.#slab);
    this.#railKeys = new PtHashTable(this.#slab);
  }

  #countItem(cls: number, page: number, item: number): void {
    const name = GHP_CLASSES[cls];
    if (name === undefined)
      throw new Error(
        `GHP ${this.#state}: item ${String(page)}/${String(item)} has class ${String(cls)}`,
      );
    this.#counts[name] = (this.#counts[name] ?? 0) + 1;
    this.#totalItems++;
  }

  #addName(id: number, f: Feature | null): void {
    if (!f) return;
    const p = this.#dPrimary[id] ?? null;
    if (!p) {
      this.#dPrimary[id] = f;
      return;
    }
    if (sameFeature(p, f)) return;
    const alts = this.#dAlts[id];
    if (alts?.some((g) => sameFeature(g, f))) return;
    if (alts) alts.push(f);
    else this.#dAlts[id] = [f];
  }

  #file(it: GhpItem, layer: number): "new" | "merged" {
    const byKey = this.#byKey;
    if (!byKey) throw new Error("GhpAssembler already finalized");
    const found = byKey.find(it.pts);
    const fresh = found === null;
    let id: number;
    let flipped = false;
    if (found) {
      id = found.val;
      flipped = found.flipped;
    } else {
      id = this.#draftCount++;
      if (id >= this.#dFirstPage.length) {
        this.#dFirstPage = growInt32(this.#dFirstPage, id + 1);
        this.#dFirstItem = growInt32(this.#dFirstItem, id + 1);
        this.#dPtsOff = growInt32(this.#dPtsOff, id + 1);
        this.#dPtsLen = growInt32(this.#dPtsLen, id + 1);
        this.#dLayer = growUint8(this.#dLayer, id + 1);
        this.#dRangeHead = growInt32(this.#dRangeHead, id + 1, -1);
        this.#dRangeTail = growInt32(this.#dRangeTail, id + 1, -1);
      }
      const off = byKey.insert(it.pts, id);
      this.#dFirstPage[id] = it.page;
      this.#dFirstItem[id] = it.item;
      this.#dPtsOff[id] = off;
      this.#dPtsLen[id] = it.pts.length;
      this.#dLayer[id] = layer;
      this.#dPrimary[id] = null;
      this.#dAlts[id] = null;
    }
    const prevLayer = atIndex(this.#dLayer, id);
    if (layer === 2 || (layer === 1 && prevLayer === 0)) this.#dLayer[id] = layer;
    this.#addName(id, ghpFeature(it));
    for (const r of it.ranges) {
      const sideByte = flipped ? (r.side === "L" ? 1 : 0) : r.side === "L" ? 0 : 1;
      const from = flipped ? r.to : r.from;
      const to = flipped ? r.from : r.to;
      let cur = atIndex(this.#dRangeHead, id);
      let dup = false;
      while (cur !== -1) {
        if (
          atIndex(this.#rSide, cur) === sideByte &&
          atIndex(this.#rFrom, cur) === from &&
          atIndex(this.#rTo, cur) === to &&
          atIndex(this.#rZip, cur) === it.zip
        ) {
          dup = true;
          break;
        }
        cur = atIndex(this.#rNext, cur);
      }
      if (dup) {
        this.#repeatedRanges++;
        continue;
      }
      const ri = this.#rangeCount++;
      if (ri >= this.#rNext.length) {
        this.#rSide = growUint8(this.#rSide, ri + 1);
        this.#rFrom = growInt32(this.#rFrom, ri + 1);
        this.#rTo = growInt32(this.#rTo, ri + 1);
        this.#rZip = growInt32(this.#rZip, ri + 1);
        this.#rNext = growInt32(this.#rNext, ri + 1, -1);
      }
      this.#rSide[ri] = sideByte;
      this.#rFrom[ri] = from;
      this.#rTo[ri] = to;
      this.#rZip[ri] = it.zip;
      this.#rNext[ri] = -1;
      const tail = atIndex(this.#dRangeTail, id);
      if (tail === -1) this.#dRangeHead[id] = ri;
      else this.#rNext[tail] = ri;
      this.#dRangeTail[id] = ri;
    }
    return fresh ? "new" : "merged";
  }

  /** Pass 1: primary items (`cls <= 3`). Railroads are counted and kept out. */
  addPrimary(it: GhpItem): void {
    if (it.cls > 3) return;
    this.#countItem(it.cls, it.page, it.item);
    if (it.pts.length < 2)
      throw new Error(
        `GHP ${this.#state}: item ${String(it.page)}/${String(it.item)} has ${String(it.pts.length)} vertex`,
      );
    if (it.cls === 3) {
      const rails = this.#railKeys;
      if (!rails) throw new Error("GhpAssembler already finalized");
      if (!rails.find(it.pts)) {
        this.#railroads++;
        rails.insert(it.pts, 0);
      }
      return;
    }
    if (this.#file(it, it.cls) === "merged") this.#copiesMerged++;
  }

  /** Pass 2: further-name items (`cls >= 4`). Attaches to primary/railroad or stands alone. */
  addAlternate(it: GhpItem): void {
    if (it.cls < 4) return;
    this.#countItem(it.cls, it.page, it.item);
    const byKey = this.#byKey;
    const rails = this.#railKeys;
    if (!byKey || !rails) throw new Error("GhpAssembler already finalized");
    const found = byKey.find(it.pts);
    if (found) {
      this.#alternates++;
      this.#addName(found.val, ghpFeature(it));
      return;
    }
    if (rails.find(it.pts)) {
      this.#alternates++;
      return;
    }
    if (this.#file(it, 0) === "new") this.#standalone++;
    else this.#copiesMerged++;
  }

  /**
   * Releases deduplication hash tables, converts drafts to NAD83 in order, and
   * hands chains out in bounded chunks while building a compact ZIP point index.
   */
  stream(o: { chunkSize?: number; onChunk: (assembled: AssembledCounty) => void }): GhpSummary {
    this.#byKey = null;
    this.#railKeys = null;
    const slab = this.#slab;
    if (!slab) throw new Error("GhpAssembler already streamed");

    const maxChunk = o.chunkSize ?? 100_000;
    const byCode: Record<string, number> = {};
    let collapsed = 0;
    let collapsedRanges = 0;
    let keptChains = 0;
    let keptRanges = 0;
    const offGrid: GhpOffGrid[] = [];

    const nadSlab = new Int32Slab();
    const zipTlids: number[] = [];
    const zipOff: number[] = [];
    const zipLen: number[] = [];
    const zipBuckets = new Map<string, number[]>();
    const zipStrs = new Map<number, string>();
    const formatZip = (z: number): string => {
      let s = zipStrs.get(z);
      if (s === undefined) {
        s = String(z).padStart(5, "0");
        zipStrs.set(z, s);
      }
      return s;
    };

    const countRanges = (id: number): number => {
      let n = 0;
      for (let cur = atIndex(this.#dRangeHead, id); cur !== -1; cur = atIndex(this.#rNext, cur))
        n++;
      return n;
    };

    let chunk: TigerChain[] = [];
    let chunkByCode: Record<string, number> = {};
    let emittedCount = 0;
    const flushChunk = (): void => {
      const stats = emptyStats();
      stats.chains = emittedCount === 0 ? this.#totalItems : 0;
      stats.roads = chunk.length;
      stats.byCfcc = chunkByCode;
      emittedCount++;
      o.onChunk({ chains: chunk, landmarks: [], localities: [], counties: {}, stats });
      chunk = [];
      chunkByCode = {};
    };

    for (let id = 0; id < this.#draftCount; id++) {
      const off = atIndex(this.#dPtsOff, id);
      const len = atIndex(this.#dPtsLen, id);
      const pts: [number, number][] = [];
      let bad: [number, number] | null = null;
      for (let k = 0; k < len; k++) {
        const p: [number, number] = [slab.get(off + k * 2), slab.get(off + k * 2 + 1)];
        if (!onGrid(p)) {
          bad = p;
          break;
        }
        const q = ghpToNad83(p);
        const last = pts[pts.length - 1];
        if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);
      }
      if (bad) {
        offGrid.push({
          page: atIndex(this.#dFirstPage, id),
          item: atIndex(this.#dFirstItem, id),
          vertex: bad,
        });
        continue;
      }
      if (pts.length < 2) {
        collapsed++;
        collapsedRanges += countRanges(id);
        continue;
      }
      const primary = this.#dPrimary[id] ?? null;
      const alts = this.#dAlts[id] ?? [];
      const allNames = primary ? [primary, ...alts] : [];
      const cfcc = ghpDrawCode(atIndex(this.#dLayer, id), allNames, this.#state);
      byCode[cfcc] = (byCode[cfcc] ?? 0) + 1;
      chunkByCode[cfcc] = (chunkByCode[cfcc] ?? 0) + 1;

      const ranges: SideRange[] = [];
      const seenZips: number[] = [];
      for (let cur = atIndex(this.#dRangeHead, id); cur !== -1; cur = atIndex(this.#rNext, cur)) {
        const z = atIndex(this.#rZip, cur);
        if (!seenZips.includes(z)) seenZips.push(z);
        ranges.push({
          side: atIndex(this.#rSide, cur) === 0 ? "L" : "R",
          from: atIndex(this.#rFrom, cur),
          to: atIndex(this.#rTo, cur),
          imputed: false,
          zip: formatZip(z),
          place: "",
          cousub: "",
        });
      }
      const tlid =
        Number(this.#state) * 2 ** 24 +
        atIndex(this.#dFirstPage, id) * 2048 +
        atIndex(this.#dFirstItem, id);
      if (seenZips.length > 0) {
        const zid = zipTlids.length;
        zipTlids.push(tlid);
        zipOff.push(nadSlab.pushPts(pts));
        zipLen.push(pts.length);
        for (const z of seenZips) {
          const zs = formatZip(z);
          if (!zs) continue;
          const list = zipBuckets.get(zs);
          if (list) list.push(zid);
          else zipBuckets.set(zs, [zid]);
        }
      }

      keptChains++;
      keptRanges += ranges.length;
      chunk.push({
        tlid,
        cfcc,
        cls: null,
        primary,
        alts,
        pts,
        stateL: this.#state,
        stateR: this.#state,
        ranges,
        skippedRanges: 0,
        addressed: true,
      });
      if (chunk.length >= maxChunk) flushChunk();
    }

    // Drop the raw draft buffers once conversion completes.
    this.#slab = null;
    this.#dFirstPage = new Int32Array(0);
    this.#dFirstItem = new Int32Array(0);
    this.#dPtsOff = new Int32Array(0);
    this.#dPtsLen = new Int32Array(0);
    this.#dLayer = new Uint8Array(0);
    this.#dRangeHead = new Int32Array(0);
    this.#dRangeTail = new Int32Array(0);
    this.#dPrimary = [];
    this.#dAlts = [];
    this.#rSide = new Uint8Array(0);
    this.#rFrom = new Int32Array(0);
    this.#rTo = new Int32Array(0);
    this.#rZip = new Int32Array(0);
    this.#rNext = new Int32Array(0);

    if (chunk.length > 0 || emittedCount === 0) flushChunk();

    return {
      items: this.#counts,
      totalItems: this.#totalItems,
      chains: keptChains,
      copiesMerged: this.#copiesMerged,
      railroads: this.#railroads,
      alternates: this.#alternates,
      standalone: this.#standalone,
      repeatedRanges: this.#repeatedRanges,
      collapsed,
      collapsedRanges,
      ranges: keptRanges,
      offGrid,
      byCode,
      zipChains: {
        byZip: zipBuckets,
        tlidAt: (zid) => atIndex(zipTlids, zid),
        ptsAt: (zid) => {
          const n = atIndex(zipLen, zid);
          const off = atIndex(zipOff, zid);
          const pts: [number, number][] = [];
          for (let k = 0; k < n; k++)
            pts.push([nadSlab.get(off + k * 2), nadSlab.get(off + k * 2 + 1)]);
          return pts;
        },
      },
    };
  }
}

/** Assembles one state's items. `state` is its FIPS code, two digits. */
export function assembleGhp(items: readonly GhpItem[], state: string): GhpAssembly {
  const assembler = new GhpAssembler(state);
  for (const it of items) {
    if (it.cls <= 3) assembler.addPrimary(it);
  }
  for (const it of items) {
    if (it.cls >= 4) assembler.addAlternate(it);
  }
  const chains: TigerChain[] = [];
  const stats = emptyStats();
  const s = assembler.stream({
    chunkSize: Number.MAX_SAFE_INTEGER,
    onChunk: (a) => {
      for (const c of a.chains) chains.push(c);
      stats.chains += a.stats.chains;
      stats.roads += a.stats.roads;
      for (const [k, n] of Object.entries(a.stats.byCfcc))
        stats.byCfcc[k] = (stats.byCfcc[k] ?? 0) + n;
    },
  });
  return {
    assembled: { chains, landmarks: [], localities: [], counties: {}, stats },
    items: s.items,
    chains: s.chains,
    copiesMerged: s.copiesMerged,
    railroads: s.railroads,
    alternates: s.alternates,
    standalone: s.standalone,
    repeatedRanges: s.repeatedRanges,
    collapsed: s.collapsed,
    collapsedRanges: s.collapsedRanges,
    offGrid: s.offGrid,
    byCode: s.byCode,
  };
}
