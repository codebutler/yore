// The disc's routing codecs (apps/atlas/tiger/format.ts): graph, lines,
// local tiles and address shards round-trip exactly.

import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import {
  addressShardReader,
  chainCm,
  FORMAT_VERSION,
  decodeGraph,
  decodeLine,
  AddressShardBuilder,
  encodeAddressShard,
  encodeGraph,
  encodeLine,
  encodeTiles,
  tileDirectory,
  findNode,
  NO_IDENTITY,
  tileChains,
  tileKey,
  tileOf,
  tileReader,
  uniqueChains,
  type AddressEntry,
  type TigerGraph,
} from "./format.ts";
import type { TopoChain } from "./topology.ts";

const gzip = (b: Uint8Array): Uint8Array => gzipSync(b, { level: 9 });

/** mulberry32: a seeded generator, so a failure reproduces. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A small graph: three nodes sorted by (lon, lat, layer), two edges. */
function sampleGraph(): TigerGraph {
  return {
    nodeLon: Int32Array.from([-72555679, -72555679, -72553469]),
    nodeLat: Int32Array.from([41319220, 41319220, 41317313]),
    nodeLayer: Uint8Array.from([0, 1, 0]),
    first: Uint32Array.from([0, 1, 2, 4]),
    adjEdge: Uint32Array.from([0, 1, 0, 1]),
    edgeA: Uint32Array.from([2, 2]),
    edgeB: Uint32Array.from([0, 1]),
    edgeCm: Uint32Array.from([29150, 123425]),
    edgeRoad: Uint32Array.from([0, 1]),
    geomOffset: Float64Array.from([8, 20, 41]),
    tlidFirst: Uint32Array.from([0, 1, 3]),
    tlids: Float64Array.from([113891510, 4_300_000_001, 113876044]),
    roads: [
      { cls: "A3", identity: "N:COW HILL RD", name: "Cow Hill Rd", lvl: "O", state: "Connecticut" },
      { cls: "ramp", identity: NO_IDENTITY, name: "", alt: "I-95", lvl: "I" },
    ],
  };
}

describe("graph", () => {
  test("graph round-trip", () => {
    const g = sampleGraph();
    const bytes = encodeGraph(g);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("ATG1");
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true)).toBe(FORMAT_VERSION);
    const back = decodeGraph(bytes.slice().buffer);
    expect(back).toEqual(g);
    // Encoding is deterministic.
    expect(encodeGraph(back)).toEqual(bytes);
  });

  test("an unknown magic or version is refused", () => {
    const bytes = encodeGraph(sampleGraph());
    const bad = bytes.slice();
    bad[0] = 0x58;
    expect(() => decodeGraph(bad.buffer)).toThrow();
    const v2 = bytes.slice();
    new DataView(v2.buffer).setUint32(4, FORMAT_VERSION + 1, true);
    expect(() => decodeGraph(v2.buffer)).toThrow();
  });

  test("a corrupt structure is refused", () => {
    const bytes = encodeGraph(sampleGraph());
    // Header shorter than 32 bytes.
    expect(() => decodeGraph(bytes.slice(0, 20).buffer)).toThrow("graph.bin: truncated");
    // A count: the adjacency length (header byte 16) no longer 2 × edges.
    const count = bytes.slice();
    new DataView(count.buffer).setUint32(16, 3, true);
    expect(() => decodeGraph(count.buffer)).toThrow(/graph\.bin/);
    // An index: an edge naming a node past the end.
    const g = sampleGraph();
    g.edgeB[1] = 7;
    expect(() => decodeGraph(encodeGraph(g).slice().buffer)).toThrow("names a node past 3");
    const r = sampleGraph();
    r.edgeRoad[0] = 2;
    expect(() => decodeGraph(encodeGraph(r).slice().buffer)).toThrow("names road 2 of 2");
    const f = sampleGraph();
    f.first[1] = 3;
    expect(() => decodeGraph(encodeGraph(f).slice().buffer)).toThrow("not monotone");
    const t = sampleGraph();
    t.tlidFirst[2] = 2;
    expect(() => decodeGraph(encodeGraph(t).slice().buffer)).toThrow("tlidFirst[m]");
    // Trailing bytes after the roads.
    const long = new Uint8Array(bytes.length + 1);
    long.set(bytes);
    expect(() => decodeGraph(long.buffer)).toThrow("trailing bytes");
  });

  test("findNode", () => {
    const g = sampleGraph();
    expect(findNode(g, -72555679, 41319220, 0)).toBe(0);
    expect(findNode(g, -72555679, 41319220, 1)).toBe(1);
    expect(findNode(g, -72553469, 41317313, 0)).toBe(2);
    expect(findNode(g, -72553469, 41317313, 1)).toBe(-1);
    expect(findNode(g, -72553469, 41317314, 0)).toBe(-1);
    expect(findNode(g, -80000000, 0, 0)).toBe(-1);
    expect(findNode(g, -70000000, 0, 0)).toBe(-1);
  });
});

describe("line codec", () => {
  test("line codec", () => {
    const r = rng(1992);
    const lines: [number, number][][] = [
      [],
      [[0, 0]],
      [
        [-180_000_000, -90_000_000],
        [180_000_000, 90_000_000],
        [-180_000_000, 90_000_000],
      ],
    ];
    for (let i = 0; i < 10_000; i++) {
      const n = 1 + Math.floor(r() * 40);
      const line: [number, number][] = [];
      let lon = Math.round((r() * 2 - 1) * 180e6);
      let lat = Math.round((r() * 2 - 1) * 90e6);
      for (let k = 0; k < n; k++) {
        const big = r() < 0.05;
        lon = Math.max(
          -180e6,
          Math.min(180e6, lon + Math.round((r() * 2 - 1) * (big ? 1e8 : 2000))),
        );
        lat = Math.max(-90e6, Math.min(90e6, lat + Math.round((r() * 2 - 1) * (big ? 5e7 : 2000))));
        line.push([lon, lat]);
      }
      lines.push(line);
    }
    for (const line of lines) expect(decodeLine(encodeLine(line))).toEqual(line);
    // The point count is checked.
    const one = encodeLine([[5, 6]]);
    expect(() => decodeLine(one.subarray(0, one.length - 1))).toThrow("truncated");
    const extra = new Uint8Array(one.length + 2);
    extra.set(one);
    expect(() => decodeLine(extra)).toThrow("bytes after 1 points");
  });
});

function chain(
  tlid: number,
  pts: [number, number][],
  cls: TopoChain["cls"],
  road: TopoChain["road"],
  identities: string[],
): TopoChain {
  return { tlid, cls, identities, pts, ends: [0, cls === "A1" ? 1 : 0], road };
}

describe("tiles", () => {
  test("tileOf bins integer µdeg exactly", () => {
    expect(tileOf(-72.55, 41.3, 0.05)).toEqual([-1451, 826]);
    // A point exactly on a tile edge belongs to the tile it starts.
    expect(tileOf(-72.5, 41.35, 0.05)).toEqual([-1450, 827]);
    expect(tileOf(0, 0, 0.05)).toEqual([0, 0]);
    expect(tileOf(-0.000001, -0.000001, 0.05)).toEqual([-1, -1]);
  });

  test("tiles round-trip and dedupe", async () => {
    const deg = 0.05;
    // Crosses the lon -72.5 edge: tiles -1451 and -1450 in one row.
    const crossing = chain(
      113891510,
      [
        [-72_510_000, 41_310_000],
        [-72_490_000, 41_312_000],
      ],
      "ramp",
      { name: "", alt: "I-95", lvl: "I" }, // a ramp, unnamed: no identity
      [],
    );
    const routed = chain(
      113876044,
      [
        [-72_520_000, 41_320_000],
        [-72_515_000, 41_321_000],
      ],
      "A1",
      { name: "I-95", lvl: "I", state: "Connecticut", identity: "I95" },
      ["I95"],
    );
    const tiles = tileChains([crossing, routed], deg);
    const a = tileKey(-1451, 826);
    const b = tileKey(-1450, 826);
    expect([...tiles.keys()].sort()).toEqual([a, b].sort());
    expect(requiredFixtureValue(tiles.get(a), "expected tiles.get(a)").map((c) => c.tlid)).toEqual([
      113891510, 113876044,
    ]);
    expect(requiredFixtureValue(tiles.get(b), "expected tiles.get(b)").map((c) => c.tlid)).toEqual([
      113891510,
    ]);

    const bytes = encodeTiles(tiles, gzip);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("ATL1");
    expect(encodeTiles(tiles, gzip)).toEqual(bytes);
    // The directory, sorted by (tx, ty), each block the gzip of its tile.
    const dir = tileDirectory(bytes);
    expect(dir.map((e) => [e.tx, e.ty])).toEqual([
      [-1451, 826],
      [-1450, 826],
    ]);
    expect(requiredFixtureValue(dir[0], "expected dir[0]").offset).toBe(12 + 16 * 2);
    expect(requiredFixtureValue(dir[1], "expected dir[1]").offset).toBe(
      requiredFixtureValue(dir[0], "expected dir[0]").offset +
        requiredFixtureValue(dir[0], "expected dir[0]").length,
    );
    expect(
      requiredFixtureValue(dir[1], "expected dir[1]").offset +
        requiredFixtureValue(dir[1], "expected dir[1]").length,
    ).toBe(bytes.length);
    const reader = await tileReader(new Blob([bytes]));
    const left = await reader.tile(-1451, 826);
    const right = await reader.tile(-1450, 826);
    // Decoded: integer centimetres, and the unnamed identity normalised.
    const asTile = (c: TopoChain) => ({
      ...c,
      cm: chainCm(c.pts),
      road: { ...c.road, identity: c.road.identity ?? NO_IDENTITY },
    });
    expect(left).toEqual([asTile(crossing), asTile(routed)]);
    expect(right).toEqual([asTile(crossing)]);
    for (const c of left) expect(Number.isInteger(c.cm) && c.cm > 0).toBe(true);
    expect(requiredFixtureValue(left[1], "expected left[1]").road.identity).toBe("I95");
    expect(requiredFixtureValue(left[0], "expected left[0]").road.identity).toBe(NO_IDENTITY);
    expect(await reader.tile(0, 0)).toEqual([]);
    expect(uniqueChains([left, right]).map((c) => c.tlid)).toEqual([113891510, 113876044]);
    // A block past the end of the blob is refused, not read short.
    const cut = await tileReader(new Blob([bytes.subarray(0, bytes.length - 4)]));
    const last = await cut.tile(-1450, 826).then(
      () => "read",
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(last).toContain("outside");
  });
});

describe("address shard", () => {
  const entry = (side: "L" | "R", from: number, to: number, core: string): AddressEntry => ({
    core,
    dirp: "",
    type: "Rd",
    dirs: "",
    side,
    from,
    to,
    imputed: side === "L",
    zip: "06413",
    place: "",
    cousub: "15350",
    tlid: 113891510,
    tile: [-1452, 826],
  });

  test("address shard", async () => {
    const entries = [
      entry("R", 210, 212, "COW HILL"),
      entry("L", 175, 187, "COW HILL"),
      entry("L", 1, 99, "MAIN"),
      entry("R", 2, 98, "ÉCOLE"),
    ];
    const bytes = encodeAddressShard(entries, gzip);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("ATA1");
    expect(encodeAddressShard(entries.slice().reverse(), gzip)).toEqual(bytes);
    // Built one entry at a time: the same bytes.
    const builder = new AddressShardBuilder();
    for (const e of entries) builder.add(e);
    expect(builder.count).toBe(entries.length);
    expect(builder.finish(gzip)).toEqual(bytes);
    const shard = await addressShardReader(new Blob([bytes]));
    const cow = await shard.lookup("COW HILL");
    expect(cow.map((e) => e.side).sort()).toEqual(["L", "R"]);
    expect(cow.find((e) => e.side === "L")).toEqual(
      requiredFixtureValue(entries[1], "expected entries[1]"),
    );
    expect(await shard.lookup("ÉCOLE")).toEqual([
      requiredFixtureValue(entries[3], "expected entries[3]"),
    ]);
    expect(await shard.lookup("MAIN")).toHaveLength(1);
    expect(await shard.lookup("NOWHERE")).toEqual([]);
    // Leftover directory bytes are refused.
    const loose = bytes.slice();
    const view = new DataView(loose.buffer);
    view.setUint32(12, view.getUint32(12, true) + 1, true);
    const err = await addressShardReader(new Blob([loose])).then(
      () => "read",
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(err).toContain("left in the directory");
    expect(await shard.lookup("")).toEqual([]);
  });
});
