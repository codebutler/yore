// Routing on the street store (street-routing.ts): the tiles it gives back
// against local.bin's on Middlesex County, CT; every graph edge's stitched
// line against the graph build's; the budget's bytes; and a hand-made store
// for what the county does not hold (a chain past its neighbour, a tile only
// visited, a tile absent but reached, a drawn-only chain, a loop member).

import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { routingFixture } from "../../../scripts/atlas/tiger/routing-fixture.ts";
import { streetRoutingFixture } from "../../../scripts/atlas/tiger/street-fixture.ts";
import { atIndex, must } from "../must.ts";
import { CHAIN_ID_STRIDE, chainId, HILBERT_OFFSET, hilbertIndex } from "./codec.ts";
import { AddressShard3Builder, openAddressShard } from "./address3.ts";
import {
  tileKey,
  TILE_DEG,
  tileOfMicro,
  type GraphRoad,
  type TigerGraph,
  type TileChain,
} from "./format.ts";
import { haversineMeters } from "../network.ts";
import { planTiger, type TigerSource } from "./plan.ts";
import { decodeGraph3, encodeGraph3 } from "./graph3.ts";
import { STREET_BLOCK_COST, STREET_CHAIN_COST, streetTileCost } from "./graph-router.ts";
import type { Feature } from "./names.ts";
import { cellMicro, streetCm } from "./street-length.ts";
import {
  geometryCache,
  routingChains,
  stitchEdge,
  streetTileBytes,
  streetTileReader,
} from "./street-routing.ts";
import {
  encodeBucketNames,
  encodeStreetsFile,
  encodeTileGeometry,
  openStreetStore,
  orderTileChains,
  type StreetChain,
  type StreetClass,
  type StreetStore,
} from "./streets.ts";

const byNum = (a: number, b: number): number => a - b;

/** A chain's bbox in tiles. */
function tileBox(pts: [number, number][]): [number, number, number, number] {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [x, y] of pts) {
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  }
  return [...tileOfMicro(w, s, TILE_DEG), ...tileOfMicro(e, n, TILE_DEG)];
}

const touches = (pts: [number, number][], tx: number, ty: number): boolean => {
  const [x0, y0, x1, y1] = tileBox(pts);
  return x0 <= tx && tx <= x1 && y0 <= ty && ty <= y1;
};

describe("street tiles against local.bin, Middlesex", () => {
  for (const v of [1992, 2006] as const)
    test(`${String(v)}: each tile's chains are local.bin's, less those whose final bbox left the tile`, async () => {
      const legacy = await routingFixture(v);
      const street = await streetRoutingFixture(v);
      // The same routable chains, by TLID.
      const streetTlids = street.all.map((c) => must(street.tlidOf.get(c.tlid), "tlidOf"));
      expect(new Set(streetTlids).size).toBe(street.all.length);
      expect([...streetTlids].sort((a, b) => a - b)).toEqual(
        legacy.all.map((c) => c.tlid).sort((a, b) => a - b),
      );
      const byTlid = new Map(street.all.map((c) => [must(street.tlidOf.get(c.tlid), "tlid"), c]));
      const keys = new Set([...legacy.tiles.keys(), ...street.tiles.keys()]);
      let dropped = 0;
      for (const k of keys) {
        const [tx, ty] = k.split(",").map(Number) as [number, number];
        const old = new Set((legacy.tiles.get(k) ?? []).map((c) => c.tlid));
        const now = (street.tiles.get(k) ?? []).map((c) => must(street.tlidOf.get(c.tlid), "tlid"));
        for (const t of now) expect(old.has(t)).toBe(true);
        const have = new Set(now);
        for (const t of old)
          if (!have.has(t)) {
            dropped++;
            expect(touches(must(byTlid.get(t), "street chain").pts, tx, ty)).toBe(false);
          }
        // And every street chain that touches the tile is in it.
        for (const c of street.all)
          if (touches(c.pts, tx, ty))
            expect(have.has(must(street.tlidOf.get(c.tlid), "t"))).toBe(true);
      }
      console.log(
        `street tiles ${String(v)}: ${String(keys.size)} tiles, ${String(dropped)} chain-tile pairs left by DP`,
      );
    }, 120_000);

  for (const v of [1992, 2006] as const)
    test(`${String(v)}: every graph edge's stitched line equals the graph build's line`, async () => {
      const street = await streetRoutingFixture(v);
      expect(street.lines.size).toBe(street.graph.edgeA.length);
      for (const [e, line] of street.lines)
        expect(line).toEqual(must(street.builtLines.get(e), "line"));
    }, 120_000);

  test("bytes is 3.58 × the geometry block + 16.4 × its chains", async () => {
    const { store, blockBytes } = await streetRoutingFixture(1992);
    expect([STREET_BLOCK_COST, STREET_CHAIN_COST]).toEqual([3.58, 16.4]);
    const r = streetTileReader(store);
    let present = 0;
    for (let k = 0; k < store.tiles; k++) {
      const e = store.entry(k);
      if (e.chains === 0) continue;
      present++;
      const want = Math.round(e.length * 3.58 + e.chains * 16.4);
      expect(r.bytes(e.tx, e.ty)).toBe(want);
      expect(blockBytes.get(tileKey(e.tx, e.ty))).toBe(want);
    }
    expect(present).toBeGreaterThan(0);
  }, 120_000);
});

// ------------------------------------------------------------ a hand-made store

const deflate = (b: Uint8Array): Uint8Array => new Uint8Array(deflateRawSync(b));
const CLASSES: StreetClass[] = [
  ["A41", "A4"],
  ["F10", null],
];
const CELLS = 2500;
const TX = -1450;
const TY = 830;
const at = (tx: number, ty: number, dx: number, dy: number): [number, number] => [
  cellMicro(tx * CELLS + dx),
  cellMicro(ty * CELLS + dy),
];
const feat = (name: string): Feature => ({ dirp: "", name, type: "St", dirs: "" });
const chain = (
  tlid: number,
  pts: [number, number][],
  extra: Partial<StreetChain> = {},
): StreetChain => ({
  pts,
  classIdx: 0,
  ends: [0, 0],
  primary: feat("Main"),
  alts: [],
  state: "09",
  tlid,
  ...extra,
});

interface HandTile {
  tx: number;
  ty: number;
  chains: StreetChain[];
  reachE?: number;
  reachN?: number;
}

/**
 * `n` empty tiles that sort before every tile the tests use: the first `n`
 * of the Hilbert curve's 512 × 512 corner square (the curve fills it with
 * indices 0..262,143), far from bucket (-145, 83).
 */
function fillerTiles(n: number): HandTile[] {
  if (n === 0) return [];
  const cells: { tx: number; ty: number; h: number }[] = [];
  for (let x = 0; x < 512; x++)
    for (let y = 0; y < 512; y++) {
      const tx = x - HILBERT_OFFSET;
      const ty = y - HILBERT_OFFSET;
      cells.push({ tx, ty, h: hilbertIndex(tx, ty) });
    }
  cells.sort((a, b) => a.h - b.h);
  return cells.slice(0, n).map(({ tx, ty }) => ({ tx, ty, chains: [] }));
}

/**
 * The whole file; `visit` maps a tile to the TLIDs (homed elsewhere) that
 * visit it. `filler` empty tiles go first in the directory, so the tiles
 * given sit at index `filler` on (past 65,535 their chain ids pass 2^32).
 */
async function handStore(
  given: HandTile[],
  visit: [number, number, number][] = [],
  filler = 0,
): Promise<{ store: StreetStore; idOf: Map<number, number> }> {
  const fill = fillerTiles(filler);
  const tiles = [...fill, ...given];
  const order = [...tiles].sort((a, b) => hilbertIndex(a.tx, a.ty) - hilbertIndex(b.tx, b.ty));
  const ordered = order.map((t) => orderTileChains(t.chains, t.tx, t.ty));
  const idOf = new Map<number, number>();
  ordered.forEach((list, k) => {
    list.forEach((c, i) => idOf.set(c.tlid, chainId(k, i)));
  });
  const visitors = new Map<number, number[]>();
  for (const [tx, ty, tlid] of visit) {
    const k = order.findIndex((t) => t.tx === tx && t.ty === ty);
    visitors.set(k, [...(visitors.get(k) ?? []), must(idOf.get(tlid), "visitor")]);
  }
  const fillerSet = new Set(fill);
  // One empty block serves every filler tile: an empty tile's bytes name no place.
  const empty = fill[0] ? encodeTileGeometry(fill[0].tx, fill[0].ty, [], deflate) : null;
  const bytes = encodeStreetsFile(
    order.map((t, i) => ({
      tx: t.tx,
      ty: t.ty,
      block:
        fillerSet.has(t) && empty
          ? empty
          : encodeTileGeometry(t.tx, t.ty, atIndex(ordered, i), deflate),
      chains: t.chains.length,
      reachE: t.reachE ?? 0,
      reachN: t.reachN ?? 0,
    })),
    // Every given tile is in one bucket (-145, 83); the fillers have no names block.
    [
      {
        bx: -145,
        by: 83,
        block: encodeBucketNames(
          ordered.filter((_, i) => !fillerSet.has(atIndex(order, i))),
          deflate,
        ),
      },
    ],
    visitors,
    deflate,
  );
  return { store: await openStreetStore(new Blob([bytes as BlobPart]), CLASSES), idOf };
}

describe("streetTileReader on a hand-made store", () => {
  // Tile (TX, TY) homes: a chain running three tiles east (reach 3), a short
  // street of the same name, and a drawn-only line reaching one tile north.
  // (TX+1, TY) and (TX, TY+1) are absent, reached through their neighbour's
  // reach; (TX+2, TY) and (TX+3, TY) hold no chain and list the long one as
  // a visitor.
  const long = chain(1, [at(TX, TY, 10, 10), at(TX + 3, TY, 100, 10)]);
  const short = chain(2, [at(TX, TY, 10, 10), at(TX, TY, 300, 300)]);
  const drawn = chain(3, [at(TX, TY, 500, 500), at(TX, TY + 1, 50, 50)], {
    classIdx: 1,
    primary: null,
    state: "",
  });
  const make = () =>
    handStore(
      [
        { tx: TX, ty: TY, chains: [long, short, drawn], reachE: 3, reachN: 1 },
        { tx: TX + 2, ty: TY, chains: [] },
        { tx: TX + 3, ty: TY, chains: [] },
      ],
      [
        [TX + 2, TY, 1],
        [TX + 3, TY, 1],
      ],
    );

  test("each tile is every routable chain touching it, once, the absent and empty ones included", async () => {
    const { store, idOf } = await make();
    const r = streetTileReader(store);
    const ids = async (tx: number, ty: number) =>
      (await r.tile(tx, ty)).map((c) => c.tlid).sort(byNum);
    const L = must(idOf.get(1), "long");
    const S = must(idOf.get(2), "short");
    expect(store.find(TX + 1, TY)).toBe(-1);
    expect(store.find(TX, TY + 1)).toBe(-1);
    expect(store.entry(store.find(TX + 2, TY)).chains).toBe(0);
    expect(await ids(TX, TY)).toEqual([L, S].sort(byNum));
    expect(await ids(TX + 1, TY)).toEqual([L]);
    expect(await ids(TX + 2, TY)).toEqual([L]);
    expect(await ids(TX + 3, TY)).toEqual([L]);
    expect(await ids(TX + 4, TY)).toEqual([]);
    // Reached only by the drawn-only line: no routable chain.
    expect(await ids(TX, TY + 1)).toEqual([]);
    expect(await ids(TX - 1, TY)).toEqual([]);
    // One object per chain, whichever tile gave it.
    const a = (await r.tile(TX, TY)).find((c) => c.tlid === L);
    const b = (await r.tile(TX + 3, TY)).find((c) => c.tlid === L);
    expect(a).toBe(must(b, "visitor"));
  });

  test("bytes: the block × the scale; a tile with none counts the chains reaching in, never 0", async () => {
    const { store } = await make();
    const r = streetTileReader(store);
    const home = store.entry(store.find(TX, TY));
    expect(r.bytes(TX, TY)).toBe(streetTileCost(home.length, home.chains));
    // One of the home tile's average chains.
    const one = Math.round(streetTileCost(home.length, home.chains) / home.chains);
    expect(one).toBeGreaterThan(0);
    // Absent, reached through W's reach.
    expect(r.bytes(TX + 1, TY)).toBe(one);
    // Present with no chain: one visitor (W is absent).
    expect(r.bytes(TX + 2, TY)).toBe(one);
    // Absent, reached through S's reach (and SW's none).
    expect(r.bytes(TX, TY + 1)).toBe(one);
    // Absent, its SW (the home) reaches east and north.
    expect(r.bytes(TX + 1, TY + 1)).toBe(one);
    expect(r.bytes(TX - 1, TY)).toBe(0);
    expect(r.bytes(TX + 5, TY)).toBe(0);
    expect(streetTileBytes(store, TX + 1, TY)).toBe(r.bytes(TX + 1, TY));
  });

  test("routingChains: chain ids, streetCm, drawn-only left out, one road per name set", async () => {
    const { store, idOf } = await make();
    const list = await routingChains(store, store.find(TX, TY));
    expect(list.map((c) => c.tlid).sort(byNum)).toEqual(
      [must(idOf.get(1), "l"), must(idOf.get(2), "s")].sort(byNum),
    );
    for (const c of list) {
      expect(c.cm).toBe(streetCm(c.pts));
      expect(c.cls).toBe("A4");
      expect(c.road).toEqual({
        name: "Main St",
        lvl: "O",
        state: "Connecticut",
        identity: "N:MAIN ST",
      });
      expect(c.ends).toEqual([0, 0]);
    }
    const [x, y] = list as [TileChain, TileChain];
    expect(x.road).toBe(y.road);
    expect(x.identities).toBe(y.identities);
  });

  test("a routable chain reaching a tile only through its south-west neighbour", async () => {
    // Home (TX, TY); runs north-east into (TX+1, TY+1). Neither (TX+1, TY)
    // nor (TX, TY+1) nor (TX+1, TY+1) is in the directory.
    const diag = chain(9, [at(TX, TY, 2400, 2400), at(TX + 1, TY + 1, 100, 100)]);
    const { store, idOf } = await handStore([
      { tx: TX, ty: TY, chains: [diag], reachE: 1, reachN: 1 },
    ]);
    const r = streetTileReader(store);
    const D = must(idOf.get(9), "diag");
    for (const [x, y] of [
      [TX + 1, TY + 1],
      [TX + 1, TY],
      [TX, TY + 1],
    ] as const) {
      expect(store.find(x, y)).toBe(-1);
      expect((await r.tile(x, y)).map((c) => c.tlid)).toEqual([D]);
    }
    const home = store.entry(store.find(TX, TY));
    expect(r.bytes(TX + 1, TY + 1)).toBe(streetTileCost(home.length, home.chains));
  });

  test("a home cache too small for two tiles still gives every tile", async () => {
    const { store, idOf } = await make();
    const r = streetTileReader(store, 64, 1);
    const L = must(idOf.get(1), "long");
    for (const tx of [TX + 3, TX, TX + 2, TX + 1])
      expect((await r.tile(tx, TY)).map((c) => c.tlid)).toContain(L);
  });

  test("a failed read is not cached", async () => {
    const { store } = await make();
    let fail = true;
    const flaky: StreetStore = {
      ...store,
      geometry: (i) => (fail ? Promise.reject(new Error("boom")) : store.geometry(i)),
      names: (i) => store.names(i),
      entry: (i) => store.entry(i),
      find: (x, y) => store.find(x, y),
      visitors: (i) => store.visitors(i),
      homeTile: (id) => store.homeTile(id),
      geometryRun: (a, b) => store.geometryRun(a, b),
    };
    const r = streetTileReader(flaky);
    let err: unknown = null;
    try {
      await r.tile(TX, TY);
    } catch (e) {
      err = e;
    }
    expect((err as Error).message).toBe("boom");
    fail = false;
    expect((await r.tile(TX, TY)).length).toBe(2);
  });
});

/** The promise rejects with an Error whose message matches. */
async function rejects(p: Promise<unknown>, re: RegExp): Promise<void> {
  let err: unknown = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(Error);
  expect(err instanceof Error ? err.message : "").toMatch(re);
}

describe("stitchEdge on a hand-made store", () => {
  // Three chains of one tile: a → b, c → b (walked reversed), and a loop at c.
  const a = at(TX, TY, 10, 10);
  const b = at(TX, TY, 60, 10);
  const c = at(TX, TY, 60, 80);
  const one = chain(1, [a, at(TX, TY, 30, 5), b]);
  const two = chain(2, [c, at(TX, TY, 70, 40), b]);
  const loop = chain(3, [c, at(TX, TY, 90, 90), at(TX, TY, 50, 95), c]);

  function graph(
    members: [number, 0 | 1][],
    ends: [[number, number], [number, number]],
    idOf: Map<number, number>,
  ): TigerGraph {
    return {
      nodeLon: Int32Array.from([ends[0][0], ends[1][0]]),
      nodeLat: Int32Array.from([ends[0][1], ends[1][1]]),
      nodeLayer: new Uint8Array(2),
      first: new Uint32Array(3),
      adjEdge: new Uint32Array(0),
      edgeA: Uint32Array.from([0]),
      edgeB: Uint32Array.from([1]),
      edgeCm: new Uint32Array(1),
      edgeRoad: new Uint32Array(1),
      geomOffset: new Float64Array(0),
      tlidFirst: Uint32Array.from([0, members.length]),
      tlids: Float64Array.from(members.map(([t]) => must(idOf.get(t), "member"))),
      memberReversed: Uint8Array.from(members.map(([, r]) => r)),
      roads: [],
    };
  }

  test("joins members in order, reversing where stored, each junction once", async () => {
    const { store, idOf } = await handStore([{ tx: TX, ty: TY, chains: [one, two, loop] }]);
    const geo = geometryCache(store);
    const line = await stitchEdge(
      store,
      graph(
        [
          [1, 0],
          [2, 1],
          [3, 0],
        ],
        [a, c],
        idOf,
      ),
      0,
      geo,
    );
    expect(line).toEqual(
      [...one.pts, two.pts[1], two.pts[0], ...loop.pts.slice(1)].map((p): [number, number] => [
        p[0],
        p[1],
      ]),
    );
    // The loop walked backwards.
    const back = await stitchEdge(store, graph([[3, 1]], [c, c], idOf), 0, geo);
    expect(back).toEqual([...loop.pts].reverse());
  });

  test("stitching reuses the geometry the tile reader decoded through the same cache", async () => {
    const { store, idOf } = await handStore([{ tx: TX, ty: TY, chains: [one, two, loop] }]);
    let reads = 0;
    const counted: StreetStore = {
      ...store,
      entry: (i) => store.entry(i),
      find: (x, y) => store.find(x, y),
      visitors: (i) => store.visitors(i),
      homeTile: (id) => store.homeTile(id),
      names: (i) => store.names(i),
      geometryRun: (x, y) => store.geometryRun(x, y),
      geometry: (i) => {
        reads++;
        return store.geometry(i);
      },
    };
    const geo = geometryCache(counted);
    const r = streetTileReader(counted, undefined, undefined, geo);
    expect((await r.tile(TX, TY)).length).toBe(3);
    expect(reads).toBe(1);
    await stitchEdge(
      counted,
      graph(
        [
          [1, 0],
          [2, 1],
        ],
        [a, c],
        idOf,
      ),
      0,
      geo,
    );
    expect(reads).toBe(1);
  });

  test("throws when members do not meet or the line misses its nodes", async () => {
    const { store, idOf } = await handStore([{ tx: TX, ty: TY, chains: [one, two, loop] }]);
    const geo = geometryCache(store);
    await rejects(
      stitchEdge(
        store,
        graph(
          [
            [1, 0],
            [2, 0],
          ],
          [a, c],
          idOf,
        ),
        0,
        geo,
      ),
      /graph edge 0: chain \d+ starts at .*not where the member before it ends/,
    );
    await rejects(
      stitchEdge(store, graph([[1, 0]], [b, a], idOf), 0, geo),
      /graph edge 0: the line starts at .*not node A/,
    );
    const g = graph([[1, 0]], [a, b], idOf);
    await rejects(
      stitchEdge(store, { ...g, memberReversed: undefined } as TigerGraph, 0, geo),
      /no member directions/,
    );
    await rejects(
      stitchEdge(store, { ...g, tlids: Float64Array.from([chainId(0, 9)]) }, 0, geo),
      /chain id/,
    );
  });
});

// A national disc has ~322k directory tiles, so its chain ids pass 2^32
// (tile index × 65,536). These tests put the store's tiles past index
// 65,535 and carry such ids through every column that holds one.
describe("chain ids past 2^32", () => {
  const FILLER = 65_600;
  const a = at(TX, TY, 10, 10);
  const b = at(TX, TY, 60, 10);
  const c = at(TX, TY, 60, 80);
  const one = chain(1, [a, at(TX, TY, 30, 5), b]);
  const two = chain(2, [c, at(TX, TY, 70, 40), b]);
  // Reaches three tiles east: a visitor of (TX+2, TY) and (TX+3, TY).
  const long = chain(4, [at(TX, TY, 10, 2000), at(TX + 3, TY, 100, 2000)]);
  let built: Promise<{ store: StreetStore; idOf: Map<number, number> }> | null = null;
  const make = () =>
    (built ??= handStore(
      [
        { tx: TX, ty: TY, chains: [one, two, long], reachE: 3 },
        { tx: TX + 2, ty: TY, chains: [] },
        { tx: TX + 3, ty: TY, chains: [] },
      ],
      [
        [TX + 2, TY, 4],
        [TX + 3, TY, 4],
      ],
      FILLER,
    ));
  const road: GraphRoad = {
    cls: "A4",
    identity: "N:MAIN ST",
    name: "Main St",
    lvl: "O",
    state: "09",
  };

  test("the store's ids are past 2^32 and name their home tile", async () => {
    const { store, idOf } = await make();
    const home = store.find(TX, TY);
    expect(home).toBeGreaterThanOrEqual(FILLER);
    for (const t of [1, 2, 4]) {
      const id = must(idOf.get(t), "id");
      expect(id).toBeGreaterThan(2 ** 32);
      expect(Math.floor(id / CHAIN_ID_STRIDE)).toBe(home);
      expect(store.homeTile(id)).toEqual([TX, TY]);
    }
  }, 60_000);

  test("visitors: the long chain is listed on the tiles it reaches and read from them", async () => {
    const { store, idOf } = await make();
    const L = must(idOf.get(4), "long");
    for (const tx of [TX + 2, TX + 3]) expect(store.visitors(store.find(tx, TY))).toEqual([L]);
    const r = streetTileReader(store);
    for (const tx of [TX + 1, TX + 2, TX + 3])
      expect((await r.tile(tx, TY)).map((x) => x.tlid)).toEqual([L]);
    const ids = (await r.tile(TX, TY)).map((x) => x.tlid).sort(byNum);
    expect(ids).toEqual([1, 2, 4].map((t) => must(idOf.get(t), "id")).sort(byNum));
  }, 60_000);

  test("graph.bin v3 members round-trip and stitch from the store", async () => {
    const { store, idOf } = await make();
    const g: TigerGraph = {
      nodeLon: Int32Array.from([a[0], c[0]]),
      nodeLat: Int32Array.from([a[1], c[1]]),
      nodeLayer: new Uint8Array(2),
      first: new Uint32Array(3),
      adjEdge: new Uint32Array(0),
      edgeA: Uint32Array.from([0]),
      edgeB: Uint32Array.from([1]),
      edgeCm: Uint32Array.from([1234]),
      edgeRoad: Uint32Array.from([0]),
      geomOffset: new Float64Array(0),
      tlidFirst: Uint32Array.from([0, 2]),
      tlids: Float64Array.from([must(idOf.get(1), "one"), must(idOf.get(2), "two")]),
      memberReversed: Uint8Array.from([0, 1]),
      roads: [road],
    };
    const back = await decodeGraph3(encodeGraph3(g, deflate));
    expect([...back.tlids]).toEqual([...g.tlids]);
    expect([...must(back.memberReversed, "reversed")]).toEqual([0, 1]);
    const edge = back.nodeLon[atIndex(back.edgeA, 0)] === a[0] ? 0 : -1;
    expect(edge).toBe(0);
    const line = await stitchEdge(store, back, 0, geometryCache(store));
    expect(line).toEqual([...one.pts, must(two.pts[1], "p"), must(two.pts[0], "p")]);
  }, 60_000);

  test("v3 address postings keep the id and place it by the store's home tile", async () => {
    const { store, idOf } = await make();
    const L = must(idOf.get(4), "long");
    const builder = new AddressShard3Builder();
    builder.add({
      core: "MAIN",
      dirp: "",
      type: "ST",
      dirs: "",
      chainId: L,
      L: [{ from: 1, to: 99, imputed: false, zip: "06417", place: "", cousub: "" }],
      R: [],
    });
    const shard = await openAddressShard(new Blob([builder.finish(deflate) as BlobPart]), (id) =>
      store.homeTile(id),
    );
    const hits = await shard.lookup("MAIN");
    expect(hits.map((h) => [h.tlid, h.tile])).toEqual([[L, [TX, TY]]]);
  }, 60_000);
});

describe("progressive route preview", () => {
  test("planTiger fires onPreview before src.line finishes stitching graph edges", async () => {
    const fx = await streetRoutingFixture(2006);
    expect(fx.graph.edgeA.length).toBeGreaterThan(10);
    const mains = fx.all
      .filter((c) => (c.cls === "A2" || c.cls === "A3") && c.road.name !== "")
      .sort((x, y) => atIndex(x.pts, 0)[0] - atIndex(y.pts, 0)[0]);
    const a = must(mains[0], "west main road");
    const b = must(mains.at(-1), "east main road");
    expect(
      haversineMeters(
        atIndex(a.pts, 0)[0] / 1e6,
        atIndex(a.pts, 0)[1] / 1e6,
        atIndex(b.pts, 0)[0] / 1e6,
        atIndex(b.pts, 0)[1] / 1e6,
      ),
    ).toBeGreaterThan(10_000);
    let stitchedCalls = 0;
    const src: TigerSource = {
      year: 2006,
      graph: fx.graph,
      tiles: {
        tile: (tx, ty) => Promise.resolve(fx.load(tx, ty)),
        bytes: (tx, ty) => fx.blockBytes.get(tileKey(tx, ty)) ?? 0,
      },
      line: (edge) => {
        stitchedCalls++;
        return Promise.resolve(must(fx.lines.get(edge), "line"));
      },
      places: { landmarks: [], localities: [] },
      highways: [],
      counters: { tilesRead: 0, bytesRead: 0 },
      openMs: 0,
      decodeMs: 0,
    };
    const previews: { coords: [number, number][]; stitchedSoFar: number }[] = [];
    const res = await planTiger(
      src,
      { states: [], cities: [] },
      {
        edition: "atlas-2006",
        stops: [
          { lon: atIndex(a.pts, 0)[0] / 1e6, lat: atIndex(a.pts, 0)[1] / 1e6, label: "Start" },
          { lon: atIndex(b.pts, 0)[0] / 1e6, lat: atIndex(b.pts, 0)[1] / 1e6, label: "End" },
        ],
        options: { objective: "quickest", avoidTolls: false, avoidFerries: false },
        trip: { departHour: 8, departMinute: 0, mpg: 25, fuelPrice: 3.5, hoursPerDay: 8 },
        roundTrip: false,
        departDate: 0,
      },
      {
        // Tight tile budget keeps the middle leg on contracted graph edges so `src.line` stitches them.
        budget: { cost: () => 1, limit: 1 },
        onPreview: (coords) => {
          previews.push({ coords, stitchedSoFar: stitchedCalls });
        },
      },
    );
    expect(res.failedLeg).toBeUndefined();
    expect(stitchedCalls).toBeGreaterThan(0);
    expect(previews).toHaveLength(1);
    const firstPreview = must(previews[0], "firstPreview");
    expect(firstPreview.stitchedSoFar).toBe(0);
    expect(firstPreview.coords.length).toBeGreaterThan(2);
    expect(
      haversineMeters(
        atIndex(a.pts, 0)[0] / 1e6,
        atIndex(a.pts, 0)[1] / 1e6,
        atIndex(firstPreview.coords, 0)[0],
        atIndex(firstPreview.coords, 0)[1],
      ),
    ).toBeLessThan(1000);
    expect(
      haversineMeters(
        atIndex(b.pts, 0)[0] / 1e6,
        atIndex(b.pts, 0)[1] / 1e6,
        must(firstPreview.coords.at(-1), "last")[0],
        must(firstPreview.coords.at(-1), "last")[1],
      ),
    ).toBeLessThan(1000);
  }, 120_000);
});
