// The disc's routing codecs (apps/atlas/tiger/format.ts): graph, lines,
// local tiles and address shards round-trip exactly.

import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import {
  addressShardReader,
  decodeGraph,
  decodeLine,
  encodeAddressShard,
  encodeGraph,
  encodeLine,
  encodeTiles,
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
    edgeMeters: Float32Array.from([291.5, 1234.25]),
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
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true)).toBe(1);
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
    new DataView(v2.buffer).setUint32(4, 2, true);
    expect(() => decodeGraph(v2.buffer)).toThrow();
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
    expect(tiles.get(a)!.map((c) => c.tlid)).toEqual([113891510, 113876044]);
    expect(tiles.get(b)!.map((c) => c.tlid)).toEqual([113891510]);

    const bytes = encodeTiles(tiles, gzip);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("ATL1");
    expect(encodeTiles(tiles, gzip)).toEqual(bytes);
    const reader = await tileReader(new Blob([bytes]));
    const left = await reader.tile(-1451, 826);
    const right = await reader.tile(-1450, 826);
    expect(left).toEqual([crossing, routed]);
    expect(right).toEqual([crossing]);
    expect(left[1]!.road.identity).toBe("I95");
    expect(left[0]!.road.identity).toBeUndefined();
    expect(await reader.tile(0, 0)).toEqual([]);
    expect(uniqueChains([left, right]).map((c) => c.tlid)).toEqual([113891510, 113876044]);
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
    const shard = await addressShardReader(new Blob([bytes]));
    const cow = await shard.lookup("COW HILL");
    expect(cow.map((e) => e.side).sort()).toEqual(["L", "R"]);
    expect(cow.find((e) => e.side === "L")).toEqual(entries[1]!);
    expect(await shard.lookup("ÉCOLE")).toEqual([entries[3]!]);
    expect(await shard.lookup("MAIN")).toHaveLength(1);
    expect(await shard.lookup("NOWHERE")).toEqual([]);
    expect(await shard.lookup("")).toEqual([]);
  });
});
