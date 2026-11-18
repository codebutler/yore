import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { tigerFilesFromIso } from "../../scripts/atlas/tiger/iso-files.ts";
import { atIndex } from "./must.ts";
import {
  appendBatchPieces,
  assembleBatches,
  drawPlan,
  simplifyChain,
  simplifyTile,
  toleranceMicro,
  zoomFor,
} from "./street-draw.ts";
import { openStreetDrawer } from "./street-worker.ts";
import { drawClass } from "./tiger/classes.ts";
import type { LineBatch } from "./tiger/lines.ts";
import {
  openStreetStore,
  type StreetClass,
  type StreetStore,
  type TileGeometry,
} from "./tiger/streets.ts";

/** Store tiles → batches of `want`'s classes, each chain simplified for zoom z (no box: every chain). */
function batchTiles(
  tiles: TileGeometry[],
  classes: readonly StreetClass[],
  z: number,
  want: readonly string[],
): LineBatch[] {
  return assembleBatches(
    tiles.map((t) => simplifyTile(t, classes, z, want)),
    want,
  );
}

const ISO = new URL("../../test-fixtures/atlas-1992-ct-street.iso", import.meta.url);

async function ct() {
  const files = await tigerFilesFromIso(new Uint8Array(readFileSync(ISO)));
  if (files.format !== "street") throw new Error("the fixture is not a street disc");
  return files;
}

/** The store's densest tile (most chains). */
async function densest(store: StreetStore): Promise<TileGeometry> {
  let best = 0;
  for (let i = 1; i < store.tiles; i++)
    if (store.entry(i).chains > store.entry(best).chains) best = i;
  return store.geometry(best);
}

describe("street-draw", () => {
  test("drawPlan(3/4/7/8/10/11)", () => {
    expect(drawPlan(3)).toEqual({ source: "none", classes: [] });
    expect(drawPlan(4)).toEqual({ source: "lines", level: 0, classes: ["P"] });
    expect(drawPlan(5)).toEqual({ source: "lines", level: 0, classes: ["P"] });
    expect(drawPlan(6)).toEqual({ source: "lines", level: 0, classes: ["P", "S"] });
    expect(drawPlan(7)).toEqual({ source: "lines", level: 0, classes: ["P", "S"] });
    expect(drawPlan(8)).toEqual({ source: "lines", level: 1, classes: ["P", "S", "A"] });
    expect(drawPlan(9)).toEqual({ source: "lines", level: 1, classes: ["P", "S", "A"] });
    expect(drawPlan(10)).toEqual({ source: "store", classes: ["P", "S", "A", "L"] });
    expect(drawPlan(11)).toEqual({ source: "store", classes: ["P", "S", "A", "L", "O"] });
  });

  test("toleranceMicro is half a pixel, and zoomFor matches the tiled source's zoom", () => {
    expect(toleranceMicro(10)).toBeCloseTo((0.5 * 360 * 1e6) / (256 * 1024), 9);
    // 0.001° a pixel: log2(360 / 0.256) = 10.46 → 10.
    expect(zoomFor(800, 0.8)).toBe(10);
    expect(zoomFor(800, -0.8)).toBe(10);
  });

  test("simplifyChain keeps the ends and keeps every point at tol 0", () => {
    // A zigzag 0..9 (µdeg), wiggling 3 µdeg: a big tolerance keeps only the ends.
    const pts: number[] = [];
    for (let i = 0; i < 10; i++) pts.push(i * 100, i % 2 ? 3 : 0);
    const coords = Int32Array.from(pts);
    const all: number[] = [];
    simplifyChain(coords, 0, 9, 0, all);
    expect(all).toEqual(pts);
    const coarse: number[] = [];
    simplifyChain(coords, 0, 9, 50, coarse);
    expect(coarse).toEqual([0, 0, 900, 3]);
    // A loop (start = end) and a two-point chain survive.
    const loop = Int32Array.from([0, 0, 100, 0, 100, 100, 0, 0]);
    const l: number[] = [];
    simplifyChain(loop, 0, 3, 1000, l);
    expect(l).toEqual([0, 0, 0, 0]);
    const two: number[] = [];
    simplifyChain(Int32Array.from([5, 5, 6, 6]), 0, 1, 1000, two);
    expect(two).toEqual([5, 5, 6, 6]);
    // An offset range reads only its own points.
    const mid: number[] = [];
    simplifyChain(coords, 2, 4, 0, mid);
    expect(mid).toEqual(pts.slice(4, 10));
  });

  test("a CT tile batch at z 10 has fewer points than at z 16, and the same chains", async () => {
    const files = await ct();
    const store = await openStreetStore(files.streets, files.classes);
    const tile = await densest(store);
    const want = ["P", "S", "A", "L"];
    const lines = (bs: ReturnType<typeof batchTiles>) =>
      bs.reduce((n, b) => n + b.starts.length - 1, 0);
    const points = (bs: ReturnType<typeof batchTiles>) =>
      bs.reduce((n, b) => n + b.coords.length / 2, 0);
    const z10 = batchTiles([tile], files.classes, 10, want);
    const z16 = batchTiles([tile], files.classes, 16, want);
    expect(lines(z10)).toBe(lines(z16));
    expect(lines(z10)).toBeGreaterThan(100);
    expect(points(z10)).toBeLessThan(points(z16));
    // Ends are never moved: each line's first and last points agree.
    for (let b = 0; b < z10.length; b++) {
      const a = atIndex(z10, b);
      const c = atIndex(z16, b);
      for (let i = 0; i < a.starts.length - 1; i++) {
        const [s0, e0] = [atIndex(a.starts, i), atIndex(a.starts, i + 1) - 1];
        const [s1, e1] = [atIndex(c.starts, i), atIndex(c.starts, i + 1) - 1];
        expect([a.coords[2 * s0], a.coords[2 * s0 + 1]]).toEqual([
          c.coords[2 * s1],
          c.coords[2 * s1 + 1],
        ]);
        expect([a.coords[2 * e0], a.coords[2 * e0 + 1]]).toEqual([
          c.coords[2 * e1],
          c.coords[2 * e1 + 1],
        ]);
      }
    }
  });

  test("batchTiles drops drawn-only chains below z 11 and classes the rest by `drawClass`", async () => {
    const files = await ct();
    const store = await openStreetStore(files.streets, files.classes);
    const tiles = await store.geometryRun(0, store.tiles - 1);
    // Every chain's draw class, counted; drawn-only chains (class null) are O.
    const count = new Map<string, number>();
    let drawnOnly = 0;
    for (const t of tiles)
      for (const ci of t.classIdx) {
        const [cfcc, cls] = atIndex(files.classes, ci);
        if (cls === null) drawnOnly++;
        const d = drawClass(cls, cfcc);
        count.set(d, (count.get(d) ?? 0) + 1);
      }
    expect(drawnOnly).toBeGreaterThan(0);
    const byClass = (bs: ReturnType<typeof batchTiles>) =>
      new Map(bs.map((b) => [b.cls, b.starts.length - 1]));
    const z10 = byClass(batchTiles(tiles, files.classes, 10, drawPlan(10).classes));
    expect(z10.has("O")).toBe(false);
    for (const c of ["P", "S", "A", "L"]) expect(z10.get(c as "P")).toBe(count.get(c));
    const z11 = byClass(batchTiles(tiles, files.classes, 11, drawPlan(11).classes));
    expect(z11.get("O")).toBe(count.get("O"));
  });

  test("appendBatchPieces handles a class of 250k lines (no argument spread)", () => {
    const n = 250_000;
    const coords = new Int32Array(n * 4);
    const starts = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) {
      coords.set([i, 0, i, 1], 4 * i);
      starts[i + 1] = 2 * (i + 1);
    }
    // Every point on screen: x = µdeg of lon, y = µdeg of lat.
    const project = (lon: number, lat: number): [number, number] => [(lon * 1e6) % 800, lat * 1e6];
    const out: number[][] = [];
    appendBatchPieces({ cls: "L", coords, starts }, project, 800, 600, 0, 0, out);
    expect(out.length).toBe(n);
    // A second batch appends after the first.
    appendBatchPieces({ cls: "L", coords, starts }, project, 800, 600, 0, 0, out);
    expect(out.length).toBe(2 * n);
    // Off-screen points cut a line into pieces, and a line wholly off is dropped.
    const cut: number[][] = [];
    appendBatchPieces(
      {
        cls: "P",
        coords: Int32Array.from([0, 0, 0, 5000, 0, 1, 9000, 9000]),
        starts: Uint32Array.from([0, 3, 4]),
      },
      (lon, lat) => [lon * 1e6, lat * 1e6],
      800,
      600,
      50,
      50,
      cut,
    );
    expect(cut).toEqual([
      [0, 0],
      [0, 1],
    ]);
  });

  test("the worker's drawer answers a Hartford view from the store and from lines.bin", async () => {
    const files = await ct();
    const drawer = await openStreetDrawer(files);
    const box = [-72.75, 41.7, -72.6, 41.82] as const;
    const z14 = await drawer.view(box, 14);
    if (!z14) throw new Error("no answer");
    expect(z14.batches.map((b) => b.cls)).toEqual(["P", "S", "A", "L", "O"]);
    // No tile is decoded twice; gap tiles are sliced but never decoded.
    expect(z14.stats.decoded).toBeLessThanOrEqual(z14.stats.tiles);
    const again = await drawer.view(box, 14);
    expect(again?.stats.decoded).toBe(0);
    expect(again?.stats.points).toBe(z14.stats.points);
    // Transferable: each batch owns its buffer whole.
    for (const b of z14.batches) {
      expect(b.coords.byteOffset).toBe(0);
      expect(b.coords.buffer.byteLength).toBe(b.coords.byteLength);
    }
    const z6 = await drawer.view([-73.8, 40.9, -71.7, 42.1], 6);
    expect(z6?.batches.map((b) => b.cls)).toEqual(["P", "S"]);
    // Landmarks from z7 only (CT 1992 has 57, none in Hartford's box).
    expect(z6?.landmarks).toEqual([]);
    const z7 = await drawer.view([-73.8, 40.9, -71.7, 42.1], 7);
    expect(z7?.landmarks.length).toBe(57);
    const superseded = await drawer.view(box, 12, () => false);
    expect(superseded).toBeNull();
  });
});
