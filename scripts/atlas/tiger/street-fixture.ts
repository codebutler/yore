// scripts/atlas/tiger/street-fixture.ts
// A street-format disc's routing data as the route worker reads it:
// streets.bin opened as a Blob (`openStreetStore`), every tile read through
// `streetTileReader` and every graph edge's line through `stitchEdge`, so
// tests and the oracle route on exactly what the app would. The budget is
// the app's: `blockBytes` is the reader's `bytes(tx, ty)` (the tile's
// `streetTileCost` of its geometry block and chains), never local.bin's.
//
// `streetRoutingFixture` is Middlesex County, CT built in memory through the
// street pass (`memoryStreetDisc`); `decodeStreetRouting` serves any
// street disc's bytes (routing-fixture.ts's `routingFixtureFromIso`).

import { deflateRawSync } from "node:zlib";
import {
  tileKey,
  TILE_DEG,
  uniqueChains,
  type TileChain,
} from "../../../apps/atlas/tiger/format.ts";
import { localNet } from "../../../apps/atlas/tiger/graph-router.ts";
import { decodeGraph3, encodeGraph3 } from "../../../apps/atlas/tiger/graph3.ts";
import {
  geometryCache,
  stitchEdge,
  streetTileReader,
} from "../../../apps/atlas/tiger/street-routing.ts";
import {
  openStreetStore,
  type StreetClass,
  type StreetStore,
} from "../../../apps/atlas/tiger/streets.ts";
import { geomLines } from "./find.ts";
import type { Vintage } from "./reader.ts";
import type { RoutingFixture } from "./routing-fixture.ts";
import { memoryStreetDisc } from "./street-pass.ts";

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
