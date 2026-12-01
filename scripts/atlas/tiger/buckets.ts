// scripts/atlas/tiger/buckets.ts
// The TIGER disc build in bounded memory: counties are read one at a time
// and their road chains filed into coarse buckets on disk, then each bucket
// is merged and layered on its own by the street pass (street-pass.ts
// `runStreetBuckets`).
//
// - The county pass (`countyPass`) turns one assembled county into its
//   chains by bucket — a chain in every bucket its bbox touches, drawn-only
//   chains included.
// - A bucket holds every copy of every chain whose bbox touches it, from any
//   county or state: copies of one chain have one line, so they land in the
//   same buckets, and `mergeCopies` merges them by TLID (`mergeDuplicate`,
//   copies in county order, so the result does not depend on the order the
//   counties were read in).
// - A chain's address entries (`addressEntries`) come from the merged chain,
//   so a copy another county filed in the other direction (sides and range
//   ends reversed) gives no mirrored entry.

import { atIndex, must } from "../../../apps/atlas/must.ts";
import { tileKey, tileOfMicro, type AddressEntry } from "../../../apps/atlas/tiger/format.ts";
import { isRoadDrawClass } from "../../../apps/atlas/tiger/classes.ts";
import { streetParts } from "../../../apps/atlas/tiger/names.ts";
import { topoInput, type TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import {
  classDisagreeQuirk,
  mergeDuplicate,
  sameClassCode,
  type assembleCounty,
  type MergeContext,
  type MergeResolution,
  type TigerChain,
} from "./county.ts";
import { STATE_NAMES } from "./states.ts";

/**
 * Bucket size, degrees: 0.5°, ten 0.05° tiles a side. Measured on the
 * national 2006 bucket files (Task 18, the bucket pass replayed alone): 1°
 * buckets peaked at 2.44 GB resident, 0.5° at 1.32 GB, in the same time
 * (440 s / 453 s) with the same chains; inside a whole build the 1° pass
 * reached 3.36 GB.
 */
export const BUCKET_DEG = 0.5;

export interface BucketOptions {
  bucketDeg: number;
  tileDeg: number;
}

/** A chain's µdeg bbox: [west, south, east, north]. */
export function bboxMicro(pts: [number, number][]): [number, number, number, number] {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [x, y] of pts) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

/** The bucket holding a µdeg point (a point on a west or south edge is in that bucket). */
export function pointBucket(p: [number, number], deg: number): string {
  const [x, y] = tileOfMicro(p[0], p[1], deg);
  return tileKey(x, y);
}

/** Every bucket a chain's bbox touches, in (x, y) order. */
export function bucketKeys(pts: [number, number][], deg: number): string[] {
  const [w, s, e, n] = bboxMicro(pts);
  const [x0, y0] = tileOfMicro(w, s, deg);
  const [x1, y1] = tileOfMicro(e, n, deg);
  const out: string[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(tileKey(x, y));
  return out;
}

function checkSizes(o: BucketOptions): void {
  const b = Math.round(o.bucketDeg * 1e6);
  const t = Math.round(o.tileDeg * 1e6);
  if (t <= 0 || b % t !== 0)
    throw new Error(
      `bucket size ${String(o.bucketDeg)}° is not a multiple of tile size ${String(o.tileDeg)}°`,
    );
}

/**
 * One copy of a road chain as a county filed it: `county` is the 5-digit
 * FIPS. A drawn-only chain (`cls === null`) carries no names, sides or
 * ranges; the street pass draws it.
 */
export interface BucketRecord {
  county: string;
  chain: TigerChain;
}

/** One county's share of the build, as text to append. */
export interface CountyPass {
  /** Bucket key → `BucketRecord` lines. */
  buckets: Map<string, string>;
  /** Degrees, over the drawn roads; null for a county with none. */
  bbox: [number, number, number, number] | null;
}

type Assembled = ReturnType<typeof assembleCounty>;

export function countyPass(
  a: Assembled,
  state: string,
  county: string,
  o: BucketOptions,
): CountyPass {
  checkSizes(o);
  const fips = state + county;
  const bbox: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  const buckets = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, line: string): void => {
    const list = m.get(k);
    if (list) list.push(line);
    else m.set(k, [line]);
  };
  for (const c of a.chains) {
    const [w, s, e, n] = bboxMicro(c.pts);
    bbox[0] = Math.min(bbox[0], w / 1e6);
    bbox[1] = Math.min(bbox[1], s / 1e6);
    bbox[2] = Math.max(bbox[2], e / 1e6);
    bbox[3] = Math.max(bbox[3], n / 1e6);
    // A drawn-only chain is filed with its class and no names, sides or
    // ranges: the street store draws it and nothing reads more of it
    // (unless it is `addressed`: a DIME street keeps both).
    const filed: TigerChain =
      c.cls === null && !c.addressed
        ? { ...c, primary: null, alts: [], stateL: "", stateR: "", ranges: [], skippedRanges: 0 }
        : c;
    const line = JSON.stringify({ county: fips, chain: filed } satisfies BucketRecord);
    for (const k of bucketKeys(c.pts, o.bucketDeg)) push(buckets, k, line);
  }
  const text = (lines: string[]): string => (lines.length ? lines.join("\n") + "\n" : "");
  return {
    buckets: new Map([...buckets].map(([k, v]) => [k, text(v)])),
    bbox: a.chains.length ? bbox : null,
  };
}

/**
 * A routable (or `addressed`) chain's address entries: one per kept range side and per name
 * the chain is filed under — the primary and every alternate ("Boston Post
 * Rd" and "United States Highway 1"; a chain with only alternates still gets
 * entries) — each name by its street parts, names that fold alike once.
 * Filed in the shard of that side's state (the county's when the side names
 * none). `tile` is the tile of the chain's bbox's south-west corner, so both
 * directions of a chain agree.
 */
export function addressEntries(
  c: TigerChain,
  countyState: string,
  tileDeg: number,
): { state: string; entry: AddressEntry }[] {
  if (c.cls === null && !c.addressed) return [];
  const names: ReturnType<typeof streetParts>[] = [];
  const seen = new Set<string>();
  for (const f of c.primary ? [c.primary, ...c.alts] : c.alts) {
    // Regional decoders supply the whole name. A word like "Sur" can be part of it.
    const p = isRoadDrawClass(c.cfcc)
      ? { dirp: "", core: f.name.toUpperCase(), type: "", dirs: "" }
      : streetParts(f);
    const key = `${p.dirp}|${p.core}|${p.type}|${p.dirs}`;
    if (!p.core || seen.has(key)) continue;
    seen.add(key);
    names.push(p);
  }
  const [w, s] = bboxMicro(c.pts);
  const tile = tileOfMicro(w, s, tileDeg);
  return c.ranges.flatMap((r) =>
    names.map((p) => ({
      state: (r.side === "L" ? c.stateL : c.stateR) || countyState,
      entry: {
        core: p.core,
        dirp: p.dirp,
        type: p.type,
        dirs: p.dirs,
        side: r.side,
        from: r.from,
        to: r.to,
        imputed: r.imputed,
        zip: r.zip,
        place: r.place,
        cousub: r.cousub,
        tlid: c.tlid,
        tile,
      },
    })),
  );
}

/** Every copy merged by TLID (copies in county order), sorted by TLID. */
export function mergeRecords(records: BucketRecord[]): TigerChain[] {
  return mergeCopies(records).map((r) => r.chain);
}

/**
 * What merging a bucket found: copies of one chain that disagree (each kept
 * as its first county's copy so the pass can go on, and the build fails
 * once, listing them all), and merges of a provisional (P) with a confirmed
 * (A) code (`sameClassCode`).
 */
export interface MergeIssues {
  conflicts: Set<string>;
  /** Disagreements `mergeDuplicate` resolved, by kind: TLIDs. */
  resolved: Map<MergeResolution, Set<number>>;
  /** TLIDs (a chain spanning buckets is met in each). */
  provisional: Set<number>;
  /** Class disagreements resolved (`classDisagreeQuirk` key): TLIDs. */
  classes: Map<string, Set<number>>;
}

/**
 * `mergeRecords`, each merged chain with the first county that filed it.
 * Without `issues` a disagreement throws; with it, it is recorded there.
 */
export function mergeCopies(records: BucketRecord[], issues?: MergeIssues): BucketRecord[] {
  const byTlid = new Map<number, BucketRecord[]>();
  for (const r of records) {
    const list = byTlid.get(r.chain.tlid);
    if (list) list.push(r);
    else byTlid.set(r.chain.tlid, [r]);
  }
  const out: BucketRecord[] = [];
  for (const tlid of [...byTlid.keys()].sort((a, b) => a - b)) {
    const copies = must(byTlid.get(tlid), "byTlid.get(tlid)").sort((a, b) =>
      a.county < b.county ? -1 : 1,
    );
    let chain: TigerChain;
    try {
      for (let i = 1; i < copies.length; i++)
        if (atIndex(copies, i).county === atIndex(copies, i - 1).county)
          throw new Error(
            `TLID ${String(tlid)}: filed twice by county ${atIndex(copies, i).county}`,
          );
      const ctx = (r: BucketRecord): MergeContext | undefined =>
        issues && {
          counties: [atIndex(copies, 0).county, r.county],
          resolved: (kind) => {
            const set = issues.resolved.get(kind);
            if (set) set.add(tlid);
            else issues.resolved.set(kind, new Set([tlid]));
          },
          classDisagree: (kept, dropped) => {
            const key = classDisagreeQuirk(kept, dropped);
            const set = issues.classes.get(key);
            if (set) set.add(tlid);
            else issues.classes.set(key, new Set([tlid]));
          },
        };
      chain = copies
        .slice(1)
        .reduce((m, r) => mergeDuplicate(m, r.chain, ctx(r)), atIndex(copies, 0).chain);
    } catch (e) {
      if (!issues) throw e;
      issues.conflicts.add(
        `${(e as Error).message} (counties ${copies.map((r) => r.county).join(", ")})`,
      );
      chain = atIndex(copies, 0).chain;
    }
    // P/A only: a class disagreement is counted in `classes`.
    if (
      issues &&
      new Set(copies.map((r) => r.chain.cfcc)).size > 1 &&
      copies.every((r) => sameClassCode(r.chain.cfcc, atIndex(copies, 0).chain.cfcc))
    )
      issues.provisional.add(tlid);
    out.push({ county: atIndex(copies, 0).county, chain });
  }
  return out;
}

/** A merged routable chain as topology takes it; `road.state` when both sides are one state. */
export function topoOf(c: TigerChain): Omit<TopoChain, "ends"> {
  if (c.cls === null) throw new Error(`TLID ${String(c.tlid)}: not routable`);
  const state = c.stateL !== "" && c.stateL === c.stateR ? STATE_NAMES[c.stateL] : undefined;
  return topoInput({ ...c, cls: c.cls }, state);
}

export interface BucketSource {
  /** Every bucket with a chain. */
  keys: () => string[];
  read: (key: string) => BucketRecord[];
}

/**
 * Bucket text (`CountyPass.buckets` lines), parsed. A line that does not
 * parse fails naming `where` (the bucket), its line number and its offset.
 */
export function parseRecords(text: string, where = "bucket"): BucketRecord[] {
  const out: BucketRecord[] = [];
  let at = 0;
  let n = 0;
  for (const line of text.split("\n")) {
    n++;
    if (line)
      try {
        out.push(JSON.parse(line) as BucketRecord);
      } catch (e) {
        throw new Error(
          `${where} line ${String(n)} (character ${String(at)}): ${e instanceof Error ? e.message : String(e)}`,
          { cause: e },
        );
      }
    at += line.length + 1;
  }
  return out;
}

/**
 * Buckets held in memory, from county passes (tests). `all` is every
 * routable record once (the legacy build's input; drawn-only records are
 * read through `read`).
 */
export function memoryBuckets(passes: CountyPass[]): BucketSource & { all(): BucketRecord[] } {
  const keys = [...new Set(passes.flatMap((p) => [...p.buckets.keys()]))];
  const read = (k: string): BucketRecord[] =>
    passes.flatMap((p) => parseRecords(p.buckets.get(k) ?? ""));
  return {
    keys: () => keys,
    read,
    all: () => {
      const seen = new Set<string>();
      return keys.flatMap((k) =>
        read(k).filter((r) => {
          if (r.chain.cls === null) return false;
          const id = `${r.county}:${String(r.chain.tlid)}`;
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        }),
      );
    },
  };
}
