// graph.bin v3 (graph3.ts): the Middlesex graph round-trips to its canonical
// form, the bytes do not depend on node order, a loop member keeps its
// direction, and foreign or off-grid input is refused by name.

import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { assembleCounty } from "../../../scripts/atlas/tiger/county.ts";
import { ctFiles } from "../../../scripts/atlas/tiger/fixture.ts";
import { buildGraph } from "../../../scripts/atlas/tiger/graph-build.ts";
import { finalPoints, homeTile, planNudges } from "../../../scripts/atlas/tiger/quantize.ts";
import { atIndex } from "../must.ts";
import { ByteWriter, chainId, hilbertIndex, writeStreetHeader } from "./codec.ts";
import { decodeLine, TILE_DEG, type GraphRoad, type TigerGraph } from "./format.ts";
import { encodeGraph } from "../../../scripts/atlas/tiger/routing-codecs.ts";
import { canonicalGraph, decodeGraph3, decodeGraph3Blob, encodeGraph3 } from "./graph3.ts";
import { layerChains, topoInput, type TopoChain } from "./topology.ts";

const deflate = (b: Uint8Array): Uint8Array => new Uint8Array(deflateRawSync(b));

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

/** Middlesex 1992's routable chains at their Task 2 points, each tlid a chain id. */
function middlesex(): { g: TigerGraph; chains: TopoChain[]; geom: Uint8Array } {
  const chains = layerChains(
    assembleCounty(ctFiles(1992), 1992, "09", "007").chains.flatMap((x) =>
      x.cls === null ? [] : [topoInput({ ...x, cls: x.cls })],
    ),
  );
  const { moves } = planNudges(
    chains.flatMap((c) => [
      { point: atIndex(c.pts, 0), layer: c.ends[0], tlid: c.tlid },
      { point: atIndex(c.pts, c.pts.length - 1), layer: c.ends[1], tlid: c.tlid },
    ]),
  );
  const fin = chains.map((c) => finalPoints(c.pts, c.ends, moves));
  // Chain ids: home tiles in Hilbert order, chains in input order within one.
  const homes = fin.map((f) => homeTile(f, TILE_DEG));
  const tiles = [...new Set(homes.map(([x, y]) => `${String(x)},${String(y)}`))]
    .map((k) => k.split(",").map(Number) as [number, number])
    .sort((a, b) => hilbertIndex(a[0], a[1]) - hilbertIndex(b[0], b[1]));
  const tileIndex = new Map(tiles.map(([x, y], i) => [`${String(x)},${String(y)}`, i]));
  const used = new Map<number, number>();
  const ided: TopoChain[] = chains.map((c, i) => {
    const [x, y] = atIndex(homes, i);
    const t = tileIndex.get(`${String(x)},${String(y)}`) ?? -1;
    const k = used.get(t) ?? 0;
    used.set(t, k + 1);
    return { ...c, pts: atIndex(fin, i), tlid: chainId(t, k) };
  });
  const built = buildGraph(ided);
  return {
    g: { ...built.graph, memberReversed: built.memberReversed },
    chains: ided,
    geom: built.geom,
  };
}

const { g, chains, geom } = middlesex();

describe("graph.bin v3", () => {
  test("a Middlesex 1992 graph round-trips to canonicalGraph", async () => {
    expect(g.edgeA.length).toBeGreaterThan(100);
    expect(g.memberReversed?.some((r) => r === 1)).toBe(true);
    const bytes = encodeGraph3(g, deflate);
    const back = await decodeGraph3(bytes);
    expect(back).toEqual(canonicalGraph(g));
    expect(back.geomOffset.length).toBe(0);
    expect(Array.from(back.tlids)).toEqual(Array.from(g.tlids));
  });

  test("members stitched by id in their stored direction give each edge's line", async () => {
    const back = await decodeGraph3(encodeGraph3(g, deflate));
    const ptsOf = new Map(chains.map((c) => [c.tlid, c.pts]));
    let loopEdges = 0;
    let loopMembers = 0;
    for (let e = 0; e < back.edgeA.length; e++) {
      if (back.edgeA[e] === back.edgeB[e]) loopEdges++;
      const line: [number, number][] = [];
      for (let k = atIndex(back.tlidFirst, e); k < atIndex(back.tlidFirst, e + 1); k++) {
        const pts = ptsOf.get(atIndex(back.tlids, k)) ?? [];
        const a = atIndex(pts, 0);
        const z = atIndex(pts, pts.length - 1);
        if (a[0] === z[0] && a[1] === z[1]) loopMembers++;
        const seq = atIndex(back.memberReversed ?? [], k) === 1 ? [...pts].reverse() : pts;
        for (let i = line.length === 0 ? 0 : 1; i < seq.length; i++) line.push(atIndex(seq, i));
      }
      const want = decodeLine(
        geom.subarray(atIndex(g.geomOffset, e), atIndex(g.geomOffset, e + 1)),
      );
      expect(line).toEqual(want);
    }
    // The fixture covers loops: Middlesex 1992 has two loop edges and a loop
    // member chain, which stitch forward only by its stored bit.
    expect(loopEdges).toBeGreaterThanOrEqual(1);
    expect(loopMembers).toBeGreaterThanOrEqual(1);
  });

  test("the same graph with its nodes given in another order encodes to the same bytes", () => {
    const n = g.nodeLon.length;
    // Reverse the node order: node v becomes n − 1 − v.
    const perm = (v: number): number => n - 1 - v;
    const shuffled: TigerGraph = {
      ...g,
      nodeLon: Int32Array.from({ length: n }, (_, i) => atIndex(g.nodeLon, perm(i))),
      nodeLat: Int32Array.from({ length: n }, (_, i) => atIndex(g.nodeLat, perm(i))),
      nodeLayer: Uint8Array.from({ length: n }, (_, i) => atIndex(g.nodeLayer, perm(i))),
      edgeA: Uint32Array.from(g.edgeA, perm),
      edgeB: Uint32Array.from(g.edgeB, perm),
      first: new Uint32Array(n + 1),
      adjEdge: new Uint32Array(0),
    };
    expect(encodeGraph3(shuffled, deflate)).toEqual(encodeGraph3(g, deflate));
  });

  test("a loop member keeps its reversed bit", async () => {
    const road: GraphRoad = { cls: "A2", identity: "US1", name: "1", lvl: "US", state: "09" };
    // Node 0 holds a loop (edge 0, one chain walked end → start) and a spur
    // to node 1 (edge 1, two chains, the second reversed). Chain ids near
    // 2^40 put the member values past 2^32.
    const big = 2 ** 40;
    const loop: TigerGraph = {
      nodeLon: Int32Array.from([-72_500_010, -72_400_010]),
      nodeLat: Int32Array.from([41_500_010, 41_500_010]),
      nodeLayer: Uint8Array.from([0, 0]),
      first: new Uint32Array(3),
      adjEdge: new Uint32Array(0),
      edgeA: Uint32Array.from([0, 1]),
      edgeB: Uint32Array.from([0, 0]),
      edgeCm: Uint32Array.from([123_456, 789]),
      edgeRoad: Uint32Array.from([0, 0]),
      geomOffset: new Float64Array(0),
      tlidFirst: Uint32Array.from([0, 1, 3]),
      tlids: Float64Array.from([big + 7, big + 3, 5]),
      memberReversed: Uint8Array.from([1, 0, 1]),
      roads: [road],
    };
    const back = await decodeGraph3(encodeGraph3(loop, deflate));
    expect(Array.from(back.memberReversed ?? [])).toEqual([1, 0, 1]);
    expect(Array.from(back.tlids)).toEqual([big + 7, big + 3, 5]);
    expect(Array.from(back.edgeA)).toEqual([0, 1]);
    expect(Array.from(back.edgeB)).toEqual([0, 0]);
    expect(back).toEqual(canonicalGraph(loop));
    const { memberReversed: _gone, ...without } = loop;
    expect(() => encodeGraph3(without, deflate)).toThrow(/graph\.bin: memberReversed is missing/);
  });

  test("a node at 41.5500015° is refused (not a multiple of 10 µdeg)", () => {
    // 41.5500015° is 41,550,001.5 µdeg; a graph's Int32Array holds 41,550,001.
    const off: TigerGraph = { ...g, nodeLat: g.nodeLat.slice() };
    off.nodeLat[0] = 41_550_001.5;
    expect(() => encodeGraph3(off, deflate)).toThrow(
      /graph\.bin: node \d+ at -?\d+,41550001 µdeg is not a multiple of 10/,
    );
  });

  test("ATG1 bytes and codec 7 are refused by name", async () => {
    const legacy = encodeGraph(g);
    await rejects(decodeGraph3(legacy), /graph\.bin: magic ATG1 is not ATG3/);
    const bytes = encodeGraph3(g, deflate);
    const codec7 = bytes.slice();
    codec7.set(writeStreetHeader("ATG3", 7), 0);
    await rejects(decodeGraph3(codec7), /graph\.bin: codec 7 is not supported/);
  });

  test("a zero-member edge, and what the decoder refuses, are refused by the encoder too", async () => {
    const road: GraphRoad = { cls: "A2", identity: "US1", name: "1", lvl: "US", state: "09" };
    const base: TigerGraph = {
      nodeLon: Int32Array.from([-72_500_010, -72_400_010]),
      nodeLat: Int32Array.from([41_500_010, 41_500_010]),
      nodeLayer: Uint8Array.from([0, 0]),
      first: new Uint32Array(3),
      adjEdge: new Uint32Array(0),
      edgeA: Uint32Array.from([0]),
      edgeB: Uint32Array.from([1]),
      edgeCm: Uint32Array.from([100]),
      edgeRoad: Uint32Array.from([0]),
      geomOffset: new Float64Array(0),
      tlidFirst: Uint32Array.from([0, 1]),
      tlids: Float64Array.from([5]),
      memberReversed: Uint8Array.from([0]),
      roads: [road],
    };
    await decodeGraph3(encodeGraph3(base, deflate));
    const none = {
      ...base,
      tlidFirst: Uint32Array.from([0, 0]),
      tlids: new Float64Array(0),
      memberReversed: new Uint8Array(0),
    };
    expect(() => encodeGraph3(none, deflate)).toThrow(/graph\.bin: edge 0 has no members/);
    expect(() => encodeGraph3({ ...base, nodeLayer: Uint8Array.from([0, 2]) }, deflate)).toThrow(
      /graph\.bin: node 1 layer 2 is not 0 or 1/,
    );
    expect(() => encodeGraph3({ ...base, edgeRoad: Uint32Array.from([1]) }, deflate)).toThrow(
      /graph\.bin: edge 0 names road 1 of 1/,
    );
    expect(() => encodeGraph3({ ...base, edgeB: Uint32Array.from([2]) }, deflate)).toThrow(
      /graph\.bin: edge 0 names node 2 of 2/,
    );
    // The decoder refuses a hand-written stream whose edge has no members.
    const roads = new TextEncoder().encode(JSON.stringify([road]));
    const raw = new ByteWriter()
      .uvarint(2)
      .uvarint(1)
      .uvarint(0)
      .uvarint(roads.length)
      .svarint(-7_250_001)
      .svarint(4_150_001)
      .u8(0)
      .svarint(10_000)
      .svarint(0)
      .u8(0)
      .uvarint(0)
      .svarint(1)
      .uvarint(100)
      .uvarint(0)
      .uvarint(0)
      .bytes(roads)
      .finish();
    const bytes = new Uint8Array([...writeStreetHeader("ATG3"), ...deflate(raw)]);
    await rejects(decodeGraph3(bytes), /^graph\.bin members of edge 0: none$/);
    await rejects(decodeGraph3Blob(new Blob([bytes])), /^graph\.bin members of edge 0: none$/);
  });

  test("corrupt and truncated streams throw naming the file and where", async () => {
    const bytes = encodeGraph3(g, deflate);
    await rejects(decodeGraph3(bytes.subarray(0, bytes.length - 40)), /^graph\.bin: /);
    await rejects(
      decodeGraph3Blob(new Blob([bytes.subarray(0, bytes.length - 40)])),
      /^graph\.bin: /,
    );
    // A stream that inflates but stops inside the members.
    const raw = new Uint8Array((await import("node:zlib")).inflateRawSync(bytes.subarray(12)));
    const short = new Uint8Array([
      ...writeStreetHeader("ATG3"),
      ...deflate(raw.subarray(0, Math.floor(raw.length * 0.8))),
    ]);
    await rejects(decodeGraph3(short), /^graph\.bin (members of edge|roads)\b/);
    await rejects(decodeGraph3Blob(new Blob([short])), /^graph\.bin (members of edge|roads)\b/);
  });

  test("decodeGraph3Blob streams parity with decodeGraph3 across chunked Blobs", async () => {
    const bytes = encodeGraph3(g, deflate);
    const want = await decodeGraph3(bytes);
    // Split into small irregular chunks to exercise StreamByteReader compaction across varints & roads.
    const parts: BlobPart[] = [];
    for (let i = 0; i < bytes.length; i += 17) parts.push(bytes.slice(i, i + 17));
    const streamed = await decodeGraph3Blob(new Blob(parts));
    expect(streamed).toEqual(want);

    const raw = new Uint8Array((await import("node:zlib")).inflateRawSync(bytes.subarray(12)));
    const withTrailing = new Uint8Array([
      ...writeStreetHeader("ATG3"),
      ...deflate(new Uint8Array([...raw, 0x7f])),
    ]);
    await rejects(decodeGraph3Blob(new Blob([withTrailing])), /trailing bytes after the roads/);
    const legacy = encodeGraph(g);
    await rejects(decodeGraph3Blob(new Blob([legacy])), /graph\.bin: magic ATG1 is not ATG3/);
    const codec7 = bytes.slice();
    codec7.set(writeStreetHeader("ATG3", 7), 0);
    await rejects(decodeGraph3Blob(new Blob([codec7])), /graph\.bin: codec 7 is not supported/);
  });
});
