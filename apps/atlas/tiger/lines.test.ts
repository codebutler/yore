// lines.bin (lines.ts): each graph edge's line at 100 m / q 200 and
// 20 m / q 50, by 1° cell, read back by box or by edge.

import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { assembleCounty } from "../../../scripts/atlas/tiger/county.ts";
import { geomLines } from "../../../scripts/atlas/tiger/find.ts";
import { ctFiles } from "../../../scripts/atlas/tiger/fixture.ts";
import { buildGraph } from "../../../scripts/atlas/tiger/graph-build.ts";
import { atIndex } from "../must.ts";
import type { TigerClass } from "./classes.ts";
import type { GraphRoad, TigerGraph } from "./format.ts";
import { encodeLines, LINE_LEVELS, openLines, type LineBatch } from "./lines.ts";
import { layerChains, topoInput } from "./topology.ts";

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
const blobOf = (b: Uint8Array): Blob => new Blob([b as BlobPart]);

/** Metres from p to the polyline, planar at latitude `lat` (µdeg). */
function distanceTo(p: [number, number], line: [number, number][], lat: number): number {
  const ky = 0.111_195; // m per µdeg of latitude
  const kx = ky * Math.cos((lat / 1e6) * (Math.PI / 180));
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = atIndex(line, i);
    const [bx, by] = atIndex(line, i + 1);
    const dx = (bx - ax) * kx;
    const dy = (by - ay) * ky;
    const px = (p[0] - ax) * kx;
    const py = (p[1] - ay) * ky;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
    best = Math.min(best, Math.hypot(px - t * dx, py - t * dy));
  }
  return best;
}

const atQ = (v: number, q: number): number => Math.floor(v / q) * q + q / 2;

describe("Middlesex 1992", () => {
  const chains = layerChains(
    assembleCounty(ctFiles(1992), 1992, "09", "007").chains.flatMap((x) =>
      x.cls === null ? [] : [topoInput({ ...x, cls: x.cls })],
    ),
  );
  const built = buildGraph(chains);
  const g = built.graph;
  const line = geomLines(g, built.geom);

  test("level-0 and level-1 lines keep each edge's end points exactly (at q) and stay within 100 m / 20 m of the full line", async () => {
    const reader = await openLines(blobOf(encodeLines(g, line, deflate)));
    let simplified = 0;
    for (let e = 0; e < g.edgeA.length; e++) {
      const full = line(e);
      const first = atIndex(full, 0);
      const last = atIndex(full, full.length - 1);
      for (const level of [0, 1] as const) {
        const { meters, q } = LINE_LEVELS[level];
        const got = await reader.edgeLine(e, level);
        expect(got[0]).toEqual([atQ(first[0], q), atQ(first[1], q)]);
        expect(got[got.length - 1]).toEqual([atQ(last[0], q), atQ(last[1], q)]);
        if (got.length < full.length) simplified++;
        // DP keeps every original point within `meters` of the simplified
        // line; quantizing moves each kept point up to half a q cell's
        // diagonal, which the bound allows on top.
        const slack = (q / 2) * Math.SQRT2 * 0.111_195;
        for (const p of full) expect(distanceTo(p, got, p[1])).toBeLessThanOrEqual(meters + slack);
      }
    }
    expect(simplified).toBeGreaterThan(0);
  });
});

/** A synthetic graph: edges given as (class, line), each its own two nodes. */
function graphOf(edges: [TigerClass, [number, number][]][]): {
  g: TigerGraph;
  line: (e: number) => [number, number][];
} {
  const classes: TigerClass[] = [...new Set(edges.map(([c]) => c))];
  const roads: GraphRoad[] = classes.map((cls) => ({ cls, identity: "", name: cls, lvl: "S" }));
  const m = edges.length;
  return {
    g: {
      nodeLon: new Int32Array(2 * m),
      nodeLat: new Int32Array(2 * m),
      nodeLayer: new Uint8Array(2 * m),
      first: new Uint32Array(2 * m + 1),
      adjEdge: new Uint32Array(0),
      edgeA: Uint32Array.from(edges, (_, i) => 2 * i),
      edgeB: Uint32Array.from(edges, (_, i) => 2 * i + 1),
      edgeCm: new Uint32Array(m),
      edgeRoad: Uint32Array.from(edges, ([c]) => classes.indexOf(c)),
      geomOffset: new Float64Array(0),
      tlidFirst: new Uint32Array(m + 1),
      tlids: new Float64Array(0),
      roads,
    },
    line: (e) => atIndex(edges, e)[1],
  };
}

// Two cells: (-73, 41) and (-71, 41). A loop and a two-point edge included.
const WEST: [TigerClass, [number, number][]][] = [
  [
    "A1",
    [
      [-72_900_000, 41_100_000],
      [-72_800_000, 41_200_000],
      [-72_700_000, 41_150_000],
    ],
  ],
  [
    "A3",
    [
      [-72_600_000, 41_300_000],
      [-72_500_000, 41_300_000],
    ],
  ],
  [
    "A1",
    [
      [-72_400_000, 41_400_000],
      [-72_300_000, 41_500_000],
      [-72_400_000, 41_400_000],
    ],
  ],
  [
    "A4",
    [
      [-72_200_000, 41_600_000],
      [-72_100_000, 41_600_000],
    ],
  ],
];
const EAST: [TigerClass, [number, number][]][] = [
  [
    "A1",
    [
      [-70_900_000, 41_100_000],
      [-70_800_000, 41_200_000],
    ],
  ],
  [
    "A3",
    [
      [-70_600_000, 41_300_000],
      [-70_500_000, 41_350_000],
    ],
  ],
];
const { g, line } = graphOf([...WEST, ...EAST]);
const linesOf = (b: LineBatch): [number, number][][] => {
  const out: [number, number][][] = [];
  for (let i = 0; i + 1 < b.starts.length; i++) {
    const l: [number, number][] = [];
    for (let p = atIndex(b.starts, i); p < atIndex(b.starts, i + 1); p++)
      l.push([atIndex(b.coords, 2 * p), atIndex(b.coords, 2 * p + 1)]);
    out.push(l);
  }
  return out;
};

describe("readers", () => {
  test("inBox returns only cells meeting the box, grouped by class, filtered to `classes`", async () => {
    const reader = await openLines(blobOf(encodeLines(g, line, deflate)));
    const box: [number, number, number, number] = [
      -72_950_000, 41_050_000, -72_050_000, 41_700_000,
    ];
    const got = await reader.inBox(box, 1, ["A", "P"]);
    expect(got.map((b) => b.cls)).toEqual(["A", "P"]);
    const a = linesOf(atIndex(got, 0));
    const p = linesOf(atIndex(got, 1));
    expect(a).toHaveLength(1);
    expect(p).toHaveLength(2);
    // Every point is in the west cell: nothing from the east one.
    for (const l of [...a, ...p]) for (const [x] of l) expect(x).toBeLessThan(-72_000_000);
    // The L edge is filtered out; asking for it alone finds it.
    expect((await reader.inBox(box, 1, ["L"])).map((b) => b.cls)).toEqual(["L"]);
    // Both cells.
    const both = await reader.inBox([-73e6, 41e6, -70e6, 42e6], 0, ["P", "S", "A", "L", "O"]);
    expect(both.map((b) => [b.cls, b.starts.length - 1])).toEqual([
      ["P", 3],
      ["A", 2],
      ["L", 1],
    ]);
    // A box between the cells meets neither.
    expect(await reader.inBox([-71_900_000, 45e6, -71_100_000, 46e6], 0, ["P"])).toEqual([]);
  });

  test("edgeLine(e) equals the line inBox gave for e", async () => {
    const reader = await openLines(blobOf(encodeLines(g, line, deflate)));
    for (const level of [0, 1] as const) {
      const [p] = await reader.inBox([-73e6, 41e6, -72.01e6, 42e6], level, ["P"]);
      // The west cell's P edges are 0 and 2 (the loop), in edge order.
      expect(linesOf(p as LineBatch)).toEqual([
        await reader.edgeLine(0, level),
        await reader.edgeLine(2, level),
      ]);
    }
    const loop = await reader.edgeLine(2, 1);
    expect(loop[0]).toEqual(loop[loop.length - 1]);
    expect(loop.length).toBeGreaterThanOrEqual(3);
    expect(await reader.edgeLine(1, 0)).toHaveLength(2);
  });

  test("a truncated cell block throws naming `lines.bin`", async () => {
    let calls = 0;
    // The first deflate call is the first cell's block: drop its last bytes.
    const cut = (b: Uint8Array): Uint8Array =>
      deflate(calls++ === 0 ? b.subarray(0, b.length - 3) : b);
    const reader = await openLines(blobOf(encodeLines(g, line, cut)));
    await rejects(reader.edgeLine(0, 0), /^lines\.bin cell -73,41: truncated$/);
    await rejects(reader.inBox([-73e6, 41e6, -72e6, 42e6], 0, ["P"]), /lines\.bin cell -73,41/);
  });

  test("foreign bytes, garbage blocks and short blobs throw naming `lines.bin`", async () => {
    const bytes = encodeLines(g, line, deflate);
    const bad = bytes.slice();
    bad[0] = "X".charCodeAt(0);
    await rejects(openLines(blobOf(bad)), /lines\.bin: magic XTN1 is not ATN1/);
    // A cut blob: the directory is past the end.
    await rejects(
      openLines(blobOf(bytes.subarray(0, bytes.length - 5))),
      /^lines\.bin (directory|edge map): bytes \d+\.\.\d+ are past the end/,
    );
    // Garbage in place of the first cell's block.
    const junk = bytes.slice();
    junk.fill(0xff, 48, 52);
    const reader = await openLines(blobOf(junk));
    await rejects(reader.edgeLine(0, 0), /^lines\.bin cell -73,41: /);
  });
});
