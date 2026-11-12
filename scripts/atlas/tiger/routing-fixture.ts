// scripts/atlas/tiger/routing-fixture.ts
// The committed Middlesex County, CT records as a disc's routing data, for
// tests: layered chains → graph.bin / graph-geom.bin / local.bin, encoded and
// decoded again, so tests route on exactly what the worker would read.

import { gzipSync } from "node:zlib";
import {
  decodeGraph,
  decodeLine,
  encodeGraph,
  encodeTiles,
  tileChains,
  tileReader,
  uniqueChains,
  type TigerGraph,
  type TileChain,
} from "../../../apps/atlas/tiger/format.ts";
import { localNet, type LocalNet } from "../../../apps/atlas/tiger/graph-router.ts";
import { layerChains, topoInput, type TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import { assembleCounty } from "./county.ts";
import { ctFiles } from "./fixture.ts";
import { buildGraph } from "./graph-build.ts";
import type { Vintage } from "./reader.ts";

export interface RoutingFixture {
  /** Layered chains, as the build has them. */
  chains: TopoChain[];
  graph: TigerGraph;
  /** Graph edge → its decoded µdeg line. */
  lines: Map<number, [number, number][]>;
  /** Decoded tiles by `tileKey`. */
  tiles: Map<string, TileChain[]>;
  load(tx: number, ty: number): TileChain[];
  /** Every decoded routable chain, each once, in tile order. */
  all: TileChain[];
  /** The exhaustive network: every decoded chain. */
  exact: LocalNet;
}

const memo = new Map<Vintage, Promise<RoutingFixture>>();

export function routingFixture(v: Vintage): Promise<RoutingFixture> {
  let f = memo.get(v);
  if (!f) memo.set(v, (f = build(v)));
  return f;
}

async function build(v: Vintage): Promise<RoutingFixture> {
  const chains = layerChains(
    assembleCounty(ctFiles(v), v, "09", "007").chains.flatMap((x) =>
      x.cls === null ? [] : [topoInput({ ...x, cls: x.cls })],
    ),
  );
  const built = buildGraph(chains);
  const graph = decodeGraph(encodeGraph(built.graph).slice().buffer);
  const lines = new Map<number, [number, number][]>();
  for (let e = 0; e < graph.edgeA.length; e++)
    lines.set(e, decodeLine(built.geom.subarray(graph.geomOffset[e]!, graph.geomOffset[e + 1]!)));
  const byTile = tileChains(chains);
  const reader = await tileReader(
    new Blob([encodeTiles(byTile, (b) => gzipSync(b, { level: 9 })).slice().buffer]),
  );
  const tiles = new Map<string, TileChain[]>();
  for (const k of byTile.keys()) {
    const [tx, ty] = k.split(",").map(Number) as [number, number];
    tiles.set(k, await reader.tile(tx, ty));
  }
  const all = uniqueChains([...tiles.values()]);
  return {
    chains,
    graph,
    lines,
    tiles,
    load: (tx, ty) => tiles.get(`${tx},${ty}`) ?? [],
    all,
    exact: localNet(all),
  };
}
