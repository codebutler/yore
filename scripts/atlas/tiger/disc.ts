// scripts/atlas/tiger/disc.ts
// The TIGER disc build's data stages, on disk under a work directory so a
// national build stays within a bounded memory (scripts/atlas/
// build-tiger-edition.mjs fetches the counties and packs the ISO around
// them):
//
// 1. `addCounty` (per county, any order): assemble RT records (unknown
//    CFCCs collected, not thrown), then `addAssembled`: append the county
//    pass (buckets.ts), every road chain to the bucket files. A shapefile
//    year assembles its counties itself and calls `addAssembled`.
//    `endCounties` fails the build with every unknown code.
// 2. `buildStreets`: the street pass (street-pass.ts) gives every road
//    chain, drawn-only ones too, one home tile and a chain id, and writes
//    streets.bin, graph.bin v3, lines.bin, the v3 address shards and the
//    Find files (places.json.gz with the RT7 landmarks).
//
// Every output is deterministic: the same counties give the same bytes,
// whatever order they were added in.

import { atIndex, must } from "../../../apps/atlas/must.ts";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";
import { AppendLedger } from "./append-ledger.ts";
import {
  decodeLine,
  encodeLine,
  type Landmark,
  type Locality,
} from "../../../apps/atlas/tiger/format.ts";
import type { TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import {
  DIME_CODE,
  drawClass,
  isDimeCode,
  isRoadDrawClass,
  isExpediaCode,
  isGhpCode,
} from "../../../apps/atlas/tiger/classes.ts";
import {
  stitchOverviewOrdered,
  type SequencedOverviewLine,
  type SequencedOverviewSegment,
} from "./dime-overview.ts";
import { AddressShard3Builder, type AddressPosting } from "../../../apps/atlas/tiger/address3.ts";
import { encodeGraph3 } from "../../../apps/atlas/tiger/graph3.ts";
import { encodeLines, encodeLineSet, type LineClass } from "../../../apps/atlas/tiger/lines.ts";
import { STREET_Q, streetCm } from "../../../apps/atlas/tiger/street-length.ts";
import {
  BUCKET_TILES,
  STREET_TILE_MICRO,
  type StreetClass,
} from "../../../apps/atlas/tiger/streets.ts";
import { countyPass, parseRecords, type BucketOptions, type BucketSource } from "./buckets.ts";
import { assembleCounty, type AssembledCounty, type CountyStats } from "./county.ts";
import { memProbe, memWorst, memWorstReport } from "./mem-debug.ts";
import { countyDisplayName, geomLines, highwayRows, placesFile } from "./find.ts";
import {
  buildGraphFrom,
  graphRoadKey,
  type GraphBuildStats,
  type GraphSource,
} from "./graph-build.ts";
import { STREET_DP_METERS } from "./quantize.ts";
import { FAMILY } from "./layouts.ts";
import type { RecordType, Vintage } from "./reader.ts";
import { isShpYear, type ShpYear } from "./shp-years.ts";
import type { NhpnYear } from "../nhpn/sources.ts";
import {
  deflateRaw9,
  runStreetBuckets,
  streetClasses,
  type StreetPassStats,
} from "./street-pass.ts";
import { StreetsWriter } from "./streets-writer.ts";

/** A disc's edition year: a fixed-width record release or a TIGER/Line shapefile year. */
export type EditionYear = Vintage | ShpYear | NhpnYear;
/**
 * A disc's year: a TIGER edition's, 1980 (the GBF/DIME city maps, `codes:
 * "dime"`) or 1994 (Strategic Mapping's TIGER 94 geocoder files, `codes:
 * "ghp"`).
 */
export type DiscYear = EditionYear | 1980 | 1994;

/** The code systems whose discs draw and find addresses but never route. */
type DrawOnlyCodes = "dime" | "expedia" | "ghp";
const isDrawOnly = (codes: string): codes is DrawOnlyCodes =>
  codes === "dime" || codes === "expedia" || codes === "ghp";

/** A 650 MiB CD: no disc's ISO may be larger (the shapefile years' gate). */
export const CD_BYTES = 681_574_400;

/**
 * Whether an ISO of `bytes` may stand: at most CD_BYTES, or any size with
 * `--allow-oversize` (measurement only; such a disc is never published).
 * `line` is what to print after the ISO's name when it is over, else null.
 */
export function cdVerdict(
  bytes: number,
  allowOversize: boolean,
): { ok: boolean; line: string | null } {
  if (bytes <= CD_BYTES) return { ok: true, line: null };
  return {
    ok: allowOversize,
    line: `is ${String(bytes)} bytes, over the 650 MiB CD (${CD_BYTES.toLocaleString("en-US")})`,
  };
}

/** A chain code is an MTFCC (S1400) when it matches this; else a CFCC (A41). */
const MTFCC_CODE = /^S\d{4}$/;

export const gzip = (b: Uint8Array): Uint8Array => gzipSync(b, { level: 9 });
const utf8 = new TextEncoder();

/** The disc's paths (meta.json's `tiger` member). */
export const DISC_PATHS = {
  streets: "/streets.bin",
  lines: "/routing/lines.bin",
  graph: "/routing/graph.bin",
  places: "/places.json.gz",
  highways: "/find/highways.json.gz",
  address: "/address/{ss}.bin",
} as const;

/**
 * A full garbage collection (Bun.gc), between stages: Bun collects lazily,
 * so a stage's dropped buffers would otherwise still count in the next
 * stage's resident memory.
 */
export function collectGarbage(): void {
  Bun.gc(true);
  heapAfterGc = process.memoryUsage().heapUsed;
  sampleRss();
}

/**
 * How much the JS heap may grow past its size after the last full
 * collection before the bucket pass forces another. The pass used to force
 * one before every bucket (4,005 nationally), which was half its time
 * (Task 18b profile of NJ 2006: 9.9 s of 19.1 s). Bun's own collector still
 * runs in between; this only bounds how much garbage a slow one can leave.
 * The heap is Bun's `heapUsed`, which counts JS objects and strings, not
 * array storage. Measured on national 2006 (M1 Pro): the bucket passes took
 * 614 s instead of 852 s (CPU 632 s instead of 1,231 s), their peak RSS
 * 5.12 GB instead of 4.68 GB, the build's peak (graph and address stages)
 * unchanged in kind.
 */
export const BUCKET_GC_GROWTH = 512 * 1048576;

let heapAfterGc = 0;

/** A full collection, only when the heap has grown `BUCKET_GC_GROWTH` since the last. */
export function collectGarbageIfGrown(
  growth: number = BUCKET_GC_GROWTH,
  heapUsed: () => number = () => process.memoryUsage().heapUsed,
): boolean {
  if (heapUsed() - heapAfterGc < growth) return false;
  collectGarbage();
  return true;
}

export { forEachLine } from "./append-ledger.ts";

/** Peak resident memory seen so far, bytes (sampled at every stage step). */
let peakRss = 0;
export function sampleRss(): number {
  const r = process.memoryUsage().rss;
  if (r > peakRss) peakRss = r;
  return r;
}
export function peakRssMb(): number {
  sampleRss();
  return Math.round(peakRss / 1048576);
}

/**
 * Wall and CPU time per build stage, for `<iso>.json`'s `stages`. `cpuMs`
 * is this process's own CPU (a stage run as a child adds `childCpuMs`); `cores` = (cpu + child cpu) / wall. Inside the county
 * pass the sub-steps run concurrently, so their wall times are summed busy
 * time (`calls` of them), not elapsed time.
 */
export interface StageTime {
  wallMs: number;
  cpuMs: number;
  childCpuMs: number;
  calls: number;
  /** The largest peak RSS of a child run in this stage (archive.mjs `run`). */
  childPeakRssMb?: number;
}
export class StageClock {
  readonly stages: Record<string, StageTime> = {};
  add(name: string, wallMs: number, cpuMs: number, childCpuMs = 0): void {
    const t = (this.stages[name] ??= { wallMs: 0, cpuMs: 0, childCpuMs: 0, calls: 0 });
    t.wallMs += wallMs;
    t.cpuMs += cpuMs;
    t.childCpuMs += childCpuMs;
    t.calls++;
  }
  /** Times a synchronous step (its CPU is exactly this process's). */
  time<T>(name: string, fn: () => T): T {
    const w = performance.now();
    const c = cpuMs();
    try {
      return fn();
    } finally {
      this.add(name, performance.now() - w, cpuMs() - c);
    }
  }
  /** The stages with cores used, rounded for the record. */
  report(): Record<string, StageTime & { cores: number }> {
    const r = (n: number): number => Math.round(n);
    return Object.fromEntries(
      Object.entries(this.stages).map(([k, t]) => [
        k,
        {
          wallMs: r(t.wallMs),
          cpuMs: r(t.cpuMs),
          childCpuMs: r(t.childCpuMs),
          calls: t.calls,
          ...(t.childPeakRssMb !== undefined ? { childPeakRssMb: t.childPeakRssMb } : {}),
          cores: t.wallMs > 0 ? Math.round(((t.cpuMs + t.childCpuMs) / t.wallMs) * 100) / 100 : 0,
        },
      ]),
    );
  }
}
export function cpuMs(): number {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
}

/** Totals of the counties' `CountyStats`. */
export type StatTotals = Omit<CountyStats, "unnamedCodes"> & {
  unnamedCodes: Record<string, number>;
};

function addCounts(into: Record<string, number>, from: Record<string, number>, prefix = ""): void {
  for (const [k, n] of Object.entries(from)) into[prefix + k] = (into[prefix + k] ?? 0) + n;
}

/**
 * A growable typed column, in blocks of 2^20 rows: growing never copies,
 * and holds at most one block of slack (a doubling array held up to twice
 * its rows, plus a copy while it grew: 8.7M graph chains' columns peaked
 * near 1.4 GB that way in a national 1992 build).
 */
class Column<T extends Float64Array | Int32Array | Uint32Array | Uint8Array> {
  static readonly SHIFT = 20;
  #blocks: T[] = [];
  length = 0;
  constructor(private readonly make: (n: number) => T) {}
  push(v: number): void {
    const b = this.length >>> Column.SHIFT;
    if (b === this.#blocks.length) this.#blocks.push(this.make(1 << Column.SHIFT));
    must(this.#blocks[b], "column block")[this.length & ((1 << Column.SHIFT) - 1)] = v;
    this.length++;
  }
  get(i: number): number {
    if (i >= this.length)
      throw new RangeError(`column: row ${String(i)} of ${String(this.length)}`);
    return atIndex(
      must(this.#blocks[i >>> Column.SHIFT], "column block"),
      i & ((1 << Column.SHIFT) - 1),
    );
  }
  /** Lets go of every row. */
  release(): void {
    this.#blocks = [];
    this.length = 0;
  }
}

/**
 * Graph chains spooled to disk: each line written once (`encodeLine`), only
 * the topology kept in columns. `source()` is the chains in TLID order.
 */
export class GraphSpool {
  readonly #fd: number;
  #offset = 0;
  readonly #tlid = new Column((n) => new Float64Array(n));
  readonly #ends = new Column((n) => new Int32Array(n)); // x0, y0, x1, y1
  readonly #layers = new Column((n) => new Uint8Array(n)); // l0 | l1 << 1
  readonly #cm = new Column((n) => new Float64Array(n));
  readonly #road = new Column((n) => new Uint32Array(n));
  readonly #at = new Column((n) => new Float64Array(n)); // offset, length
  readonly #roadIndex = new Map<string, number>();
  readonly #roadKeys: string[] = [];

  /** `cm`: a chain's length in centimetres (`streetCm`). */
  constructor(
    private readonly path: string,
    private readonly cm: (pts: [number, number][]) => number,
  ) {
    this.#fd = openSync(path, "w");
  }

  add(c: TopoChain): void {
    const bytes = encodeLine(c.pts);
    writeSync(this.#fd, bytes);
    this.#tlid.push(c.tlid);
    const a = atIndex(c.pts, 0);
    const b = atIndex(c.pts, c.pts.length - 1);
    this.#ends.push(a[0]);
    this.#ends.push(a[1]);
    this.#ends.push(b[0]);
    this.#ends.push(b[1]);
    this.#layers.push(c.ends[0] | (c.ends[1] << 1));
    this.#cm.push(this.cm(c.pts));
    const key = graphRoadKey(c);
    let r = this.#roadIndex.get(key);
    if (r === undefined) {
      r = this.#roadKeys.length;
      this.#roadIndex.set(key, r);
      this.#roadKeys.push(key);
    }
    this.#road.push(r);
    this.#at.push(this.#offset);
    this.#at.push(bytes.length);
    this.#offset += bytes.length;
  }

  get count(): number {
    return this.#tlid.length;
  }

  /** The spooled chains in TLID order; closes the spool for writing. */
  source(): GraphSource & { close(): void } {
    closeSync(this.#fd);
    const n = this.count;
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => this.#tlid.get(a) - this.#tlid.get(b) || a - b);
    const fd = openSync(this.path, "r");
    return {
      count: n,
      tlid: (i) => this.#tlid.get(atIndex(order, i)),
      end: (i, e) => [
        this.#ends.get(4 * atIndex(order, i) + 2 * e),
        this.#ends.get(4 * atIndex(order, i) + 2 * e + 1),
      ],
      layer: (i, e) => ((this.#layers.get(atIndex(order, i)) >> e) & 1) as 0 | 1,
      roadKey: (i) => atIndex(this.#roadKeys, this.#road.get(atIndex(order, i))),
      cm: (i) => this.#cm.get(atIndex(order, i)),
      pts: (i) => {
        const j = atIndex(order, i);
        const len = this.#at.get(2 * j + 1);
        const buf = new Uint8Array(len);
        if (readSync(fd, buf, 0, len, this.#at.get(2 * j)) !== len)
          throw new Error(`graph spool: short read of chain ${String(this.#tlid.get(j))}`);
        return decodeLine(buf);
      },
      // The columns go with the source: nothing reads the spool after it.
      close: () => {
        closeSync(fd);
        for (const c of [this.#tlid, this.#ends, this.#layers, this.#cm, this.#road, this.#at])
          c.release();
        this.#roadIndex.clear();
        this.#roadKeys.length = 0;
      },
    };
  }
}

/**
 * Bucket files: `<work>/buckets/<x>,<y>.ndjson`, each read back only once
 * `ledger` confirms it holds exactly what this build appended (a bucket the
 * disk lost or changed fails naming it, never as a bare parse error).
 */
function fileBuckets(dir: string, ledger: AppendLedger): BucketSource {
  const path = (k: string) => join(dir, `${k}.ndjson`);
  return {
    keys: () => {
      const keys = ledger.paths().map((p) => basename(p, ".ndjson"));
      const written = new Set(keys);
      const stray = existsSync(dir)
        ? readdirSync(dir).filter(
            (f) => f.endsWith(".ndjson") && !written.has(f.slice(0, -".ndjson".length)),
          )
        : [];
      if (stray.length)
        throw new Error(
          `${dir}: bucket files this build never wrote: ${stray.slice(0, 5).join(", ")}`,
        );
      return keys;
    },
    read: (k) => {
      collectGarbageIfGrown(); // the earlier buckets' chains are garbage now
      return parseRecords(ledger.readText(path(k)), `bucket ${path(k)}`);
    },
  };
}

/** What `buildStreets` wrote and counted. */
export interface StreetResult {
  /**
   * Bytes of each part as written. `streets` is the whole streets.bin;
   * `streetsNames` is the part of it that is names blocks (so geometry is
   * `streets − streetsNames`).
   */
  parts: {
    streets: number;
    streetsNames: number;
    graph: number;
    lines: number;
    address: number;
    places: number;
    highways: number;
  };
  pass: StreetPassStats;
  /** Null on a `routing: false` build, which builds no graph. */
  graph: GraphBuildStats | null;
  /** States with an address shard, sorted. */
  addressStates: string[];
  /** Address ranges written, per state. */
  addressEntries: Record<string, number>;
  /** Address ranges in states the disc does not cover, per state (not written). */
  addressDropped: Record<string, number>;
  highways: number;
  /** meta.json's `tiger.classes`: class index → [cfcc, routing class or null]. */
  classes: StreetClass[];
}

const OVERVIEW_SHARDS = 32;
const OVERVIEW_FLUSH_BYTES = 65_536;
const OVERVIEW_CLASSES: readonly LineClass[] = ["P", "S", "A", "L", "O"];
const OVERVIEW_CLASS_BYTE: Record<LineClass, number> = { P: 0, S: 1, A: 2, L: 3, O: 4 };

function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Disk-backed 32-shard overview spool for draw-only builds (`1980`, `1994`, `1997 Streets`). */
class OverviewSpool {
  readonly #dir: string;
  readonly #bufs: (Buffer | null)[] = Array.from({ length: OVERVIEW_SHARDS }, () => null);
  readonly #used = new Int32Array(OVERVIEW_SHARDS);
  count = 0;

  constructor(dir: string) {
    this.#dir = dir;
  }

  #path(shard: number): string {
    return join(this.#dir, `${String(shard).padStart(2, "0")}.bin`);
  }

  #flushShard(shard: number): void {
    const used = atIndex(this.#used, shard);
    if (used === 0) return;
    const buf = atIndex(this.#bufs, shard);
    if (buf) appendFileSync(this.#path(shard), buf.subarray(0, used));
    this.#used[shard] = 0;
    this.#bufs[shard] = null;
  }

  add(key: string, cls: LineClass, pts: readonly [number, number][], seqOverride?: number): void {
    const seq = seqOverride ?? this.count;
    this.count++;
    if (!Number.isInteger(seq) || seq < 0 || seq > 0xffff_ffff) {
      throw new Error(`overview sequence out of range: ${String(seq)}`);
    }
    const keyLen = Buffer.byteLength(key, "utf8");
    if (keyLen > 0xffff) throw new Error(`overview key too long (${String(keyLen)} bytes)`);
    const recLen = 11 + keyLen + pts.length * 8;
    const shard = fnv1a32(key) & (OVERVIEW_SHARDS - 1);
    const writeRecord = (buf: Buffer, at: number): void => {
      buf.writeUInt32LE(seq, at);
      buf[at + 4] = OVERVIEW_CLASS_BYTE[cls];
      buf.writeUInt16LE(keyLen, at + 5);
      buf.write(key, at + 7, keyLen, "utf8");
      const nOff = at + 7 + keyLen;
      buf.writeUInt32LE(pts.length, nOff);
      let pOff = nOff + 4;
      for (const pt of pts) {
        buf.writeInt32LE(pt[0], pOff);
        buf.writeInt32LE(pt[1], pOff + 4);
        pOff += 8;
      }
    };
    if (recLen > OVERVIEW_FLUSH_BYTES) {
      this.#flushShard(shard);
      const rec = Buffer.allocUnsafe(recLen);
      writeRecord(rec, 0);
      appendFileSync(this.#path(shard), rec);
      return;
    }
    let used = atIndex(this.#used, shard);
    if (used + recLen > OVERVIEW_FLUSH_BYTES) {
      this.#flushShard(shard);
      used = 0;
    }
    let buf = atIndex(this.#bufs, shard);
    if (!buf) {
      buf = Buffer.allocUnsafe(OVERVIEW_FLUSH_BYTES);
      this.#bufs[shard] = buf;
    }
    writeRecord(buf, used);
    this.#used[shard] = used + recLen;
  }

  flush(): void {
    for (let s = 0; s < OVERVIEW_SHARDS; s++) this.#flushShard(s);
  }

  stitchAll(rank?: (seq: number) => number): SequencedOverviewLine[] {
    this.flush();
    const stitched: SequencedOverviewLine[] = [];
    for (let s = 0; s < OVERVIEW_SHARDS; s++) {
      const path = this.#path(s);
      if (!existsSync(path)) continue;
      const raw = readFileSync(path);
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      const segs: SequencedOverviewSegment[] = [];
      let off = 0;
      while (off < raw.length) {
        const seq = view.getUint32(off, true);
        const cls = atIndex(OVERVIEW_CLASSES, raw[off + 4] ?? 0);
        const keyLen = view.getUint16(off + 5, true);
        const keyStart = off + 7;
        const key = raw.toString("utf8", keyStart, keyStart + keyLen);
        const nOff = keyStart + keyLen;
        const nPts = view.getUint32(nOff, true);
        let pOff = nOff + 4;
        const pts: [number, number][] = [];
        for (let i = 0; i < nPts; i++) {
          pts.push([view.getInt32(pOff, true), view.getInt32(pOff + 4, true)]);
          pOff += 8;
        }
        segs.push({ seq, cls, key, pts });
        off = pOff;
      }
      for (const line of stitchOverviewOrdered(segs)) {
        if (rank) line.first = rank(line.first);
        stitched.push(line);
      }
      collectGarbageIfGrown();
    }
    stitched.sort((a, b) => a.first - b.first);
    return stitched;
  }
}

export class TigerDiscBuild {
  readonly #year: DiscYear | null;
  readonly #codes: "cfcc" | "mtfcc" | "regional" | DrawOnlyCodes;
  readonly #routing: boolean;
  readonly #unclassifiedOverview: boolean;
  readonly #dpMeters: number;
  readonly #junctions: "layered" | "noded";
  readonly #work: string;
  readonly #keepStages: boolean;
  /** What each bucket file was given (`fileBuckets` checks it back). */
  readonly #buckets = new AppendLedger();
  /** Per-stage times (`StageClock`); the caller adds its own stages to it. */
  readonly clock = new StageClock();
  readonly #o: BucketOptions;
  readonly #unknown: Record<string, number> = {};
  readonly #localities: Locality[] = [];
  readonly #counties: Record<string, string> = {};
  readonly #zips: Record<string, string> = {};
  readonly #postcodeDistricts = new Map<string, Set<string>>();
  readonly #countyFips: string[] = [];
  readonly #landmarks: Landmark[] = [];
  /** A draw-only build's streets selected for its overview, sharded on disk (dime-overview.ts). */
  readonly #overview: OverviewSpool;
  #overviewRank?: (seq: number) => number;
  #bbox: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  readonly totals: StatTotals = {
    chains: 0,
    roads: 0,
    routable: 0,
    byCfcc: {},
    a0xRouted: 0,
    unparsedRouteLike: {},
    skippedRanges: 0,
    excludedSides: 0,
    undocumentedFlags: {},
    nameConflicts: {},
    unnamedCodes: {},
    quirks: {},
  };

  /**
   * `keepStages`: leave each stage's files when the next stage has read them
   * (`--keep-work`). By default the bucket files go once the bucket pass has
   * run, the spools and address files once read: a national build's stages would otherwise sit on
   * disk together (about 42 GB for 2006).
   *
   * `codes`: the code system every chain carries, CFCC (the record years,
   * the default) or MTFCC (the shapefile years); `addAssembled` refuses a
   * chain of the other. `dpMeters`: the street pass's Douglas–Peucker
   * tolerance (default `STREET_DP_METERS`), the lever that keeps a large
   * year on a CD. `codes: "dime"` is the 1980 GBF/DIME build and `codes:
   * "ghp"` the 1994 build: every chain carries the family's draw code
   * (dime-assemble.ts, tiger94/assemble.ts) and the disc has no routing
   * (no graph and no highway rows; `buildStreets` writes the streets,
   * places, address shards and lines.bin of its major streets).
   */
  constructor(
    o: {
      work: string;
      keepStages?: boolean;
      dpMeters?: number;
      /** street-pass.ts `StreetPassOptions.junctions` (a street build only). */
      junctions?: "layered" | "noded";
    } & BucketOptions &
      (
        | { codes: "regional"; year: number; routing?: boolean; unclassifiedOverview?: boolean }
        | { codes?: "cfcc" | "mtfcc" | DrawOnlyCodes; year: DiscYear }
      ),
  ) {
    this.#year = o.codes === "regional" ? null : o.year;
    this.#codes = o.codes ?? "cfcc";
    this.#unclassifiedOverview = o.codes === "regional" && o.unclassifiedOverview === true;
    this.#routing = o.codes === "regional" ? o.routing === true : !isDrawOnly(this.#codes);
    this.#dpMeters = o.dpMeters ?? STREET_DP_METERS;
    this.#junctions = o.junctions ?? "layered";
    this.#work = o.work;
    this.#keepStages = o.keepStages ?? false;
    this.#o = { bucketDeg: o.bucketDeg, tileDeg: o.tileDeg };
    // Appends must start from nothing: clear what an earlier run left.
    for (const d of ["buckets", "address", "overview"]) {
      rmSync(join(o.work, d), { recursive: true, force: true });
      mkdirSync(join(o.work, d), { recursive: true });
    }
    this.#overview = new OverviewSpool(join(o.work, "overview"));
  }

  /** The drawn roads' bbox, degrees. */
  get bbox(): [number, number, number, number] {
    return this.#bbox;
  }

  /** The code system the build's chains carry (meta's `tiger.codes` when not "cfcc"). */
  get codes(): "cfcc" | "mtfcc" | "regional" | DrawOnlyCodes {
    return this.#codes;
  }

  /** Whether the disc carries routing data (every build but a DIME one). */
  get routing(): boolean {
    return this.#routing;
  }

  /** The street pass's Douglas–Peucker tolerance, meters. */
  get dpMeters(): number {
    return this.#dpMeters;
  }

  /** Counties added, as 5-digit FIPS. */
  get counties(): string[] {
    return [...this.#countyFips].sort();
  }

  /** A record-year county from its RT files: `assembleCounty`, then `addAssembled`. */
  addCounty(state: string, county: string, files: Partial<Record<RecordType, string>>): void {
    const year = this.#year;
    if (year === null) throw new Error("Regional editions use assembled geometry");
    if (year === 1980 || year === 1994)
      throw new Error(
        `addCounty reads TIGER record files; ${String(year)} is a draw-only build (use addAssembled)`,
      );
    if (isShpYear(year) || !(year in FAMILY))
      throw new Error(
        `addCounty reads record files; ${String(year)} is not a record year (use addAssembled)`,
      );
    const vintage = year as Vintage;
    const fips = state + county;
    if (this.#countyFips.includes(fips)) throw new Error(`county ${fips} added twice`);
    const a = this.clock.time("county assembly (parse + assemble + datum)", () =>
      assembleCounty(files, vintage, state, county, { unknownCfcc: this.#unknown }),
    );
    this.addAssembled(state, county, a);
  }

  /** Independently located towns, e.g. a regional disc's named point layer. */
  addLocalities(rows: Iterable<Locality>): void {
    for (const row of rows) this.#localities.push(row);
  }

  /** Remaps virtual batch sequence numbers back into unbounded batch flush order for draw-only overviews. */
  setOverviewBatchRank(rank: readonly number[], batchSize: number): void {
    this.#overviewRank = (seq) =>
      atIndex(rank, Math.floor(seq / batchSize)) * batchSize + (seq % batchSize);
  }

  /**
   * One assembled county (any order): its county pass appended to the
   * bucket files, and its places, counties, ZIPs, landmarks and
   * stats collected. Throws on a county added twice or a chain whose code is
   * not of the build's `codes`.
   */
  addAssembled(state: string, county: string, a: AssembledCounty, overviewBaseSeq?: number): void {
    const fips = state + county;
    if (this.#countyFips.includes(fips)) throw new Error(`county ${fips} added twice`);
    const mtfcc = this.#codes === "mtfcc";
    const dime = this.#codes === "dime";
    const expedia = this.#codes === "expedia";
    const ghp = this.#codes === "ghp";
    const regional = this.#codes === "regional";
    const drawOnly = !this.#routing;
    for (const c of a.chains) {
      const ok = regional
        ? isRoadDrawClass(c.cfcc) && (this.#routing || c.cls === null)
        : dime
          ? isDimeCode(c.cfcc)
          : expedia
            ? isExpediaCode(c.cfcc)
            : ghp
              ? isGhpCode(c.cfcc)
              : !isRoadDrawClass(c.cfcc) &&
                !isDimeCode(c.cfcc) &&
                !isExpediaCode(c.cfcc) &&
                !isGhpCode(c.cfcc) &&
                MTFCC_CODE.test(c.cfcc) === mtfcc;
      if (!ok)
        throw new Error(
          `county ${fips}: TLID ${String(c.tlid)} has code ${c.cfcc}, not ${regional ? "a regional draw class" : dime ? DIME_CODE : expedia ? "an Expedia code" : ghp ? "a GHP draw code" : mtfcc ? "an MTFCC" : "a CFCC"} (the build's codes)`,
        );
    }
    const p = this.clock.time("county pass (bucket filing)", () =>
      countyPass(a, state, county, this.#o),
    );
    // A draw-only build's streets selected for its overview.
    if (drawOnly)
      for (let ci = 0; ci < a.chains.length; ci++) {
        const c = atIndex(a.chains, ci);
        const cls = drawClass(null, c.cfcc);
        if (cls === "L" || (cls === "O" && !this.#unclassifiedOverview)) continue;
        const f = c.primary;
        this.#overview.add(
          // Unnamed: a line of its own.
          f ? `${state}|${c.cfcc}|${f.dirp}|${f.name}|${f.type}|${f.dirs}` : `#${String(c.tlid)}`,
          cls,
          c.pts,
          overviewBaseSeq === undefined ? undefined : overviewBaseSeq + ci,
        );
      }
    // The RT7 point landmarks, for places.json.gz.
    for (const l of a.landmarks)
      if (l.name && l.lon !== undefined && l.lat !== undefined)
        this.#landmarks.push({ name: l.name, lon: l.lon / 1e6, lat: l.lat / 1e6 });
    for (const [k, text] of p.buckets)
      this.#buckets.append(join(this.#work, "buckets", `${k}.ndjson`), text);
    if (p.bbox) {
      const b = this.#bbox;
      b[0] = Math.min(b[0], p.bbox[0]);
      b[1] = Math.min(b[1], p.bbox[1]);
      b[2] = Math.max(b[2], p.bbox[2]);
      b[3] = Math.max(b[3], p.bbox[3]);
    }
    this.addLocalities(a.localities);
    for (const [c, name] of Object.entries(a.counties))
      this.#counties[state + c] = countyDisplayName(name);
    // A ZIP's state is its side's; a ZIP filed in two states keeps the lower
    // code, so the result does not depend on the order counties arrive in.
    for (const c of a.chains)
      for (const r of c.ranges) {
        if (!r.zip) continue;
        const st = (r.side === "L" ? c.stateL : c.stateR) || state;
        const have = this.#zips[r.zip];
        if (regional && have !== undefined && have !== st) {
          const districts = this.#postcodeDistricts.get(r.zip) ?? new Set([have]);
          districts.add(st);
          this.#postcodeDistricts.set(r.zip, districts);
        }
        if (have === undefined || st < have) this.#zips[r.zip] = st;
      }
    const t = this.totals;
    const s = a.stats;
    t.chains += s.chains;
    t.roads += s.roads;
    t.routable += s.routable;
    t.a0xRouted += s.a0xRouted;
    t.skippedRanges += s.skippedRanges;
    t.excludedSides += s.excludedSides;
    addCounts(t.byCfcc, s.byCfcc);
    addCounts(t.unparsedRouteLike, s.unparsedRouteLike);
    addCounts(t.undocumentedFlags, s.undocumentedFlags);
    addCounts(t.unnamedCodes, s.unnamedCodes, `${fips} `);
    addCounts(t.nameConflicts, s.nameConflicts);
    addCounts(t.quirks, s.quirks, `${fips} `);
    this.#countyFips.push(fips);
    memWorst("county pass", () => `county ${fips} (${String(a.chains.length)} chains)`);
    if (this.#countyFips.length % 25 === 0) collectGarbage();
    if (this.#countyFips.length % 250 === 0)
      memProbe(
        `county pass: ${String(this.#countyFips.length)} counties, ${String(this.#localities.length)} localities, ${String(this.#landmarks.length)} landmarks`,
      );
    else sampleRss();
  }

  /**
   * After every county: every CFCC no edition documents (code → chains).
   * Those chains were left out (neither drawn nor routed, no class guessed);
   * the caller lists them and records them in `<iso>.json`. (2000 files one
   * unnamed P83 chain, in MO 29175; there is no A83.)
   */
  endCounties(): Record<string, number> {
    this.#overview.flush();
    collectGarbage();
    memWorstReport("county pass");
    memProbe("county pass done");
    return Object.fromEntries(Object.entries(this.#unknown).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  }

  /**
   * A street-format disc's files under `disc` (the ISO's tree): streets.bin,
   * routing/graph.bin (ATG3), routing/lines.bin, address/<ss>.bin (ATA3) for
   * each of `states` (an empty, valid shard where no side has a range; a
   * side in a state the disc does not cover is counted in `addressDropped`),
   * places.json.gz with the landmarks and find/highways.json.gz. Address
   * entries are counted in ranges.
   */
  buildStreets(
    disc: string,
    states: string[],
    log: (msg: string) => void = () => {},
    keepTlids = false,
  ): StreetResult {
    const routing = this.#routing;
    for (const d of routing ? ["routing", "find", "address"] : ["find", "address"])
      mkdirSync(join(disc, d), { recursive: true });
    const writer = new StreetsWriter(join(this.#work, "streets-spool.bin"));
    const spool = routing ? new GraphSpool(join(this.#work, "graph-lines.bin"), streetCm) : null;
    const addrDir = join(this.#work, "address");
    rmSync(addrDir, { recursive: true, force: true });
    mkdirSync(addrDir, { recursive: true });
    const addrLedger = new AppendLedger();
    const pending = new Map<string, string[]>();
    let held = 0;
    const flush = (): void => {
      for (const [st, lines] of pending)
        addrLedger.append(join(addrDir, `${st}.ndjson`), lines.join("\n") + "\n");
      pending.clear();
      held = 0;
    };
    const classes = new Map<string, number>();
    const pass = this.clock.time("street passes (merge + layer + home tiles)", () =>
      runStreetBuckets(
        fileBuckets(join(this.#work, "buckets"), this.#buckets),
        { ...this.#o, classes, dpMeters: this.#dpMeters, junctions: this.#junctions, keepTlids },
        {
          tile: (index, tx, ty, block, chains, reachE, reachN) => {
            writer.tile(index, tx, ty, block, chains, reachE, reachN);
          },
          names: (bx, by, block) => {
            writer.names(bx, by, block);
          },
          visitor: (k, id) => {
            writer.visitor(k, id);
          },
          graphChain: (c) => {
            if (!spool)
              throw new Error(`TLID ${String(c.tlid)}: a graph chain on a disc with no routing`);
            spool.add(c);
          },
          posting: (st, p) => {
            const list = pending.get(st);
            if (list) list.push(JSON.stringify(p));
            else pending.set(st, [JSON.stringify(p)]);
            if (++held >= 50_000) flush();
          },
        },
      ),
    );
    flush();
    collectGarbage();
    memProbe(`street pass done: graph spool ${String(spool?.count ?? 0)} chains`);
    this.#drop(join(this.#work, "buckets"));
    log(
      `street pass: ${String(pass.tiles)} tiles, ${String(pass.chains)} chains (${String(pass.drawnOnly)} drawn only), ${String(pass.nudges)} nudges, ${String(pass.visitors)} visitors, ${String(pass.interiorNodePoints)} interior node points; rss ${String(Math.round(sampleRss() / 1048576))} MB`,
    );
    const streets = this.clock.time("streets.bin encode", () =>
      writer.finish(join(disc, "streets.bin"), deflateRaw9),
    );
    this.#drop(join(this.#work, "streets-spool.bin"));
    collectGarbage();
    memProbe("streets.bin written");

    // The graph, its lines and Find; the built graph never leaves this block.
    // A disc with no routing writes Find's places and no highway rows.
    const g = ((): {
      stats: GraphBuildStats | null;
      graph: number;
      lines: number;
      places: number;
      highways: number;
      highwayRows: number;
    } => {
      if (!spool) {
        const places = this.clock.time("places + highways", () =>
          gzip(
            utf8.encode(
              JSON.stringify({
                ...placesFile(this.#localities, this.#counties, this.#zips, this.#landmarks),
                ...(this.#postcodeDistricts.size
                  ? {
                      postcodeDistricts: Object.fromEntries(
                        [...this.#postcodeDistricts].map(([k, v]) => [k, [...v].sort()]),
                      ),
                    }
                  : {}),
              }),
            ),
          ),
        );
        writeFileSync(join(disc, "places.json.gz"), places);
        const highways = gzip(utf8.encode("[]"));
        writeFileSync(join(disc, "find", "highways.json.gz"), highways);
        // The overview (z4–z9) stitches the selected streets into lines.
        const segCount = this.#overview.count;
        const overview = this.clock.time("lines encode", () => {
          const out = this.#overview.stitchAll(this.#overviewRank);
          this.#drop(join(this.#work, "overview"));
          return out;
        });
        mkdirSync(join(disc, "routing"), { recursive: true });
        const linesBin = this.clock.time("lines encode", () =>
          encodeLineSet(
            overview.length,
            (e) => atIndex(overview, e).line.cls,
            (e) => atIndex(overview, e).line.pts,
            deflateRaw9,
          ),
        );
        writeFileSync(join(disc, "routing", "lines.bin"), linesBin);
        log(`overview: ${String(segCount)} street segments in ${String(overview.length)} lines`);
        return {
          stats: null,
          graph: 0,
          lines: linesBin.length,
          places: places.length,
          highways: highways.length,
          highwayRows: 0,
        };
      }
      const src = spool.source();
      memProbe("graph source sorted");
      let built: ReturnType<typeof buildGraphFrom>;
      try {
        built = this.clock.time("graph build", () =>
          buildGraphFrom(src, { collect: () => collectGarbageIfGrown() }),
        );
      } finally {
        src.close();
      }
      this.#drop(join(this.#work, "graph-lines.bin"));
      // Each graph step's garbage goes before the next step makes its own
      // (Bun collects lazily; the national 1992 graph steps peaked together).
      collectGarbage();
      memProbe("graph built");
      const graph = { ...built.graph, memberReversed: built.memberReversed };
      // graph3 keeps edges in index order (never swapped), so edge e's line
      // here is edge e's in graph.bin.
      const line = geomLines(built.graph, built.geom);
      const graphBin = this.clock.time("graph encode", () => encodeGraph3(graph, deflateRaw9));
      writeFileSync(join(disc, "routing", "graph.bin"), graphBin);
      collectGarbage();
      memProbe("graph.bin encoded");
      const linesBin = this.clock.time("lines encode", () => encodeLines(graph, line, deflateRaw9));
      writeFileSync(join(disc, "routing", "lines.bin"), linesBin);
      collectGarbage();
      memProbe("lines.bin encoded");
      log(
        `graph: ${String(built.stats.nodes)} nodes, ${String(built.stats.edges)} edges from ${String(built.stats.chains)} chains; rss ${String(Math.round(sampleRss() / 1048576))} MB`,
      );
      const places = this.clock.time("places + highways", () =>
        gzip(
          utf8.encode(
            JSON.stringify(
              placesFile(this.#localities, this.#counties, this.#zips, this.#landmarks),
            ),
          ),
        ),
      );
      writeFileSync(join(disc, "places.json.gz"), places);
      const rows = this.clock.time("places + highways", () => highwayRows(graph, line));
      const highways = this.clock.time("places + highways", () =>
        gzip(utf8.encode(JSON.stringify(rows))),
      );
      writeFileSync(join(disc, "find", "highways.json.gz"), highways);
      memProbe("places + highways written");
      return {
        stats: built.stats,
        graph: graphBin.length,
        lines: linesBin.length,
        places: places.length,
        highways: highways.length,
        highwayRows: rows.length,
      };
    })();
    collectGarbage();
    memProbe("graph released");

    // Address shards, one state at a time. The builder sorts its postings,
    // so the order they were filed in (which follows the processing bucket
    // size) never reaches the bytes.
    const ranges = (p: AddressPosting): number => p.L.length + p.R.length;
    const filed = readdirSync(addrDir)
      .filter((f) => f.endsWith(".ndjson"))
      .map((f) => f.slice(0, -".ndjson".length))
      .sort();
    const addressStates = [...new Set(states)].sort();
    const addressDropped: Record<string, number> = {};
    for (const st of filed)
      if (!states.includes(st))
        addrLedger.forEachLine(join(addrDir, `${st}.ndjson`), (l) => {
          addressDropped[st] = (addressDropped[st] ?? 0) + ranges(JSON.parse(l) as AddressPosting);
        });
    const addressEntries: Record<string, number> = {};
    let address = 0;
    const emptyShard = new AddressShard3Builder().finish(deflateRaw9);
    for (const st of addressStates) {
      const path = join(addrDir, `${st}.ndjson`);
      if (!addrLedger.appended(path)) {
        addressEntries[st] = 0;
        writeFileSync(join(disc, "address", st + ".bin"), emptyShard);
        address += emptyShard.length;
        continue;
      }
      const shard = this.clock.time("address shards", () => {
        const builder = new AddressShard3Builder();
        addrLedger.forEachLine(path, (l) => {
          builder.add(JSON.parse(l) as AddressPosting);
        });
        addressEntries[st] = builder.count;
        sampleRss();
        memProbe(`address ${st}: ${String(builder.count)} ranges read`);
        return builder.finish(deflateRaw9);
      });
      memProbe(`address ${st}: shard ${String(shard.length)} bytes`);
      writeFileSync(join(disc, "address", `${st}.bin`), shard);
      address += shard.length;
      collectGarbage();
    }
    this.#drop(addrDir);

    return {
      parts: {
        streets: streets.bytes,
        streetsNames: streets.namesBytes,
        graph: g.graph,
        lines: g.lines,
        address,
        places: g.places,
        highways: g.highways,
      },
      pass,
      graph: g.stats,
      addressStates,
      addressEntries,
      addressDropped,
      highways: g.highwayRows,
      classes: streetClasses(classes),
    };
  }

  /** Removes a stage's file or directory once read, unless stages are kept. */
  #drop(path: string): void {
    if (!this.#keepStages) rmSync(path, { recursive: true, force: true });
  }

  /** Removes the work directory's intermediate files. */
  clean(): void {
    rmSync(this.#work, { recursive: true, force: true });
  }
}

/** meta.json of a street-format TIGER (or draw-only 1980 DIME, 1994 GHP) disc. */
export function discMeta(o: {
  format: "street";
  year: number;
  volumeLabel: string;
  bbox: [number, number, number, number];
  builtFrom: string;
  states: string[];
  classes: StreetClass[];
  datum?: "NAD83" | "WGS84" | "Unverified";
  /** Written as `tiger.codes` only when given (an MTFCC or DIME disc); absent means CFCC. */
  codes?: "mtfcc" | "regional" | DrawOnlyCodes;
  /**
   * False for a disc with no routing (the 1980 DIME disc): no top-level
   * `routing` and no `graph` path (its lines.bin is the overview alone).
   */
  routing?: boolean;
}): Record<string, unknown> {
  const routing = o.routing !== false;
  return {
    version: 1,
    volumeLabel: o.volumeLabel,
    format: "street",
    bbox: o.bbox,
    builtFrom: o.builtFrom,
    ...(routing ? { routing: 1 } : {}),
    datum: o.datum ?? (o.codes === "regional" ? "WGS84" : "NAD83"),
    tiger: {
      year: o.year,
      tileDeg: STREET_TILE_MICRO / 1e6,
      bucketDeg: (BUCKET_TILES * STREET_TILE_MICRO) / 1e6,
      q: STREET_Q,
      streets: DISC_PATHS.streets,
      ...(routing ? { graph: DISC_PATHS.graph } : {}),
      lines: DISC_PATHS.lines,
      places: DISC_PATHS.places,
      highways: DISC_PATHS.highways,
      address: DISC_PATHS.address,
      states: [...o.states].sort(),
      classes: o.classes,
      ...(o.codes === undefined ? {} : { codes: o.codes }),
    },
  };
}
