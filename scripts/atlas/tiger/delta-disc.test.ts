import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { deflateRawSync, gzipSync } from "node:zlib";
import { atIndex, must } from "../../../apps/atlas/must.ts";
import { tigerMeta } from "../../../apps/atlas/editions.ts";
import { openStreetDrawer } from "../../../apps/atlas/street-worker.ts";
import { openMatchReader } from "../../../apps/atlas/match-store.ts";
import { hilbertIndex } from "../../../apps/atlas/tiger/codec.ts";
import { emptyGraph, TILE_DEG } from "../../../apps/atlas/tiger/format.ts";
import { encodeGraph3 } from "../../../apps/atlas/tiger/graph3.ts";
import { encodeLines } from "../../../apps/atlas/tiger/lines.ts";
import type { Feature } from "../../../apps/atlas/tiger/names.ts";
import { openTigerSource } from "../../../apps/atlas/tiger/plan.ts";
import {
  openStreetStore,
  orderTileChains,
  encodeBucketNames,
  encodeStreetsFile,
  encodeTileGeometry,
  type StreetChain,
  type StreetClass,
} from "../../../apps/atlas/tiger/streets.ts";
import { cellMicro } from "../../../apps/atlas/tiger/street-length.ts";
import { openDeltaStreetStore } from "../../../apps/atlas/tiger/streets-delta.ts";
import { buildIso } from "../../lib/iso-builder.ts";
import { buildDeltaDiscBytes } from "../build-delta-disc.mjs";
import { isoMeta, isoReader, tigerFilesFromIso } from "./iso-files.ts";

const deflate = (b: Uint8Array): Uint8Array => new Uint8Array(deflateRawSync(b));
const gzip = (obj: unknown): Uint8Array =>
  new Uint8Array(gzipSync(Buffer.from(JSON.stringify(obj))));
const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

const CLASSES: StreetClass[] = [
  ["A41", "A4"],
  ["A31", "A3"],
];
const CELLS = 2500;
const at = (tx: number, ty: number, dx: number, dy: number): [number, number] => [
  cellMicro(tx * CELLS + dx),
  cellMicro(ty * CELLS + dy),
];
const feat = (name: string, type = "St"): Feature => ({ dirp: "", name, type, dirs: "" });

function makeStreetBin(
  tiles: readonly { tx: number; ty: number; chains: StreetChain[] }[],
): Uint8Array {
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
  return encodeStreetsFile(
    order.map((t, i) => ({
      tx: t.tx,
      ty: t.ty,
      block: encodeTileGeometry(t.tx, t.ty, atIndex(ordered, i), deflate),
      chains: t.chains.length,
      reachE: 0,
      reachN: 0,
    })),
    [...buckets.values()]
      .sort((a, b) => hilbertIndex(a.bx, a.by) - hilbertIndex(b.bx, b.by))
      .map((b) => ({ bx: b.bx, by: b.by, block: encodeBucketNames(b.tiles, deflate) })),
    new Map(),
    deflate,
  );
}

function makeStandaloneStreetIso(
  year: number,
  tiles: readonly { tx: number; ty: number; chains: StreetChain[] }[],
  addressBytes: Uint8Array,
): Uint8Array {
  const streets = makeStreetBin(tiles);
  const graph = encodeGraph3(emptyGraph(), deflate);
  const lines = encodeLines(emptyGraph(), () => [], deflate);
  const places = gzip({
    localities: [],
    counties: { "09007": "Middlesex" },
    zips: {},
    landmarks: [],
  });
  const highways = gzip([]);
  const meta = {
    format: "street",
    routing: 1,
    tiger: {
      year,
      tileDeg: TILE_DEG,
      bucketDeg: 0.5,
      q: 20,
      streets: "/streets.bin",
      graph: "/routing/graph.bin",
      lines: "/routing/lines.bin",
      places: "/find/places.json.gz",
      highways: "/find/highways.json.gz",
      address: "/address/{ss}.bin",
      states: ["09"],
      classes: CLASSES,
    },
  };
  return buildIso({
    volumeLabel: `Atlas Data ${String(year)}`,
    files: {
      "/meta.json": gzip(meta),
      "/streets.bin": streets,
      "/routing/graph.bin": graph,
      "/routing/lines.bin": lines,
      "/find/places.json.gz": places,
      "/find/highways.json.gz": highways,
      "/address/09.bin": addressBytes,
    },
    joliet: true,
    rockRidge: true,
  });
}

describe("delta disc builder & runtime integration", () => {
  test("builds deterministic street-delta ISO and opens cleanly across drawer, match reader, and planner", async () => {
    const sharedAddr = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const unchangedTile = {
      tx: -1460,
      ty: 830,
      chains: [
        {
          pts: [at(-1460, 830, 10, 10), at(-1460, 830, 80, 30)],
          classIdx: 0,
          ends: [0, 0] as [0 | 1, 0 | 1],
          primary: feat("High", "St"),
          alts: [],
          state: "09",
          tlid: 101,
        },
      ],
    };
    const baseIso = makeStandaloneStreetIso(
      2010,
      [
        unchangedTile,
        {
          tx: -1440,
          ty: 830,
          chains: [
            {
              pts: [at(-1440, 830, 20, 20), at(-1440, 830, 70, 20)],
              classIdx: 0,
              ends: [0, 0],
              primary: feat("Old", "Rd"),
              alts: [],
              state: "09",
              tlid: 202,
            },
          ],
        },
      ],
      sharedAddr,
    );
    const targetIso = makeStandaloneStreetIso(
      2011,
      [
        unchangedTile,
        {
          tx: -1440,
          ty: 830,
          chains: [
            {
              pts: [at(-1440, 830, 20, 20), at(-1440, 830, 90, 60)],
              classIdx: 1,
              ends: [0, 0],
              primary: feat("New", "Blvd"),
              alts: [],
              state: "09",
              tlid: 202,
            },
          ],
        },
      ],
      sharedAddr,
    );

    const a = await buildDeltaDiscBytes({
      baseIso,
      targetIso,
      baseId: "atlas-2010",
      baseSha256: sha256(baseIso),
      verify: true,
    });
    const b = await buildDeltaDiscBytes({
      baseIso,
      targetIso,
      baseId: "atlas-2010",
      baseSha256: sha256(baseIso),
      verify: true,
    });
    expect(sha256(a.iso)).toBe(sha256(b.iso));
    expect(a.report.streets.unchangedTiles).toBe(1);
    expect(a.report.streets.changedTiles).toBe(1);

    const reader = await isoReader(a.iso);
    const meta = isoMeta(reader);
    const parsedMeta = tigerMeta(meta);
    expect(parsedMeta?.format).toBe("street-delta");
    expect(parsedMeta?.delta?.unchanged).toContain("/address/09.bin");
    expect(() => reader("/address/09.bin")).toThrow(/not on the disc/);
    expect(() => reader("/streets.bin")).toThrow(/not on the disc/);

    // Trying to open street-delta without its base ISO fails loudly:
    let err: unknown = null;
    try {
      await tigerFilesFromIso(a.iso);
    } catch (e) {
      err = e;
    }
    expect(err instanceof Error ? err.message : "").toMatch(/requires base disc files/);

    // Opening (deltaIso, baseIso) gives full parity with the standalone target ISO:
    const targetFiles = await tigerFilesFromIso(targetIso);
    const deltaFiles = await tigerFilesFromIso(a.iso, baseIso);
    expect(deltaFiles.format).toBe("street-delta");
    expect(
      new Uint8Array(await must(deltaFiles.address["09"], "address shard 09").arrayBuffer()),
    ).toEqual(sharedAddr);

    const targetStore = await openStreetStore(targetFiles.streets, targetFiles.classes);
    const deltaStore = await openDeltaStreetStore(
      deltaFiles.streets,
      must(deltaFiles.streetsDelta, "streetsDelta"),
      deltaFiles.classes,
    );
    expect(deltaStore.tiles).toBe(targetStore.tiles);

    const targetDrawer = await openStreetDrawer(targetFiles);
    const deltaDrawer = await openStreetDrawer(deltaFiles);
    const viewBox: [number, number, number, number] = [-73.5, 41.2, -71.8, 41.9];
    const targetView = await targetDrawer.view(viewBox, 14);
    const deltaView = await deltaDrawer.view(viewBox, 14);
    expect(deltaView?.batches).toEqual(targetView?.batches);
    expect(deltaView?.roadLabels).toEqual(targetView?.roadLabels);

    const matchReader = await openMatchReader(deltaFiles);
    expect(await matchReader.tile(-1440, 830)).not.toEqual([]);
    const source = await openTigerSource(deltaFiles);
    expect(source.year).toBe(2011);
  });
});
