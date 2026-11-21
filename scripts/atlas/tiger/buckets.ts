// scripts/atlas/tiger/buckets.ts
// The TIGER disc build in bounded memory: counties are read one at a time
// and their routable chains filed into coarse buckets on disk, then each
// bucket is merged, layered and cut into local tiles on its own.
//
// - The county pass (`countyPass`) turns one assembled county into its
//   drawing NDJSON (tippecanoe's input: every road chain with its draw class,
//   RT7 point landmarks as places) and its routable chains by bucket — a
//   chain in every bucket its bbox touches. Drawn-only chains are filed too
//   (for the street pass, street-pass.ts); `runBuckets` skips them.
// - A bucket (`runBuckets`) holds every copy of every chain whose bbox
//   touches it, from any county or state: copies of one chain have one line,
//   so they land in the same buckets, and `mergeRecords` merges them by TLID
//   (`mergeDuplicate`, copies in county order, so the result does not depend
//   on the order the counties were read in).
// - Layers. `layerChains` needs every chain at a node; a bucket has every
//   chain at each node inside it (a chain ending there touches it), so an
//   end's layer is right in the bucket that holds the end's point
//   (`pointBucket`). A chain that spans buckets gets each end's layer from
//   that end's bucket: a first pass over the buckets records them (the
//   seams), and the second uses them.
// - A tile lies inside one bucket (the bucket size is a multiple of the tile
//   size), and every chain touching the tile is in that bucket, so the
//   bucket emits its own tiles complete. A graph chain, and a chain's address
//   entries, are emitted once, by the bucket holding its start: the entries
//   come from the merged chain, so a copy another county filed in the other
//   direction (sides and range ends reversed) gives no mirrored entry.
// Chains are handled in TLID order throughout, so tiles and the graph come
// out exactly as from the whole set sorted by TLID (buckets.test.ts).

import { atIndex, must } from "../../../apps/atlas/must.ts";
import { drawClass, inGraphChain } from "../../../apps/atlas/tiger/classes.ts";
import { tileKey, tileOfMicro, type AddressEntry } from "../../../apps/atlas/tiger/format.ts";
import { streetParts } from "../../../apps/atlas/tiger/names.ts";
import { layerChains, topoInput, type TopoChain } from "../../../apps/atlas/tiger/topology.ts";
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

function parseKey(k: string): [number, number] {
  return k.split(",").map(Number) as [number, number];
}

/** The bucket a tile lies in. */
function tileBucket(tx: number, ty: number, o: BucketOptions): string {
  const step = Math.round(o.tileDeg * 1e6);
  return pointBucket([tx * step, ty * step], o.bucketDeg);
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
 * ranges; `runBuckets` skips it, the street pass draws it.
 */
export interface BucketRecord {
  county: string;
  chain: TigerChain;
}

/** One county's share of the build, as text to append. */
export interface CountyPass {
  /** tippecanoe "roads" layer: one GeoJSON Feature a line, `{ cls }`. */
  roads: string;
  /** tippecanoe "places" layer: RT7 point landmarks, `{ name, cls: "place" }`. */
  places: string;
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
  const roads: string[] = [];
  const bbox: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  const buckets = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, line: string): void => {
    const list = m.get(k);
    if (list) list.push(line);
    else m.set(k, [line]);
  };
  for (const c of a.chains) {
    const coordinates = c.pts.map(([x, y]) => [x / 1e6, y / 1e6]);
    const [w, s, e, n] = bboxMicro(c.pts);
    bbox[0] = Math.min(bbox[0], w / 1e6);
    bbox[1] = Math.min(bbox[1], s / 1e6);
    bbox[2] = Math.max(bbox[2], e / 1e6);
    bbox[3] = Math.max(bbox[3], n / 1e6);
    roads.push(
      JSON.stringify({
        type: "Feature",
        properties: { cls: drawClass(c.cls, c.cfcc) },
        geometry: { type: "LineString", coordinates },
      }),
    );
    // A drawn-only chain is filed with its class and no names, sides or
    // ranges: the street store draws it and nothing reads more of it.
    const filed: TigerChain =
      c.cls === null
        ? { ...c, primary: null, alts: [], stateL: "", stateR: "", ranges: [], skippedRanges: 0 }
        : c;
    const line = JSON.stringify({ county: fips, chain: filed } satisfies BucketRecord);
    for (const k of bucketKeys(c.pts, o.bucketDeg)) push(buckets, k, line);
  }
  const places: string[] = [];
  for (const l of a.landmarks) {
    if (!l.name || l.lon === undefined || l.lat === undefined) continue;
    places.push(
      JSON.stringify({
        type: "Feature",
        properties: { name: l.name, cls: "place" },
        geometry: { type: "Point", coordinates: [l.lon / 1e6, l.lat / 1e6] },
      }),
    );
  }
  const text = (lines: string[]): string => (lines.length ? lines.join("\n") + "\n" : "");
  return {
    roads: text(roads),
    places: text(places),
    buckets: new Map([...buckets].map(([k, v]) => [k, text(v)])),
    bbox: a.chains.length ? bbox : null,
  };
}

/**
 * A routable chain's address entries: one per kept range side and per name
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
  if (c.cls === null) return [];
  const names: ReturnType<typeof streetParts>[] = [];
  const seen = new Set<string>();
  for (const f of c.primary ? [c.primary, ...c.alts] : c.alts) {
    const p = streetParts(f);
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

export interface BucketSink {
  /** A tile's chains, in TLID order; tiles in (x, y) order within a bucket. */
  tile(tx: number, ty: number, chains: TopoChain[]): void;
  /** A graph chain (`inGraphChain`), once, in TLID order within a bucket. */
  graphChain(c: TopoChain): void;
  /** One address entry of a merged chain (`addressEntries`), for state `state`'s shard. */
  address(state: string, entry: AddressEntry): void;
}

export interface BucketStats {
  buckets: number;
  /** Distinct routable chains. */
  chains: number;
  /** Copies merged into another of the same TLID. */
  duplicates: number;
  /** Chains whose bbox spans buckets. */
  spanning: number;
  /** Chains merged from a provisional (P) and a confirmed (A) copy. */
  provisionalMerged: number;
  /** Chains whose copies disagreed and were resolved (`mergeDuplicate`), by kind. */
  mergeResolved: Partial<Record<MergeResolution, number>>;
  /** Chains whose copies' classes disagreed, by `classDisagreeQuirk` key (the build's quirks). */
  classDisagree: Record<string, number>;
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

export function runBuckets(src: BucketSource, o: BucketOptions, sink: BucketSink): BucketStats {
  checkSizes(o);
  const keys = [...src.keys()].sort((a, b) => {
    const [ax, ay] = parseKey(a);
    const [bx, by] = parseKey(b);
    return ax - bx || ay - by;
  });
  let duplicates = 0;
  let chains = 0;
  // Buckets with a routable chain (a bucket of drawn-only chains is not the legacy pass's).
  let filled = 0;
  const issues: MergeIssues = {
    conflicts: new Set(),
    resolved: new Map(),
    provisional: new Set(),
    classes: new Map(),
  };
  const layer = (k: string, count: boolean): { merged: BucketRecord[]; layered: TopoChain[] } => {
    // Drawn-only records are the street pass's: the legacy outputs never saw them.
    const records = src.read(k).filter((r) => r.chain.cls !== null);
    // Pass 1 sees the same copies as pass 2: record its issues only once.
    // (Pass 1 still finishes, keeping a disagreeing chain's first copy.)
    const merged = mergeCopies(
      records,
      count
        ? issues
        : { conflicts: new Set(), resolved: new Map(), provisional: new Set(), classes: new Map() },
    );
    if (count) {
      if (records.length > 0) filled++;
      duplicates += records.length - merged.length;
      for (const r of merged) if (pointBucket(atIndex(r.chain.pts, 0), o.bucketDeg) === k) chains++;
    }
    return { merged, layered: layerChains(merged.map((r) => topoOf(r.chain))) };
  };
  const spans = (c: TopoChain): boolean => bucketKeys(c.pts, o.bucketDeg).length > 1;
  const endPoint = (c: TopoChain, e: 0 | 1): [number, number] =>
    e === 0 ? atIndex(c.pts, 0) : atIndex(c.pts, c.pts.length - 1);

  // Pass 1: each spanning chain's end layers, from the buckets holding its ends.
  const seams = new Map<number, [number, number]>();
  for (const k of keys)
    for (const c of layer(k, false).layered) {
      if (!spans(c)) continue;
      let s = seams.get(c.tlid);
      if (!s) seams.set(c.tlid, (s = [-1, -1]));
      for (const e of [0, 1] as const)
        if (pointBucket(endPoint(c, e), o.bucketDeg) === k) s[e] = c.ends[e];
    }

  // Pass 2: tiles and graph chains, with the seams' layers.
  for (const k of keys) {
    const { merged, layered: raw } = layer(k, true);
    const layered = raw.map((c) => {
      const s = seams.get(c.tlid);
      if (!s) return c;
      if (s[0] < 0 || s[1] < 0)
        throw new Error(`TLID ${String(c.tlid)}: an end's bucket did not layer it`);
      return { ...c, ends: [s[0] as 0 | 1, s[1] as 0 | 1] as [0 | 1, 0 | 1] };
    });
    const tiles = new Map<string, TopoChain[]>();
    for (const c of layered) {
      const [w, s, e, n] = bboxMicro(c.pts);
      const [x0, y0] = tileOfMicro(w, s, o.tileDeg);
      const [x1, y1] = tileOfMicro(e, n, o.tileDeg);
      for (let tx = x0; tx <= x1; tx++)
        for (let ty = y0; ty <= y1; ty++) {
          if (tileBucket(tx, ty, o) !== k) continue;
          const tk = tileKey(tx, ty);
          const list = tiles.get(tk);
          if (list) list.push(c);
          else tiles.set(tk, [c]);
        }
    }
    const order = [...tiles.keys()].map(parseKey).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [tx, ty] of order)
      sink.tile(tx, ty, must(tiles.get(tileKey(tx, ty)), "tiles.get(tileKey(tx, ty))"));
    for (const c of layered)
      if (pointBucket(atIndex(c.pts, 0), o.bucketDeg) === k && inGraphChain(c)) sink.graphChain(c);
    for (const r of merged)
      if (pointBucket(atIndex(r.chain.pts, 0), o.bucketDeg) === k)
        for (const { state, entry } of addressEntries(r.chain, r.county.slice(0, 2), o.tileDeg))
          sink.address(state, entry);
  }
  if (issues.conflicts.size > 0)
    throw new Error(
      `${String(issues.conflicts.size)} chains' copies disagree:\n  ${[...issues.conflicts].sort().join("\n  ")}`,
    );
  return {
    buckets: filled,
    chains,
    duplicates,
    spanning: seams.size,
    provisionalMerged: issues.provisional.size,
    mergeResolved: Object.fromEntries([...issues.resolved].map(([k, v]) => [k, v.size])),
    classDisagree: Object.fromEntries([...issues.classes].map(([k, v]) => [k, v.size])),
  };
}
