// scripts/atlas/tiger/routing-fixture.ts
// Layered chains as a disc's routing data: graph.bin / graph-geom.bin /
// local.bin, encoded and decoded again, so tests route on exactly what the
// worker would read. `routingFixture` is the committed Middlesex County, CT
// records; `routingFixtureFromIso` is a built edition disc.

import { atIndex } from "../../../apps/atlas/must.ts";
import { gunzipSync, gzipSync } from "node:zlib";
import { parseIso, type IsoNode } from "../../../sdk/system/files/internal/iso9660.ts";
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
import { decodeStreetRouting } from "./street-fixture.ts";
import type { StreetClass } from "../../../apps/atlas/tiger/streets.ts";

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

/** A built edition disc's meta.json, the fields the oracle reads (either format). */
export interface DiscRoutingMeta {
  /** Absent on a disc built before the field: "pmtiles". */
  format?: "pmtiles" | "street";
  routing: number;
  datum: string;
  tiger: {
    year: number;
    tileDeg: number;
    graph: string;
    states: string[];
    /** pmtiles */
    graphGeom?: string;
    local?: string;
    /** street */
    streets?: string;
    classes?: StreetClass[];
  };
}

/**
 * A built edition disc (scripts/atlas/build-tiger-edition.mjs) read as the
 * worker reads it: its meta.json and its routing files decoded, the
 * exhaustive network rebuilt from every local tile. A street disc is read
 * through the street store (street-fixture.ts `decodeStreetRouting`), its
 * tile bytes the reader's, as the app budgets them.
 */
export async function routingFixtureFromIso(
  iso: Uint8Array,
): Promise<{ meta: DiscRoutingMeta; fixture: RoutingFixture }> {
  const { root } = await parseIso(iso);
  const file = (path: string | undefined): Uint8Array => {
    if (path === undefined) throw new Error("meta.json names no such file");
    let node: IsoNode = root;
    for (const part of path.split("/").filter(Boolean)) {
      const next = node.children?.find((c) => c.name === part);
      if (!next) throw new Error(`${path}: not on the disc`);
      node = next;
    }
    return iso.subarray(node.lba * 2048, node.lba * 2048 + node.size);
  };
  const meta = JSON.parse(gunzipSync(file("/meta.json")).toString()) as DiscRoutingMeta;
  if (meta.routing !== 1) throw new Error("the disc carries no routing data");
  if (meta.format === "street") {
    const classes = meta.tiger.classes;
    if (!classes) throw new Error("meta.json: a street disc with no class table");
    const fixture = await decodeStreetRouting(
      file(meta.tiger.streets),
      file(meta.tiger.graph),
      classes,
    );
    return { meta, fixture };
  }
  const fixture = await decodeRouting(
    file(meta.tiger.graph),
    file(meta.tiger.graphGeom),
    file(meta.tiger.local),
    meta.tiger.tileDeg,
  );
  return { meta, fixture };
}
