// scripts/atlas/tiger/street-fixture.ts
// A street-format disc's routing data as the route worker reads it:
// streets.bin opened as a Blob (`openStreetStore`), every tile read through
// `streetTileReader` and every graph edge's line through `stitchEdge`, so
// tests and the oracle route on exactly what the app would. The budget is
// the app's: `blockBytes` is the reader's `bytes(tx, ty)` (the tile's
// `streetTileCost` of its geometry block and chains), never local.bin's.
//
// `streetRoutingFixture` is Middlesex County, CT built in memory through the
// street pass (`memoryStreetDisc`, also here: a test fixture, not the
// builder's); `decodeStreetRouting` serves any
// street disc's bytes (routing-fixture.ts's `routingFixtureFromIso`).

import { deflateRawSync } from "node:zlib";
import { atIndex } from "../../../apps/atlas/must.ts";
import type { AddressPosting } from "../../../apps/atlas/tiger/address3.ts";
import {
  tileKey,
  TILE_DEG,
  uniqueChains,
  type TigerGraph,
  type TileChain,
} from "../../../apps/atlas/tiger/format.ts";
import { localNet } from "../../../apps/atlas/tiger/graph-router.ts";
import { decodeGraph3, encodeGraph3 } from "../../../apps/atlas/tiger/graph3.ts";
import {
  geometryCache,
  stitchEdge,
  streetTileReader,
} from "../../../apps/atlas/tiger/street-routing.ts";
import { streetCm } from "../../../apps/atlas/tiger/street-length.ts";
import {
  encodeStreetsFile,
  openStreetStore,
  type StreetClass,
  type StreetStore,
} from "../../../apps/atlas/tiger/streets.ts";
import type { TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import { BUCKET_DEG, countyPass, memoryBuckets, type BucketOptions } from "./buckets.ts";
import { assembleCounty } from "./county.ts";
import { geomLines } from "./find.ts";
import { ctFiles } from "./fixture.ts";
import { buildGraphFrom, graphRoadKey } from "./graph-build.ts";
import type { Vintage } from "./reader.ts";
import type { RoutingFixture } from "./routing-fixture.ts";
import {
  deflateRaw9,
  runStreetBuckets,
  streetClasses,
  type StreetPassStats,
} from "./street-pass.ts";
import { nameBlockOrder } from "./streets-writer.ts";

/**
 * A street disc's streets.bin and graph.bin v3 decoded as the worker reads
 * them: every tile that holds a routable chain (directory tiles and the
 * neighbours their chains reach), the exhaustive network over every chain.
 */
export async function decodeStreetRouting(
  streets: Uint8Array,
  graphBin: Uint8Array,
  classes: readonly StreetClass[],
): Promise<RoutingFixture & { store: StreetStore }> {
  const store = await openStreetStore(new Blob([streets.slice()]), classes);
  const graph = await decodeGraph3(graphBin);
  const reader = streetTileReader(store, Infinity, Infinity);
  const candidates = new Map<string, [number, number]>();
  for (let k = 0; k < store.tiles; k++) {
    const { tx, ty } = store.entry(k);
    for (const [dx, dy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const)
      candidates.set(tileKey(tx + dx, ty + dy), [tx + dx, ty + dy]);
  }
  const tiles = new Map<string, TileChain[]>();
  const blockBytes = new Map<string, number>();
  for (const [k, [tx, ty]] of candidates) {
    const list = await reader.tile(tx, ty);
    if (list.length) tiles.set(k, list);
    const b = reader.bytes(tx, ty);
    if (b) blockBytes.set(k, b);
  }
  const geometry = geometryCache(store, Infinity);
  const lines = new Map<number, [number, number][]>();
  for (let e = 0; e < graph.edgeA.length; e++)
    lines.set(e, await stitchEdge(store, graph, e, geometry));
  const all = uniqueChains([...tiles.values()]);
  return {
    deg: TILE_DEG,
    bytes: { graph: graphBin.length, geom: 0, local: streets.length },
    blockBytes,
    chains: all,
    graph,
    lines,
    tiles,
    load: (tx, ty) => tiles.get(tileKey(tx, ty)) ?? [],
    all,
    exact: localNet(all),
    store,
  };
}

export type StreetRoutingFixture = RoutingFixture & {
  /** The store the fixture was read from. */
  store: StreetStore;
  /** Chain id → TLID. */
  tlidOf: Map<number, number>;
  /** Graph edge → its line as the graph build joined it (before encoding). */
  builtLines: Map<number, [number, number][]>;
};

const memo = new Map<Vintage, Promise<StreetRoutingFixture>>();

const deflate = (b: Uint8Array): Uint8Array => deflateRawSync(b, { level: 9 });

/** Middlesex County, CT, through the street pass, read back as the worker reads it. */
export function streetRoutingFixture(v: Vintage): Promise<StreetRoutingFixture> {
  let f = memo.get(v);
  if (!f) {
    f = (async () => {
      const mem = memoryStreetDisc(v);
      const fx = await decodeStreetRouting(
        mem.streets,
        encodeGraph3(mem.graph, deflate),
        mem.classes,
      );
      const tlidOf = mem.stats.tlidOfChain;
      if (!tlidOf) throw new Error("memoryStreetDisc kept no TLIDs");
      const line = geomLines(mem.graph, mem.geom);
      const builtLines = new Map<number, [number, number][]>();
      for (let e = 0; e < mem.graph.edgeA.length; e++) builtLines.set(e, line(e));
      return { ...fx, tlidOf, builtLines };
    })();
    memo.set(v, f);
  }
  return f;
}

const endPoint = (pts: [number, number][], e: 0 | 1): [number, number] =>
  e === 0 ? atIndex(pts, 0) : atIndex(pts, pts.length - 1);

/**
 * Middlesex County, CT built in memory through the street pass (tests): the
 * streets.bin bytes, the graph (`streetCm` lengths, members by chain id),
 * the graph chains' final lines by chain id, the graph build's edge lines
 * (`geom`), the postings by state, the
 * class table and the pass's stats (`tlidOfChain` kept). `dpMeters` is the
 * street pass's DP tolerance (default `STREET_DP_METERS`).
 */
export function memoryStreetDisc(
  v: Vintage,
  o: BucketOptions = { bucketDeg: BUCKET_DEG, tileDeg: TILE_DEG },
  dpMeters?: number,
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
    { ...o, classes, keepTlids: true, dpMeters },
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
