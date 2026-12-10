import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { atIndex } from "../must.ts";
import { chainId, hilbertIndex } from "./codec.ts";
import type { Feature } from "./names.ts";
import { cellMicro } from "./street-length.ts";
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
import {
  applyStreetsDelta,
  buildStreetsDelta,
  openDeltaStreetStore,
  STREETS_DELTA_HEADER_BYTES,
} from "./streets-delta.ts";

const deflate = (b: Uint8Array): Uint8Array => new Uint8Array(deflateRawSync(b));
const CLASSES: StreetClass[] = [
  ["A41", "A4"],
  ["A31", "A3"],
  ["F10", null],
];
const CELLS = 2500;

const at = (tx: number, ty: number, dx: number, dy: number): [number, number] => [
  cellMicro(tx * CELLS + dx),
  cellMicro(ty * CELLS + dy),
];
const feat = (name: string, type = "St"): Feature => ({ dirp: "", name, type, dirs: "" });

function makeChain(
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

interface TileSpec {
  tx: number;
  ty: number;
  chains: StreetChain[];
  reachE?: number;
  reachN?: number;
}

function encodeSpec(
  tiles: readonly TileSpec[],
  visitors = new Map<number, number[]>(),
): { bytes: Uint8Array; order: TileSpec[] } {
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
  return { bytes, order };
}

async function assertStoreParity(deltaStore: StreetStore, targetStore: StreetStore): Promise<void> {
  expect(deltaStore.tiles).toBe(targetStore.tiles);
  expect(deltaStore.classes).toBe(targetStore.classes);

  for (let i = 0; i < targetStore.tiles; i++) {
    const te = targetStore.entry(i);
    expect(deltaStore.entry(i)).toEqual(te);
    expect(deltaStore.find(te.tx, te.ty)).toBe(i);
    expect(deltaStore.visitors(i)).toEqual(targetStore.visitors(i));

    const dg = await deltaStore.geometry(i);
    const tg = await targetStore.geometry(i);
    expect(dg).toEqual(tg);

    const dn = await deltaStore.names(i);
    const tn = await targetStore.names(i);
    expect(dn.primary).toEqual(tn.primary);
    expect(dn.alts).toEqual(tn.alts);
    expect(dn.state).toEqual(tn.state);
  }

  expect(deltaStore.find(-9999, -9999)).toBe(-1);

  if (targetStore.tiles > 0) {
    const fullRun = await deltaStore.geometryRun(0, targetStore.tiles - 1);
    const targetFullRun = await targetStore.geometryRun(0, targetStore.tiles - 1);
    expect(fullRun).toEqual(targetFullRun);

    const oddRun = await deltaStore.geometryRun(0, targetStore.tiles - 1, (idx) => idx % 2 === 1);
    const targetOddRun = await targetStore.geometryRun(
      0,
      targetStore.tiles - 1,
      (idx) => idx % 2 === 1,
    );
    expect(oddRun).toEqual(targetOddRun);
  }
}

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

describe("streets-delta (ATD1)", () => {
  test("round-trips unchanged, modified, added, and removed tiles + cross-tile visitors", async () => {
    // Bucket (-145, 83): two tiles (-1450, 830) unchanged and (-1449, 830) removed in target.
    // Wait: let's put an unchanged bucket (-146, 83) AND a mixed bucket (-145, 83)!
    const baseTiles: TileSpec[] = [
      // Unchanged tile in unchanged bucket (-146, 83)
      {
        tx: -1460,
        ty: 830,
        reachE: 1,
        reachN: 0,
        chains: [makeChain(1, [at(-1460, 830, 10, 10), at(-1460, 830, 80, 20)])],
      },
      // Removed tile in bucket (-147, 83)
      {
        tx: -1470,
        ty: 830,
        chains: [makeChain(2, [at(-1470, 830, 5, 5), at(-1470, 830, 25, 25)])],
      },
      // Unchanged tile in bucket (-145, 83), while neighbor (-1449, 830) in SAME bucket changes!
      {
        tx: -1450,
        ty: 830,
        chains: [makeChain(3, [at(-1450, 830, 15, 15), at(-1450, 830, 45, 15)])],
      },
      // Modified tile in bucket (-145, 83)
      {
        tx: -1449,
        ty: 830,
        chains: [makeChain(4, [at(-1449, 830, 20, 20), at(-1449, 830, 60, 20)])],
      },
    ];

    const targetTiles: TileSpec[] = [
      // Exact unchanged tile (-1460, 830)
      {
        tx: -1460,
        ty: 830,
        reachE: 1,
        reachN: 0,
        chains: [makeChain(1, [at(-1460, 830, 10, 10), at(-1460, 830, 80, 20)])],
      },
      // Exact unchanged tile (-1450, 830), even though bucket (-145, 83) changed because (-1449, 830) changed
      {
        tx: -1450,
        ty: 830,
        chains: [makeChain(3, [at(-1450, 830, 15, 15), at(-1450, 830, 45, 15)])],
      },
      // Modified geometry + renamed road in (-1449, 830)
      {
        tx: -1449,
        ty: 830,
        reachE: 2,
        chains: [
          makeChain(4, [at(-1449, 830, 20, 20), at(-1449, 830, 90, 50)], {
            classIdx: 1,
            primary: feat("Updated", "Ave"),
            alts: [feat("Old 4", "St")],
          }),
        ],
      },
      // Newly added tile in a new bucket (-144, 83)
      {
        tx: -1440,
        ty: 830,
        chains: [makeChain(5, [at(-1440, 830, 10, 10), at(-1440, 830, 50, 40)], { state: "44" })],
      },
    ];

    const base = encodeSpec(baseTiles);
    // Find target tile indices in Hilbert order for visitor wiring:
    const targetOrder = [...targetTiles].sort(
      (a, b) => hilbertIndex(a.tx, a.ty) - hilbertIndex(b.tx, b.ty),
    );
    const t0Idx = targetOrder.findIndex((t) => t.tx === -1460);
    const tLastIdx = targetOrder.findIndex((t) => t.tx === -1440);
    const visitors = new Map<number, number[]>([[tLastIdx, [chainId(t0Idx, 0)]]]);
    const target = encodeSpec(targetTiles, visitors);

    const { delta, stats } = await buildStreetsDelta(base.bytes, target.bytes, deflate);
    expect(stats).toMatchObject({
      baseTiles: 4,
      targetTiles: 4,
      unchangedTiles: 2,
      changedTiles: 1,
      addedTiles: 1,
      removedTiles: 1,
      unchangedBuckets: 1,
      changedBuckets: 2,
      baseBytes: base.bytes.length,
      targetBytes: target.bytes.length,
      deltaBytes: delta.length,
    });

    const rebuilt = await applyStreetsDelta(base.bytes, delta, deflate);
    expect(rebuilt).toEqual(target.bytes);

    const targetStore = await openStreetStore(new Blob([target.bytes as BlobPart]), CLASSES);
    const deltaStore = await openDeltaStreetStore(
      new Blob([base.bytes as BlobPart]),
      new Blob([delta as BlobPart]),
      CLASSES,
    );
    await assertStoreParity(deltaStore, targetStore);
    expect(deltaStore.homeTile(chainId(t0Idx, 0))).toEqual([-1460, 830]);
  });

  test("rejects wrong magic, truncated header, base size mismatch, and missing base tile", async () => {
    const base = encodeSpec([
      { tx: -1450, ty: 830, chains: [makeChain(1, [at(-1450, 830, 1, 1), at(-1450, 830, 9, 9)])] },
    ]);
    const target = encodeSpec([
      { tx: -1450, ty: 830, chains: [makeChain(1, [at(-1450, 830, 1, 1), at(-1450, 830, 9, 9)])] },
    ]);
    const { delta } = await buildStreetsDelta(base.bytes, target.bytes, deflate);

    await rejects(
      openDeltaStreetStore(
        new Blob([base.bytes as BlobPart]),
        new Blob([delta.subarray(0, STREETS_DELTA_HEADER_BYTES - 1) as BlobPart]),
        CLASSES,
      ),
      /truncated header/,
    );

    const badMagic = delta.slice();
    badMagic[3] = "X".charCodeAt(0);
    await rejects(
      openDeltaStreetStore(
        new Blob([base.bytes as BlobPart]),
        new Blob([badMagic as BlobPart]),
        CLASSES,
      ),
      /magic/,
    );

    // A valid streets.bin of a different byte length triggers base size mismatch cleanly:
    const otherBase = encodeSpec([
      {
        tx: -1450,
        ty: 830,
        chains: [makeChain(1, [at(-1450, 830, 1, 1), at(-1450, 830, 99, 99)], { state: "44" })],
      },
      { tx: -1449, ty: 830, chains: [makeChain(2, [at(-1449, 830, 1, 1), at(-1449, 830, 9, 9)])] },
    ]);
    await rejects(
      openDeltaStreetStore(
        new Blob([otherBase.bytes as BlobPart]),
        new Blob([delta as BlobPart]),
        CLASSES,
      ),
      /base streets\.bin size/,
    );

    // A valid base missing tile (-1450, 830) of equal total byte length fails on missing tile lookup:
    const diffBase = encodeSpec([
      {
        tx: -1449,
        ty: 830,
        chains: [makeChain(1, [at(-1449, 830, 1, 1), at(-1449, 830, 9, 9)])],
      },
    ]);
    expect(diffBase.bytes.length).toBe(base.bytes.length);
    await rejects(applyStreetsDelta(diffBase.bytes, delta, deflate), /missing in base/);
  });
});
