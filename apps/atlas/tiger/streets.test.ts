import { describe, expect, test } from "bun:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { atIndex } from "../must.ts";
import { ByteWriter, chainId, hilbertIndex, writeStreetHeader } from "./codec.ts";
import type { Feature } from "./names.ts";
import { cellMicro } from "./street-length.ts";
import {
  coalesceRuns,
  encodeBucketNames,
  encodeBucketTable,
  encodeStreetDirectory,
  encodeStreetsFile,
  encodeTileGeometry,
  encodeVisitors,
  NAMES_CACHE_BUCKETS,
  openStreetStore,
  orderTileChains,
  type StreetChain,
  type StreetClass,
  type StreetDirEntry,
  type TileGeometry,
} from "./streets.ts";

const deflate = (b: Uint8Array): Uint8Array => new Uint8Array(deflateRawSync(b));
const CLASSES: StreetClass[] = [
  ["A41", "A4"],
  ["A31", "A3"],
  ["F10", null],
];
const CELLS = 2500;

/** A cell-centre point `dx, dy` cells from tile (tx, ty)'s origin. */
const at = (tx: number, ty: number, dx: number, dy: number): [number, number] => [
  cellMicro(tx * CELLS + dx),
  cellMicro(ty * CELLS + dy),
];
const feat = (name: string, type = "St"): Feature => ({ dirp: "", name, type, dirs: "" });

function chain(
  tlid: number,
  pts: [number, number][],
  extra: Partial<StreetChain> = {},
): StreetChain {
  return {
    pts,
    classIdx: 0,
    ends: [0, 0],
    primary: feat(`Road ${String(tlid)}`),
    alts: [],
    state: "09",
    tlid,
    ...extra,
  };
}

// Middlesex CT: west of Greenwich, so tx is negative.
const TX = -1450;
const TY = 830;

function handTile(): StreetChain[] {
  const p = (dx: number, dy: number) => at(TX, TY, dx, dy);
  return [
    // A loop: start = end, interior points.
    chain(100, [p(10, 10), p(40, 12), p(30, 40), p(10, 10)], {
      alts: [feat("Main", "St"), { dirp: "N", name: "Elm", type: "Ave", dirs: "W" }],
    }),
    // Shares the loop's node (a back-reference), ends on layer 1.
    chain(101, [p(10, 10), p(100, 50)], { ends: [0, 1], classIdx: 1, primary: null }),
    // Two ends in one cell, different layers: two nodes, a (0, 0) delta.
    chain(102, [p(200, 200), p(200, 200)], { ends: [0, 1], state: "" }),
    // Starts three tiles east: its Morton key saturates.
    chain(103, [p(3 * CELLS + 5, 20), p(3 * CELLS + 60, 30)], { classIdx: 2, state: "36" }),
  ];
}

function featuresEqual(a: Feature | null | undefined, b: Feature | null): void {
  expect(a ?? null).toEqual(b);
}

function chainPoints(g: TileGeometry, i: number): [number, number][] {
  const out: [number, number][] = [];
  for (let k = atIndex(g.starts, i); k < atIndex(g.starts, i + 1); k++)
    out.push([atIndex(g.coords, 2 * k), atIndex(g.coords, 2 * k + 1)]);
  return out;
}

interface FileTile {
  tx: number;
  ty: number;
  chains: StreetChain[];
  reachE?: number;
  reachN?: number;
}

/** Encode tiles (any order) into a whole file the way the builder does. */
function buildFile(
  tiles: FileTile[],
  visitors = new Map<number, number[]>(),
): { bytes: Uint8Array; ordered: StreetChain[][]; order: FileTile[] } {
  const order = [...tiles].sort((a, b) => hilbertIndex(a.tx, a.ty) - hilbertIndex(b.tx, b.ty));
  const ordered = order.map((t) => orderTileChains(t.chains, t.tx, t.ty));
  const buckets = new Map<string, { bx: number; by: number; tiles: StreetChain[][] }>();
  order.forEach((t, i) => {
    const bx = Math.floor(t.tx / 10);
    const by = Math.floor(t.ty / 10);
    const k = `${String(bx)},${String(by)}`;
    const b = buckets.get(k) ?? { bx, by, tiles: [] };
    b.tiles.push(atIndex(ordered, i));
    buckets.set(k, b);
  });
  const bytes = encodeStreetsFile(
    order.map((t, i) => ({
      tx: t.tx,
      ty: t.ty,
      block: encodeTileGeometry(t.tx, t.ty, atIndex(ordered, i), deflate),
      chains: t.chains.length,
      reachE: t.reachE ?? 0,
      reachN: t.reachN ?? 0,
    })),
    [...buckets.values()]
      .sort((a, b) => hilbertIndex(a.bx, a.by) - hilbertIndex(b.bx, b.by))
      .map((b) => ({ bx: b.bx, by: b.by, block: encodeBucketNames(b.tiles, deflate) })),
    visitors,
    deflate,
  );
  return { bytes, ordered, order };
}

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

const open = (bytes: Uint8Array) => openStreetStore(new Blob([bytes as BlobPart]), CLASSES);

describe("streets.bin", () => {
  test("a hand-made tile round-trips", async () => {
    const chains = handTile();
    const { bytes, ordered } = buildFile([{ tx: TX, ty: TY, chains, reachE: 3, reachN: 1 }]);
    const store = await open(bytes);
    expect(store.tiles).toBe(1);
    expect(store.classes).toBe(CLASSES);
    const e = store.entry(0);
    expect([e.tx, e.ty, e.chains, e.reachE, e.reachN]).toEqual([TX, TY, 4, 3, 1]);
    const g = await store.geometry(0);
    const n = await store.names(0);
    const want = atIndex(ordered, 0);
    expect(g.index).toBe(0);
    expect(g.starts.length).toBe(5);
    want.forEach((c, i) => {
      expect(chainPoints(g, i)).toEqual(c.pts);
      expect(atIndex(g.classIdx, i)).toBe(c.classIdx);
      expect(atIndex(g.ends, i)).toBe(c.ends[0] + 2 * c.ends[1]);
      featuresEqual(n.primary[i], c.primary);
      expect(n.alts[i]).toEqual(c.alts);
      expect(n.state[i]).toBe(c.state);
    });
  });

  test("a bucket's names are inflated once and kept, a bounded number of buckets", async () => {
    // Tiles in NAMES_CACHE_BUCKETS + 1 buckets, two in the first.
    const tiles: FileTile[] = [
      { tx: TX, ty: TY, chains: [chain(1, [at(TX, TY, 1, 1), at(TX, TY, 9, 9)])] },
      { tx: TX + 1, ty: TY, chains: [chain(2, [at(TX + 1, TY, 1, 1), at(TX + 1, TY, 9, 9)])] },
    ];
    for (let b = 1; b <= NAMES_CACHE_BUCKETS; b++) {
      const tx = TX + 10 * b;
      tiles.push({ tx, ty: TY, chains: [chain(10 + b, [at(tx, TY, 1, 1), at(tx, TY, 9, 9)])] });
    }
    const store = await open(buildFile(tiles).bytes);
    const first = store.find(TX, TY);
    const second = store.find(TX + 1, TY);
    const a = await store.names(first);
    // The same bucket: the same decoded block, so the same objects.
    expect(await store.names(first)).toBe(a);
    const b = await store.names(second);
    expect(b.primary[0]?.name).toBe("Road 2");
    expect(await store.names(first)).toBe(a);
    // Every other bucket pushes the first one out.
    for (let k = 1; k <= NAMES_CACHE_BUCKETS; k++) await store.names(store.find(TX + 10 * k, TY));
    const again = await store.names(first);
    expect(again).not.toBe(a);
    expect(again).toEqual(a);
  });

  test("chains come back in orderTileChains order, and chainId(index, i) names the i-th", async () => {
    const chains = handTile();
    const { bytes } = buildFile([{ tx: TX, ty: TY, chains }]);
    const order = orderTileChains(chains, TX, TY).map((c) => c.tlid);
    // Morton of the start: (10,10) for both 100 and 101 (then TLID), (200,200),
    // then the saturated far-east start last.
    expect(order).toEqual([100, 101, 102, 103]);
    const store = await open(bytes);
    const n = await store.names(0);
    order.forEach((tlid, i) => {
      expect(n.primary[i]?.name ?? null).toBe(tlid === 101 ? null : `Road ${String(tlid)}`);
      expect(store.homeTile(chainId(0, i))).toEqual([TX, TY]);
    });
  });

  test("a chain starting west or south of its home tile throws", () => {
    const c = chain(1, [at(TX, TY, -1, 0), at(TX, TY, 5, 5)]);
    expect(() => orderTileChains([c], TX, TY)).toThrow(/streets\.bin tile -1450,830/);
  });

  test("geometry refuses chains out of orderTileChains order", () => {
    const chains = orderTileChains(handTile(), TX, TY).reverse();
    expect(() => encodeTileGeometry(TX, TY, chains, deflate)).toThrow(/orderTileChains order/);
  });

  test("the same chains in any input order give the same bytes, and geometry and names stay aligned", async () => {
    const a = handTile();
    const b = [atIndex(a, 3), atIndex(a, 1), atIndex(a, 0), atIndex(a, 2)];
    const fa = buildFile([{ tx: TX, ty: TY, chains: a }]);
    const fb = buildFile([{ tx: TX, ty: TY, chains: b }]);
    expect(Buffer.from(fb.bytes).equals(Buffer.from(fa.bytes))).toBe(true);
    const store = await open(fb.bytes);
    const g = await store.geometry(0);
    const n = await store.names(0);
    for (let i = 0; i < 4; i++) {
      const src = a.find((c) => (c.primary?.name ?? null) === (n.primary[i]?.name ?? null));
      expect(chainPoints(g, i)).toEqual(src?.pts ?? []);
    }
  });

  test("the directory is in Hilbert order and find locates tiles at tx −3,600 and 1,400", async () => {
    const tiles: FileTile[] = [
      { tx: 1400, ty: 500, chains: [chain(1, [at(1400, 500, 1, 1), at(1400, 500, 9, 9)])] },
      { tx: -3600, ty: 1040, chains: [chain(2, [at(-3600, 1040, 1, 1), at(-3600, 1040, 2, 9)])] },
      { tx: TX, ty: TY, chains: handTile() },
      { tx: TX + 1, ty: TY, chains: [chain(3, [at(TX + 1, TY, 0, 0), at(TX + 1, TY, 1, 1)])] },
    ];
    const { bytes } = buildFile(tiles);
    const store = await open(bytes);
    expect(store.tiles).toBe(4);
    const hs = Array.from({ length: 4 }, (_, i) => {
      const e = store.entry(i);
      return hilbertIndex(e.tx, e.ty);
    });
    expect(hs).toEqual([...hs].sort((x, y) => x - y));
    for (const t of tiles) {
      const i = store.find(t.tx, t.ty);
      expect(i).toBeGreaterThanOrEqual(0);
      expect([store.entry(i).tx, store.entry(i).ty]).toEqual([t.tx, t.ty]);
      const g = await store.geometry(i);
      expect(chainPoints(g, 0)).toEqual(orderTileChains(t.chains, t.tx, t.ty)[0]?.pts ?? []);
    }
    expect(store.find(0, 0)).toBe(-1);
    expect(store.find(-99999, 0)).toBe(-1);
    // geometryRun reads one slice and decodes every tile in it.
    const run = await store.geometryRun(0, 3);
    expect(run.map((r) => r.index)).toEqual([0, 1, 2, 3]);
    for (let i = 0; i < 4; i++)
      expect([...atIndex(run, i).coords]).toEqual([...(await store.geometry(i)).coords]);
  });

  test("visitors round-trip", async () => {
    const tiles: FileTile[] = [
      { tx: TX, ty: TY, chains: handTile() },
      { tx: TX + 1, ty: TY, chains: [chain(3, [at(TX + 1, TY, 0, 0), at(TX + 1, TY, 1, 1)])] },
    ];
    const { order } = buildFile(tiles);
    const home = order.findIndex((t) => t.tx === TX);
    const other = 1 - home;
    const visitors = new Map<number, number[]>([[other, [chainId(home, 3), chainId(home, 0)]]]);
    const store = await open(buildFile(tiles, visitors).bytes);
    expect(store.visitors(other)).toEqual([chainId(home, 0), chainId(home, 3)]);
    expect(store.visitors(home)).toEqual([]);
    expect(store.homeTile(chainId(home, 3))).toEqual([TX, TY]);
  });

  test("coalesceRuns joins runs a gap of missing tiles apart", () => {
    expect(coalesceRuns([1, 2, 3, 7, 8], 1)).toEqual([
      [1, 3],
      [7, 8],
    ]);
    // One missing tile (2) between 1 and 3 is within a gap of 1.
    expect(coalesceRuns([3, 1], 1)).toEqual([[1, 3]]);
    expect(coalesceRuns([1, 3], 0)).toEqual([
      [1, 1],
      [3, 3],
    ]);
    expect(coalesceRuns([], 4)).toEqual([]);
  });

  describe("corrupt or foreign bytes name the file and the tile", () => {
    test("an unknown codec byte", async () => {
      const { bytes } = buildFile([{ tx: TX, ty: TY, chains: handTile() }]);
      const bad = bytes.slice();
      bad[8] = 1;
      await rejects(open(bad), /streets\.bin: codec 1/);
    });

    test("a wrong magic, and a wrong tile size", async () => {
      const { bytes } = buildFile([{ tx: TX, ty: TY, chains: handTile() }]);
      const magic = bytes.slice();
      magic[3] = "2".charCodeAt(0);
      await rejects(open(magic), /streets\.bin: magic ATS2/);
      const micro = bytes.slice();
      new DataView(micro.buffer).setUint32(12, 25_000, true);
      await rejects(open(micro), /streets\.bin: tileMicro 25000/);
    });

    test("a truncated geometry block (cut columns, and a cut deflate stream)", async () => {
      const ordered = orderTileChains(handTile(), TX, TY);
      const good = encodeTileGeometry(TX, TY, ordered, deflate);
      const raw = new Uint8Array(inflateRawSync(good));
      const cutColumns = deflate(raw.subarray(0, raw.length - 3));
      const cutStream = good.subarray(0, Math.floor(good.length / 2));
      const names = encodeBucketNames([ordered], deflate);
      for (const block of [cutColumns, cutStream]) {
        const bytes = encodeStreetsFile(
          [{ tx: TX, ty: TY, block, chains: 4, reachE: 0, reachN: 0 }],
          [{ bx: Math.floor(TX / 10), by: Math.floor(TY / 10), block: names }],
          new Map(),
          deflate,
        );
        const store = await open(bytes);
        await rejects(store.geometry(0), /streets\.bin tile -1450,830/);
        await rejects(store.geometryRun(0, 0), /streets\.bin tile -1450,830/);
      }
    });

    test("a chain count the names block disagrees with", async () => {
      const ordered = orderTileChains(handTile(), TX, TY);
      const bytes = encodeStreetsFile(
        [
          {
            tx: TX,
            ty: TY,
            block: encodeTileGeometry(TX, TY, ordered, deflate),
            chains: 3,
            reachE: 0,
            reachN: 0,
          },
        ],
        [
          {
            bx: Math.floor(TX / 10),
            by: Math.floor(TY / 10),
            block: encodeBucketNames([ordered], deflate),
          },
        ],
        new Map(),
        deflate,
      );
      const store = await open(bytes);
      await rejects(store.names(0), /streets\.bin tile -1450,830 names: names hold 4/);
      await rejects(store.geometry(0), /streets\.bin tile -1450,830/);
    });

    test("a directory entry past the Blob's end", async () => {
      const ordered = orderTileChains(handTile(), TX, TY);
      const block = encodeTileGeometry(TX, TY, ordered, deflate);
      const entries: StreetDirEntry[] = [
        {
          tx: TX,
          ty: TY,
          offset: 52,
          length: block.length + 5000,
          chains: 4,
          reachE: 0,
          reachN: 0,
        },
      ];
      const dir = encodeStreetDirectory(entries, deflate);
      const table = encodeBucketTable([], deflate);
      const vis = encodeVisitors(new Map(), deflate);
      const head = new Uint8Array(52);
      head.set(writeStreetHeader("ATS1"));
      const v = new DataView(head.buffer);
      v.setUint32(12, 50_000, true);
      v.setUint32(16, 10, true);
      v.setUint32(20, 20, true);
      const dirOffset = 52 + block.length;
      v.setUint32(24, dirOffset, true);
      v.setUint32(32, dir.length, true);
      v.setUint32(36, dirOffset + dir.length, true);
      v.setUint32(44, table.length, true);
      v.setUint32(48, vis.length, true);
      const bytes = new Uint8Array([...head, ...block, ...dir, ...table, ...vis]);
      await rejects(open(bytes), /streets\.bin tile -1450,830: block .* past the end/);
    });

    test("a section past the Blob's end", async () => {
      const { bytes } = buildFile([{ tx: TX, ty: TY, chains: handTile() }]);
      await rejects(open(bytes.subarray(0, bytes.length - 4)), /streets\.bin .*past the end/);
    });
  });

  test("encoders refuse what the format cannot hold", () => {
    const p = (dx: number, dy: number) => at(TX, TY, dx, dy);
    expect(() =>
      encodeTileGeometry(TX, TY, [chain(1, [[p(1, 1)[0] + 1, p(1, 1)[1]], p(2, 2)])], deflate),
    ).toThrow(/not a q-cell centre/);
    expect(() =>
      encodeTileGeometry(TX, TY, [chain(1, [p(1, 1), p(2, 2)], { classIdx: 256 })], deflate),
    ).toThrow(/class index 256/);
    expect(() =>
      encodeBucketNames([[chain(1, [p(1, 1), p(2, 2)], { primary: feat("A|B") })]], deflate),
    ).toThrow(/contains "\|"/);
  });
});

/** A file from raw sections: one geometry block, then the directory, table and visitors given. */
function assemble(
  block: Uint8Array,
  dir: Uint8Array,
  table: Uint8Array,
  vis: Uint8Array,
): Uint8Array {
  const head = new Uint8Array(52);
  head.set(writeStreetHeader("ATS1"));
  const v = new DataView(head.buffer);
  v.setUint32(12, 50_000, true);
  v.setUint32(16, 10, true);
  v.setUint32(20, 20, true);
  const dirOffset = 52 + block.length;
  v.setUint32(24, dirOffset, true);
  v.setUint32(32, dir.length, true);
  v.setUint32(36, dirOffset + dir.length, true);
  v.setUint32(44, table.length, true);
  v.setUint32(48, vis.length, true);
  return new Uint8Array([...head, ...block, ...dir, ...table, ...vis]);
}

/** A raw geometry block: the five columns, each given as its bytes. */
function rawBlock(cols: ((w: ByteWriter) => void)[]): Uint8Array {
  const out = new ByteWriter();
  for (const fill of cols) {
    const w = new ByteWriter();
    fill(w);
    const b = w.finish();
    out.uvarint(b.length).bytes(b);
  }
  return deflate(out.finish());
}

/** A one-chain tile's directory (its block at 52), deflated, with `chains` as given. */
function oneTileDir(blockLength: number, chains: number): Uint8Array {
  const w = new ByteWriter().uvarint(1).svarint(TX).svarint(TY).uvarint(52).uvarint(blockLength);
  return deflate(w.uvarint(chains).u8(0).finish());
}

describe("streets.bin hardening (Task 3 review)", () => {
  test("a directory chain count over the limit is refused before allocating", async () => {
    const block = rawBlock([() => {}, () => {}, () => {}, () => {}, () => {}]);
    const bytes = assemble(
      block,
      oneTileDir(block.length, 70_000),
      encodeBucketTable([], deflate),
      encodeVisitors(new Map(), deflate),
    );
    await rejects(open(bytes), /streets\.bin tile -1450,830: 70000 chains is over the limit/);
  });

  test("an interior point count the pts column cannot hold is refused before allocating", async () => {
    const block = rawBlock([
      (w) => w.svarint(0).svarint(0).svarint(1).svarint(1),
      (w) => w.uvarint(0).uvarint(0),
      (w) => w.uvarint(0),
      (w) => w.uvarint(2 ** 40),
      (w) => w.svarint(1).svarint(1),
    ]);
    const bytes = assemble(
      block,
      oneTileDir(block.length, 1),
      encodeBucketTable([], deflate),
      encodeVisitors(new Map(), deflate),
    );
    const store = await open(bytes);
    await rejects(store.geometry(0), /streets\.bin tile -1450,830: \d+ interior points do not fit/);
  });

  test("a class index past 255 is refused even when the table is longer", async () => {
    const block = rawBlock([
      (w) => w.svarint(0).svarint(0).svarint(1).svarint(1),
      (w) => w.uvarint(0).uvarint(0),
      (w) => w.uvarint(300 * 4),
      (w) => w.uvarint(0),
      () => {},
    ]);
    const bytes = assemble(
      block,
      oneTileDir(block.length, 1),
      encodeBucketTable([], deflate),
      encodeVisitors(new Map(), deflate),
    );
    const many: StreetClass[] = Array.from({ length: 400 }, (_, i) => [`X${String(i)}`, null]);
    const store = await openStreetStore(new Blob([bytes as BlobPart]), many);
    await rejects(store.geometry(0), /class index 300 is past the class table/);
  });

  test("a bucket listed twice is refused by the encoder and the reader", async () => {
    const row = { bx: Math.floor(TX / 10), by: Math.floor(TY / 10), length: 0 };
    expect(() => encodeBucketTable([row, row], deflate)).toThrow(/bucket -145,83 is listed twice/);
    const table = deflate(
      new ByteWriter()
        .uvarint(2)
        .svarint(row.bx)
        .svarint(row.by)
        .uvarint(0)
        .svarint(0)
        .svarint(0)
        .uvarint(0)
        .finish(),
    );
    const block = rawBlock([() => {}, () => {}, () => {}, () => {}, () => {}]);
    const bytes = assemble(
      block,
      oneTileDir(block.length, 0),
      table,
      encodeVisitors(new Map(), deflate),
    );
    await rejects(open(bytes), /streets\.bin bucket table: bucket -145,83 is listed twice/);
  });

  test("visitor keys and chain ids are checked against the directory", async () => {
    const tile = { tx: TX, ty: TY, chains: handTile() };
    const pastTiles = buildFile([tile], new Map([[5, [chainId(0, 0)]]])).bytes;
    await rejects(open(pastTiles), /streets\.bin visitors: tile index 5 is past 1 tiles/);
    const pastChains = buildFile([tile], new Map([[0, [chainId(0, 9)]]])).bytes;
    await rejects(
      open(pastChains),
      /streets\.bin visitors of tile -1450,830: chain id \d+ names chain 9 of 4/,
    );
    const store = await open(buildFile([tile]).bytes);
    expect(() => store.homeTile(chainId(0, 9))).toThrow(/names chain 9 of 4/);
    expect(() => store.homeTile(chainId(3, 0))).toThrow(/names tile 3 of 1/);
    expect(store.homeTile(chainId(0, 3))).toEqual([TX, TY]);
  });

  test("find answers -1 off the Hilbert grid without hiding other errors", async () => {
    const store = await open(buildFile([{ tx: TX, ty: TY, chains: handTile() }]).bytes);
    expect(store.find(TX, TY)).toBe(0);
    expect(store.find(1e6, 0)).toBe(-1);
    expect(store.find(0.5, 0)).toBe(-1);
    expect(store.find(TX + 1, TY)).toBe(-1);
  });
});
