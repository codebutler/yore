// scripts/atlas/tiger/routing-fixture.ts
// Layered chains as a disc's routing data: graph.bin / graph-geom.bin /
// local.bin, encoded and decoded again, so tests route on exactly what the
// worker would read. `routingFixture` is the committed Middlesex County, CT
// records.

import { atIndex } from "../../../apps/atlas/must.ts";
import { gzipSync } from "node:zlib";
import {
  decodeGraph,
  decodeLine,
  encodeGraph,
  encodeTiles,
  tileChains,
  tileDirectory,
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
  load: (tx: number, ty: number) => TileChain[];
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
async function routingData(chains: TopoChain[], deg: number = TILE_DEG): Promise<RoutingFixture> {
  const built = buildGraph(chains);
  const fx = await decodeRouting(
    encodeGraph(built.graph),
    built.geom,
    encodeTiles(tileChains(chains, deg), (b) => gzipSync(b, { level: 9 })),
    deg,
  );
  return { ...fx, chains };
}

/**
 * A disc's routing files (graph.bin, graph-geom.bin, local.bin) decoded as
 * the worker reads them; `chains` is every decoded chain (the disc carries
 * no other copy).
 */
export async function decodeRouting(
  graphBin: Uint8Array,
  geom: Uint8Array,
  localBin: Uint8Array,
  deg: number,
): Promise<RoutingFixture> {
  const graph = decodeGraph(graphBin.slice().buffer);
  const lines = new Map<number, [number, number][]>();
  for (let e = 0; e < graph.edgeA.length; e++)
    lines.set(
      e,
      decodeLine(geom.subarray(atIndex(graph.geomOffset, e), atIndex(graph.geomOffset, e + 1))),
    );
  const blockBytes = new Map<string, number>();
  const dir = tileDirectory(localBin);
  for (const e of dir) blockBytes.set(tileKey(e.tx, e.ty), e.length);
  const reader = await tileReader(new Blob([localBin.slice().buffer]));
  const tiles = new Map<string, TileChain[]>();
  for (const e of dir) tiles.set(tileKey(e.tx, e.ty), await reader.tile(e.tx, e.ty));
  const all = uniqueChains([...tiles.values()]);
  return {
    deg,
    bytes: { graph: graphBin.length, geom: geom.length, local: localBin.length },
    blockBytes,
    chains: all,
    graph,
    lines,
    tiles,
    load: (tx, ty) => tiles.get(tileKey(tx, ty)) ?? [],
    all,
    exact: localNet(all),
  };
}
