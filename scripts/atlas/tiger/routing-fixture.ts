// scripts/atlas/tiger/routing-fixture.ts
// Layered chains as a disc's routing data: graph.bin / graph-geom.bin /
// local.bin, encoded and decoded again, so tests and the measurements
// (measure.mjs) route on exactly what the worker would read. `routingFixture`
// is the committed Middlesex County, CT records.

import { gzipSync } from "node:zlib";
import {
  decodeGraph,
  decodeLine,
  encodeGraph,
  encodeTiles,
  tileChains,
  tileKey,
  tileReader,
  TILE_DEG,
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
  /** Local tile size, degrees. */
  deg: number;
  /** Encoded sizes, bytes. */
  bytes: { graph: number; geom: number; local: number };
  /** Each tile's gzip block in local.bin, bytes, by `tileKey`. */
  blockBytes: Map<string, number>;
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
  if (!f)
    memo.set(
      v,
      (f = routingData(
        layerChains(
          assembleCounty(ctFiles(v), v, "09", "007").chains.flatMap((x) =>
            x.cls === null ? [] : [topoInput({ ...x, cls: x.cls })],
          ),
        ),
      )),
    );
  return f;
}

/** Routing data for chains layered over every routable chain (`layerChains`). */
export async function routingData(
  chains: TopoChain[],
  deg: number = TILE_DEG,
): Promise<RoutingFixture> {
  const built = buildGraph(chains);
  const graphBin = encodeGraph(built.graph);
  const graph = decodeGraph(graphBin.slice().buffer);
  const lines = new Map<number, [number, number][]>();
  for (let e = 0; e < graph.edgeA.length; e++)
    lines.set(e, decodeLine(built.geom.subarray(graph.geomOffset[e]!, graph.geomOffset[e + 1]!)));
  const byTile = tileChains(chains, deg);
  const localBin = encodeTiles(byTile, (b) => gzipSync(b, { level: 9 }));
  // local.bin's directory: 12-byte header, then (tx i16, ty i16, offset u64, length u32).
  const blockBytes = new Map<string, number>();
  const dir = new DataView(localBin.buffer, localBin.byteOffset);
  for (let i = 0; i < byTile.size; i++)
    blockBytes.set(
      tileKey(dir.getInt16(12 + 16 * i, true), dir.getInt16(14 + 16 * i, true)),
      dir.getUint32(24 + 16 * i, true),
    );
  const reader = await tileReader(new Blob([localBin.slice().buffer]));
  const tiles = new Map<string, TileChain[]>();
  for (const k of byTile.keys()) {
    const [tx, ty] = k.split(",").map(Number) as [number, number];
    tiles.set(k, await reader.tile(tx, ty));
  }
  const all = uniqueChains([...tiles.values()]);
  return {
    deg,
    bytes: { graph: graphBin.length, geom: built.geom.length, local: localBin.length },
    blockBytes,
    chains,
    graph,
    lines,
    tiles,
    load: (tx, ty) => tiles.get(tileKey(tx, ty)) ?? [],
    all,
    exact: localNet(all),
  };
}
