// scripts/atlas/tiger/street-pass.ts
// The street build's bucket pass: every road chain (drawn-only ones too) gets
// one home tile, a chain id and its final points, and each output — the
// streets.bin tiles and names, the graph chains, the address postings and
// the visitors — is cut from that one home.
//
// - Pass 1, per bucket (buckets.ts files every copy of a chain in every
//   bucket its bbox touches): merge, layer the routable chains, record the
//   seams (a spanning chain's end layers, from the buckets holding its ends),
//   and plan the nudges (quantize.ts `planNudges`) over the ends whose exact
//   point lies in this bucket. Every chain end at a point is filed in the
//   point's bucket, and a nudge never leaves its tile (plan ruling 5), so
//   these per-bucket calls give exactly what one call over the whole build
//   would. Each chain's home tile (the final bbox's south-west tile) is
//   recorded by the bucket holding that tile; it does not depend on nudges,
//   since a moved end stays in its tile.
// - Between passes: the tiles (every home tile, and every tile a long chain
//   visits) are sorted by `hilbertIndex`, giving each its directory index;
//   class keys met are given indices in sorted order.
// - Pass 2, per bucket: final points with every nudge; each home tile's
//   chains in `orderTileChains` order give the chain ids and the geometry
//   block; graph chains, address postings and visitors are emitted by the
//   bucket holding the chain's home tile. Names blocks are per 0.5° file
//   bucket (`BUCKET_TILES` tiles), whatever the processing bucket size.
//
// Deterministic: the same counties give the same sink calls, in any order
// and at any processing bucket size that nests with the file's 0.5° bucket.

import { deflateRawSync } from "node:zlib";
import { atIndex, must } from "../../../apps/atlas/must.ts";
import { inGraphChain, type TigerClass } from "../../../apps/atlas/tiger/classes.ts";
import { chainId, hilbertIndex, type Deflate } from "../../../apps/atlas/tiger/codec.ts";
import {
  TILE_DEG,
  tileKey,
  tileOfMicro,
  type TigerGraph,
} from "../../../apps/atlas/tiger/format.ts";
import type { AddressPosting } from "../../../apps/atlas/tiger/address3.ts";
import { streetCm } from "../../../apps/atlas/tiger/street-length.ts";
import {
  BUCKET_TILES,
  encodeBucketNames,
  encodeStreetsFile,
  encodeTileGeometry,
  MAX_TILE_CHAINS,
  orderTileChains,
  STREET_TILE_MICRO,
  type StreetChain,
  type StreetClass,
} from "../../../apps/atlas/tiger/streets.ts";
import { layerChains, type TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import {
  addressEntries,
  BUCKET_DEG,
  bboxMicro,
  countyPass,
  memoryBuckets,
  mergeCopies,
  pointBucket,
  topoOf,
  type BucketOptions,
  type BucketRecord,
  type BucketSource,
  type MergeIssues,
} from "./buckets.ts";
import { assembleCounty, type MergeResolution } from "./county.ts";
import { ctFiles } from "./fixture.ts";
import { buildGraphFrom, graphRoadKey } from "./graph-build.ts";
import { finalPoints, planNudges, type NodeEnd } from "./quantize.ts";
import type { Vintage } from "./reader.ts";
import { nameBlockOrder } from "./streets-writer.ts";

/** Deflate-raw at level 9: the street build's blocks. */
export const deflateRaw9: Deflate = (b) => new Uint8Array(deflateRawSync(b, { level: 9 }));

export interface StreetSink {
  tile(
    index: number,
    tx: number,
    ty: number,
    block: Uint8Array,
    chains: number,
    reachE: number,
    reachN: number,
  ): void;
  names(bx: number, by: number, block: Uint8Array): void;
  /** A graph chain: `tlid` is its chain id, `pts` its final points. */
  graphChain(c: TopoChain): void;
  posting(state: string, p: AddressPosting): void;
  visitor(visitedIndex: number, id: number): void;
}

export interface StreetPassStats {
  /** Directory entries: home tiles, plus tiles only visited. */
  tiles: number;
  /** Distinct chains, each in one home tile. */
  chains: number;
  drawnOnly: number;
  nudges: number;
  /** (visited tile, chain) pairs. */
  visitors: number;
  /** Interior points equal to another chain's end point (plan ruling 6). */
  interiorNodePoints: number;
  /**
   * The merge's record, as `BucketStats` keeps it: copies merged into another
   * of the same TLID (counted per bucket, drawn-only copies included),
   * P/A merges, disagreements resolved by kind and class disagreements by
   * `classDisagreeQuirk` key (the build's quirks).
   */
  merge: {
    duplicates: number;
    provisionalMerged: number;
    mergeResolved: Partial<Record<MergeResolution, number>>;
    classDisagree: Record<string, number>;
  };
  /** Chain id → TLID (`keepTlids`). */
  tlidOfChain?: Map<number, number>;
}

export interface StreetPassOptions extends BucketOptions {
  /** `streetClassKey` → class index; new keys are added in sorted order. */
  classes: Map<string, number>;
  keepTlids?: boolean;
  /** Defaults to `deflateRaw9`. */
  deflate?: Deflate;
}

/** A class table key: "cfcc|cls", cls "" for a drawn-only chain. */
export function streetClassKey(cfcc: string, cls: TigerClass | null): string {
  return `${cfcc}|${cls ?? ""}`;
}

/** The class table (meta's `classes`) from a filled class map, in index order. */
export function streetClasses(classes: Map<string, number>): StreetClass[] {
  const out: StreetClass[] = [];
  for (const [k, i] of classes) {
    const [cfcc, cls] = k.split("|") as [string, string];
    out[i] = [cfcc, cls === "" ? null : (cls as TigerClass)];
  }
  for (let i = 0; i < out.length; i++)
    if (!out[i]) throw new Error(`street classes: index ${String(i)} is missing`);
  return out;
}

const parseKey = (k: string): [number, number] => k.split(",").map(Number) as [number, number];

/** A bucket's merged chains: routable ones layered, drawn-only ones apart. */
interface Loaded {
  routable: BucketRecord[];
  layered: TopoChain[];
  drawn: BucketRecord[];
  /** Copies merged into another of the same TLID. */
  duplicates: number;
}

function newIssues(): MergeIssues {
  return { conflicts: new Set(), resolved: new Map(), provisional: new Set(), classes: new Map() };
}

/**
 * Routable copies merge exactly as `runBuckets` merges them; drawn-only ones
 * merge among themselves, and a TLID some county filed as routable is
 * routable (the legacy build's routing set is kept whole).
 */
function load(src: BucketSource, k: string, issues: MergeIssues): Loaded {
  const records = src.read(k);
  const routable = mergeCopies(
    records.filter((r) => r.chain.cls !== null),
    issues,
  );
  const routed = new Set(routable.map((r) => r.chain.tlid));
  const drawnAll = mergeCopies(
    records.filter((r) => r.chain.cls === null),
    issues,
  );
  const drawn = drawnAll.filter((r) => !routed.has(r.chain.tlid));
  return {
    routable,
    drawn,
    layered: layerChains(routable.map((r) => topoOf(r.chain))),
    duplicates: records.length - routable.length - drawnAll.length,
  };
}

const endPoint = (pts: [number, number][], e: 0 | 1): [number, number] =>
  e === 0 ? atIndex(pts, 0) : atIndex(pts, pts.length - 1);

const pointKey = (p: [number, number]): string => `${String(p[0])},${String(p[1])}`;

/** A chain's final bbox in tiles: [x0, y0, x1, y1]; (x0, y0) is its home. */
function tileBox(pts: [number, number][], tileDeg: number): [number, number, number, number] {
  const [w, s, e, n] = bboxMicro(pts);
  const [x0, y0] = tileOfMicro(w, s, tileDeg);
  const [x1, y1] = tileOfMicro(e, n, tileDeg);
  return [x0, y0, x1, y1];
}

const tileName = (tx: number, ty: number): string => `tile ${String(tx)},${String(ty)}`;

/** One state's postings of a merged chain: one per name variant, its sides' ranges. */
function postingsOf(
  chain: BucketRecord["chain"],
  countyState: string,
  id: number,
  tileDeg: number,
): { state: string; posting: AddressPosting }[] {
  const by = new Map<string, { state: string; posting: AddressPosting }>();
  for (const { state, entry: e } of addressEntries(chain, countyState, tileDeg)) {
    const k = `${state}|${e.dirp}|${e.core}|${e.type}|${e.dirs}`;
    let row = by.get(k);
    if (!row) {
      row = {
        state,
        posting: {
          core: e.core,
          dirp: e.dirp,
          type: e.type,
          dirs: e.dirs,
          chainId: id,
          L: [],
          R: [],
        },
      };
      by.set(k, row);
    }
    row.posting[e.side].push({
      from: e.from,
      to: e.to,
      imputed: e.imputed,
      zip: e.zip,
      place: e.place,
      cousub: e.cousub,
    });
  }
  return [...by.values()];
}

function checkStreetSizes(o: BucketOptions): number {
  const b = Math.round(o.bucketDeg * 1e6);
  const t = Math.round(o.tileDeg * 1e6);
  if (t !== STREET_TILE_MICRO)
    throw new Error(
      `street pass: tile size ${String(o.tileDeg)}° is not the store's ${String(STREET_TILE_MICRO / 1e6)}°`,
    );
  if (b % t !== 0)
    throw new Error(
      `bucket size ${String(o.bucketDeg)}° is not a multiple of tile size ${String(o.tileDeg)}°`,
    );
  const perBucket = b / t;
  if (perBucket % BUCKET_TILES !== 0 && BUCKET_TILES % perBucket !== 0)
    throw new Error(
      `street pass: bucket size ${String(o.bucketDeg)}° does not nest with the store's ${String((BUCKET_TILES * t) / 1e6)}° names buckets`,
    );
  return perBucket;
}

interface HomeTile {
  chains: number;
  reachE: number;
  reachN: number;
}

export function runStreetBuckets(
  src: BucketSource,
  o: StreetPassOptions,
  sink: StreetSink,
): StreetPassStats {
  const tilesPerBucket = checkStreetSizes(o);
  const deflate = o.deflate ?? deflateRaw9;
  const procKey = (tx: number, ty: number): string =>
    tileKey(Math.floor(tx / tilesPerBucket), Math.floor(ty / tilesPerBucket));
  const fileBucket = (tx: number, ty: number): [number, number] => [
    Math.floor(tx / BUCKET_TILES),
    Math.floor(ty / BUCKET_TILES),
  ];
  const keys = [...src.keys()].sort((a, b) => {
    const [ax, ay] = parseKey(a);
    const [bx, by] = parseKey(b);
    return ax - bx || ay - by;
  });

  // ---- Pass 1: seams, nudges, home tiles.
  const seams = new Map<number, [number, number]>();
  const moves = new Map<string, [number, number]>();
  let nudges = 0;
  const homes = new Map<string, HomeTile>();
  const visited = new Set<string>();
  const classKeys = new Set<string>();
  for (const k of keys) {
    const { routable, layered, drawn } = load(src, k, newIssues());
    const ends: NodeEnd[] = [];
    for (const c of layered) {
      const spans = bboxTouchesOther(c.pts, k, o.bucketDeg);
      let s = spans ? seams.get(c.tlid) : undefined;
      if (spans && !s) seams.set(c.tlid, (s = [-1, -1]));
      for (const e of [0, 1] as const) {
        const p = endPoint(c.pts, e);
        if (pointBucket(p, o.bucketDeg) !== k) continue;
        if (s) s[e] = c.ends[e];
        ends.push({ point: p, layer: c.ends[e], tlid: c.tlid });
      }
    }
    const plan = planNudges(ends);
    nudges += plan.count;
    for (const [key, cell] of plan.moves) moves.set(key, cell);

    const note = (pts: [number, number][]): void => {
      const [x0, y0, x1, y1] = tileBox(pts, o.tileDeg);
      if (procKey(x0, y0) !== k) return;
      const hk = tileKey(x0, y0);
      let h = homes.get(hk);
      if (!h) homes.set(hk, (h = { chains: 0, reachE: 0, reachN: 0 }));
      if (++h.chains >= MAX_TILE_CHAINS)
        throw new RangeError(
          `street pass: ${tileName(x0, y0)} has ${String(h.chains)} chains (the limit is ${String(MAX_TILE_CHAINS - 1)})`,
        );
      h.reachE = Math.max(h.reachE, Math.min(3, x1 - x0));
      h.reachN = Math.max(h.reachN, Math.min(3, y1 - y0));
      for (let tx = x0; tx <= x1; tx++)
        for (let ty = y0; ty <= y1; ty++)
          if (tx - x0 > 1 || ty - y0 > 1) visited.add(tileKey(tx, ty));
    };
    routable.forEach((r, i) => {
      const c = atIndex(layered, i);
      note(finalPoints(c.pts, c.ends, moves));
      classKeys.add(streetClassKey(r.chain.cfcc, r.chain.cls));
    });
    for (const r of drawn) {
      note(finalPoints(r.chain.pts, null, moves));
      classKeys.add(streetClassKey(r.chain.cfcc, null));
    }
  }

  // ---- Between passes: tile indices, class indices.
  const tileList = [...new Set([...homes.keys(), ...visited])]
    .map((k) => {
      const [tx, ty] = parseKey(k);
      return { tx, ty, h: hilbertIndex(tx, ty) };
    })
    .sort((a, b) => a.h - b.h);
  const tileIndex = new Map<string, number>();
  const tilesOfKey = new Map<string, number[]>();
  const lastKeyOfFile = new Map<string, number>();
  const keyPos = new Map<string, number>();
  // Pass 2 visits buckets grouped by names bucket, so each names block is
  // written once its tiles are all made.
  const fileOfKey = (k: string): [number, number] => {
    const [bx, by] = parseKey(k);
    return fileBucket(bx * tilesPerBucket, by * tilesPerBucket);
  };
  const order2 = [...keys].sort((a, b) => {
    const [fa, ga] = fileOfKey(a);
    const [fb, gb] = fileOfKey(b);
    const [ax, ay] = parseKey(a);
    const [bx, by] = parseKey(b);
    return fa - fb || ga - gb || ax - bx || ay - by;
  });
  order2.forEach((k, i) => keyPos.set(k, i));
  tileList.forEach((t, i) => {
    const tk = tileKey(t.tx, t.ty);
    tileIndex.set(tk, i);
    const pk = procKey(t.tx, t.ty);
    const list = tilesOfKey.get(pk);
    if (list) list.push(i);
    else tilesOfKey.set(pk, [i]);
    const pos = keyPos.get(pk);
    if (pos === undefined)
      throw new Error(`street pass: ${tileName(t.tx, t.ty)} lies in no bucket that was filed`);
    const fk = tileKey(...fileBucket(t.tx, t.ty));
    lastKeyOfFile.set(fk, Math.max(lastKeyOfFile.get(fk) ?? -1, pos));
  });
  for (const ck of [...classKeys].sort()) if (!o.classes.has(ck)) o.classes.set(ck, o.classes.size);

  // ---- Pass 2: tiles, names, graph chains, postings, visitors.
  const issues = newIssues();
  const tlidOfChain = o.keepTlids ? new Map<number, number>() : undefined;
  const pendingNames = new Map<string, { index: number; chains: StreetChain[] }[]>();
  let chains = 0;
  let drawnOnly = 0;
  let visitors = 0;
  let interiorNodePoints = 0;
  let duplicates = 0;
  for (const [pos, k] of order2.entries()) {
    const { routable, layered: raw, drawn, duplicates: dup } = load(src, k, issues);
    duplicates += dup;
    const layered = raw.map((c) => {
      const s = seams.get(c.tlid);
      if (!s) return c;
      if (s[0] < 0 || s[1] < 0)
        throw new Error(`TLID ${String(c.tlid)}: an end's bucket did not layer it`);
      return { ...c, ends: [s[0] as 0 | 1, s[1] as 0 | 1] as [0 | 1, 0 | 1] };
    });

    // Interior points that are another chain's end (ruling 6), each counted
    // by the bucket holding the point.
    const endsHere = new Map<string, number[]>();
    for (const { chain: c } of [...routable, ...drawn])
      for (const e of [0, 1] as const) {
        const p = endPoint(c.pts, e);
        if (pointBucket(p, o.bucketDeg) !== k) continue;
        const pk = pointKey(p);
        const list = endsHere.get(pk);
        if (list) list.push(c.tlid);
        else endsHere.set(pk, [c.tlid]);
      }
    for (const r of [...routable, ...drawn])
      for (let i = 1; i < r.chain.pts.length - 1; i++) {
        const p = atIndex(r.chain.pts, i);
        if (pointBucket(p, o.bucketDeg) !== k) continue;
        if ((endsHere.get(pointKey(p)) ?? []).some((t) => t !== r.chain.tlid)) interiorNodePoints++;
      }

    interface Home {
      street: StreetChain;
      box: [number, number, number, number];
      record: BucketRecord;
      topo: TopoChain | null;
    }
    const byTile = new Map<number, Home[]>();
    const add = (record: BucketRecord, topo: TopoChain | null): void => {
      const pts = finalPoints(record.chain.pts, topo ? topo.ends : null, moves);
      const box = tileBox(pts, o.tileDeg);
      if (procKey(box[0], box[1]) !== k) return;
      const index = tileIndex.get(tileKey(box[0], box[1]));
      if (index === undefined)
        throw new Error(
          `TLID ${String(record.chain.tlid)}: home ${tileName(box[0], box[1])} was not seen in the first pass`,
        );
      const c = record.chain;
      const street: StreetChain = {
        pts,
        classIdx: must(o.classes.get(streetClassKey(c.cfcc, topo ? c.cls : null)), "class index"),
        ends: topo ? topo.ends : [0, 0],
        primary: topo ? c.primary : null,
        alts: topo ? c.alts : [],
        state: topo && c.stateL !== "" && c.stateL === c.stateR ? c.stateL : "",
        tlid: c.tlid,
      };
      const list = byTile.get(index);
      const h = { street, box, record, topo };
      if (list) list.push(h);
      else byTile.set(index, [h]);
    };
    routable.forEach((r, i) => {
      add(r, atIndex(layered, i));
    });
    for (const r of drawn) add(r, null);

    for (const index of tilesOfKey.get(k) ?? []) {
      const t = atIndex(tileList, index);
      const list = byTile.get(index) ?? [];
      const at = new Map(list.map((h) => [h.street, h]));
      const ordered = orderTileChains(
        list.map((h) => h.street),
        t.tx,
        t.ty,
      );
      let reachE = 0;
      let reachN = 0;
      for (const h of list) {
        reachE = Math.max(reachE, Math.min(3, h.box[2] - h.box[0]));
        reachN = Math.max(reachN, Math.min(3, h.box[3] - h.box[1]));
      }
      const planned = homes.get(tileKey(t.tx, t.ty))?.chains ?? 0;
      if (ordered.length !== planned)
        throw new Error(
          `street pass: ${tileName(t.tx, t.ty)} homes ${String(ordered.length)} chains, the first pass ${String(planned)}`,
        );
      const block = encodeTileGeometry(t.tx, t.ty, ordered, deflate);
      sink.tile(index, t.tx, t.ty, block, ordered.length, reachE, reachN);
      const fk = tileKey(...fileBucket(t.tx, t.ty));
      const names = ordered.map((c) => ({ ...c, pts: [] }));
      const pend = pendingNames.get(fk);
      if (pend) pend.push({ index, chains: names });
      else pendingNames.set(fk, [{ index, chains: names }]);

      ordered.forEach((street, i) => {
        const h = must(at.get(street), "home chain");
        const id = chainId(index, i);
        chains++;
        if (!h.topo) drawnOnly++;
        tlidOfChain?.set(id, street.tlid);
        if (h.topo && inGraphChain(h.topo))
          sink.graphChain({ ...h.topo, tlid: id, pts: street.pts });
        if (h.topo)
          for (const { state, posting } of postingsOf(
            h.record.chain,
            h.record.county.slice(0, 2),
            id,
            o.tileDeg,
          ))
            sink.posting(state, posting);
        const [x0, y0, x1, y1] = h.box;
        for (let tx = x0; tx <= x1; tx++)
          for (let ty = y0; ty <= y1; ty++)
            if (tx - x0 > 1 || ty - y0 > 1) {
              sink.visitor(must(tileIndex.get(tileKey(tx, ty)), "visited tile"), id);
              visitors++;
            }
      });
    }

    // Names blocks whose every tile is now made.
    for (const [fk, tiles] of pendingNames) {
      if ((lastKeyOfFile.get(fk) ?? -1) > pos) continue;
      pendingNames.delete(fk);
      tiles.sort((a, b) => a.index - b.index);
      const [bx, by] = parseKey(fk);
      sink.names(
        bx,
        by,
        encodeBucketNames(
          tiles.map((t) => t.chains),
          deflate,
        ),
      );
    }
  }
  if (pendingNames.size > 0) throw new Error("street pass: a names bucket was never finished");
  if (issues.conflicts.size > 0)
    throw new Error(
      `${String(issues.conflicts.size)} chains' copies disagree:\n  ${[...issues.conflicts].sort().join("\n  ")}`,
    );
  return {
    tiles: tileList.length,
    chains,
    drawnOnly,
    nudges,
    visitors,
    interiorNodePoints,
    merge: {
      duplicates,
      provisionalMerged: issues.provisional.size,
      mergeResolved: Object.fromEntries([...issues.resolved].map(([k, v]) => [k, v.size])),
      classDisagree: Object.fromEntries([...issues.classes].map(([k, v]) => [k, v.size])),
    },
    ...(tlidOfChain ? { tlidOfChain } : {}),
  };
}

/** Whether a chain's bbox reaches past bucket `k`. */
function bboxTouchesOther(pts: [number, number][], k: string, bucketDeg: number): boolean {
  const [w, s, e, n] = bboxMicro(pts);
  return pointBucket([w, s], bucketDeg) !== k || pointBucket([e, n], bucketDeg) !== k;
}

/**
 * Middlesex County, CT built in memory through the street pass (tests): the
 * streets.bin bytes, the graph (`streetCm` lengths, members by chain id),
 * the graph chains' final lines by chain id, the graph build's edge lines
 * (`geom`), the postings by state, the
 * class table and the pass's stats (`tlidOfChain` kept).
 */
export function memoryStreetDisc(
  v: Vintage,
  o: BucketOptions = { bucketDeg: BUCKET_DEG, tileDeg: TILE_DEG },
): {
  streets: Uint8Array;
  graph: TigerGraph;
  lines: Map<number, [number, number][]>;
  /** The graph build's edge lines, graph-geom.bin encoded (`graph.geomOffset`). */
  geom: Uint8Array;
  postings: Map<string, AddressPosting[]>;
  classes: StreetClass[];
  stats: StreetPassStats;
} {
  const src = memoryBuckets([
    countyPass(assembleCounty(ctFiles(v), v, "09", "007"), "09", "007", o),
  ]);
  const classes = new Map<string, number>();
  const tiles: {
    index: number;
    tx: number;
    ty: number;
    block: Uint8Array;
    chains: number;
    reachE: number;
    reachN: number;
  }[] = [];
  const names: { bx: number; by: number; block: Uint8Array }[] = [];
  const graphChains: TopoChain[] = [];
  const postings = new Map<string, AddressPosting[]>();
  const visitors = new Map<number, number[]>();
  const stats = runStreetBuckets(
    src,
    { ...o, classes, keepTlids: true },
    {
      tile: (index, tx, ty, block, chains, reachE, reachN) =>
        tiles.push({ index, tx, ty, block, chains, reachE, reachN }),
      names: (bx, by, block) => names.push({ bx, by, block }),
      graphChain: (c) => graphChains.push(c),
      posting: (st, p) => {
        const list = postings.get(st);
        if (list) list.push(p);
        else postings.set(st, [p]);
      },
      visitor: (k, id) => {
        const list = visitors.get(k);
        if (list) list.push(id);
        else visitors.set(k, [id]);
      },
    },
  );
  tiles.sort((a, b) => a.index - b.index);
  const streets = encodeStreetsFile(tiles, nameBlockOrder(tiles, names), visitors, deflateRaw9);
  graphChains.sort((a, b) => a.tlid - b.tlid);
  const built = buildGraphFrom({
    count: graphChains.length,
    tlid: (i) => atIndex(graphChains, i).tlid,
    end: (i, e) => endPoint(atIndex(graphChains, i).pts, e),
    layer: (i, e) => atIndex(graphChains, i).ends[e],
    roadKey: (i) => graphRoadKey(atIndex(graphChains, i)),
    cm: (i) => streetCm(atIndex(graphChains, i).pts),
    pts: (i) => atIndex(graphChains, i).pts,
  });
  return {
    streets,
    graph: { ...built.graph, memberReversed: built.memberReversed },
    lines: new Map(graphChains.map((c) => [c.tlid, c.pts])),
    geom: built.geom,
    postings,
    classes: streetClasses(classes),
    stats,
  };
}
