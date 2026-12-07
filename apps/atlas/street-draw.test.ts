import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { tigerFilesFromIso } from "../../scripts/atlas/tiger/iso-files.ts";
import { atIndex } from "./must.ts";
import {
  appendBatchFlat,
  endPieces,
  type FlatPieces,
  mergeLines,
  simplifyCell,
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
  return tigerFilesFromIso(new Uint8Array(readFileSync(ISO)));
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

  test("mergeLines joins pieces end to end and keeps every segment", () => {
    // A street of 20 blocks, stored as 20 two-point pieces in shuffled order
    // and direction, plus a side street off block 10 and a closed loop.
    const pieces: number[][] = [];
    for (let i = 0; i < 20; i++) {
      const a = [i * 100, 0];
      const b = [(i + 1) * 100, 0];
      pieces.push(i % 3 === 0 ? [...b, ...a] : [...a, ...b]);
    }
    pieces.reverse();
    pieces.push([1000, 0, 1000, 300]);
    pieces.push([5000, 0, 5100, 0, 5100, 100, 5000, 0]);
    const set = {
      coords: Int32Array.from(pieces.flat()),
      starts: Uint32Array.from(
        pieces.reduce((acc, p) => [...acc, atIndex(acc, acc.length - 1) + p.length / 2], [0]),
      ),
    };
    const merged = mergeLines(set);
    const segs = (coords: Int32Array, starts: Uint32Array): string[] => {
      const out: string[] = [];
      for (let i = 0; i + 1 < starts.length; i++)
        for (let q = atIndex(starts, i); q + 1 < atIndex(starts, i + 1); q++) {
          const a = `${String(coords[2 * q])},${String(coords[2 * q + 1])}`;
          const b = `${String(coords[2 * q + 2])},${String(coords[2 * q + 3])}`;
          out.push(a < b ? `${a}|${b}` : `${b}|${a}`);
        }
      return out.sort();
    };
    expect(segs(merged.coords, merged.starts)).toEqual(segs(set.coords, set.starts));
    // The street is one or two walks through the junction, the side street at
    // most one more, the loop one: far fewer than 22 pieces.
    expect(merged.starts.length - 1).toBeLessThanOrEqual(4);
  });

  test("simplifyCell draws a road of sub-pixel edges as one line and drops only isolated specks", () => {
    // At z4 half a pixel is ~3.4 km of longitude: a straight interstate split
    // into 200 m graph edges spans many pixels and must not vanish.
    const pts: number[] = [];
    const starts: number[] = [0];
    for (let i = 0; i < 200; i++) {
      pts.push(i * 2000, 0, (i + 1) * 2000, 0);
      starts.push(2 * (i + 1));
    }
    // An isolated 100 m piece far away: within half a pixel, left out.
    pts.push(90_000_000, 0, 90_001_000, 0);
    starts.push(starts.length * 2);
    const t = simplifyCell(
      7,
      [{ cls: "P", coords: Int32Array.from(pts), starts: Uint32Array.from(starts) }],
      4,
    );
    const b = assembleBatches([t], ["P"])[0];
    if (!b) throw new Error("no batch");
    expect(t.index).toBe(7);
    expect(b.starts.length - 1).toBe(1);
    expect(Array.from(b.coords)).toEqual([0, 0, 400_000, 0]);
  });

  test("a CT tile batch at z 10 has fewer points and lines than at z 16, and passes every chain's ends", async () => {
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
    expect(lines(z16)).toBeGreaterThan(100);
    expect(lines(z10)).toBeLessThanOrEqual(lines(z16));
    expect(points(z10)).toBeLessThan(points(z16));
    // Every drawn chain's end lies on (within half a pixel of) the z10 drawing.
    const tol = toleranceMicro(10) + 1;
    const segs: [number, number, number, number][] = [];
    for (const b of z10)
      for (let i = 0; i + 1 < b.starts.length; i++)
        for (let q = atIndex(b.starts, i); q + 1 < atIndex(b.starts, i + 1); q++)
          segs.push([
            atIndex(b.coords, 2 * q),
            atIndex(b.coords, 2 * q + 1),
            atIndex(b.coords, 2 * q + 2),
            atIndex(b.coords, 2 * q + 3),
          ]);
    const near = (x: number, y: number): boolean =>
      segs.some(([ax, ay, bx, by]) => {
        const k = 1 / Math.cos((38 * Math.PI) / 180);
        const dx = bx - ax;
        const dy = (by - ay) * k;
        const qx = x - ax;
        const qy = (y - ay) * k;
        const len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, (qx * dx + qy * dy) / len2)) : 0;
        return Math.hypot(qx - t * dx, qy - t * dy) <= tol;
      });
    const drawn = new Set(want);
    let checked = 0;
    let isolated = 0;
    for (let i = 0; i < tile.classIdx.length; i++) {
      const [cfcc, cls] = atIndex(files.classes, atIndex(tile.classIdx, i));
      if (!drawn.has(drawClass(cls, cfcc))) continue;
      const a = atIndex(tile.starts, i);
      const e = atIndex(tile.starts, i + 1) - 1;
      if (e <= a) continue;
      for (const p of [a, e]) {
        checked++;
        if (!near(atIndex(tile.coords, 2 * p), atIndex(tile.coords, 2 * p + 1))) isolated++;
      }
    }
    expect(checked).toBeGreaterThan(200);
    // Only isolated specks (a whole polyline within half a pixel) may go.
    expect(isolated / checked).toBeLessThan(0.01);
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
    // Each class is drawn, its chains joined into fewer lines.
    for (const c of ["P", "S", "A", "L"]) {
      expect(z10.get(c as "P")).toBeGreaterThan(0);
      expect(z10.get(c as "P")).toBeLessThanOrEqual(count.get(c) ?? 0);
    }
    const z11 = byClass(batchTiles(tiles, files.classes, 11, drawPlan(11).classes));
    expect(z11.get("O")).toBeGreaterThan(0);
  });

  test("appendBatchFlat cuts and projects as one flat list, for a class of 250k lines", () => {
    const n = 250_000;
    const coords = new Int32Array(n * 4);
    const starts = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) {
      coords.set([i % 800, 0, i % 800, 1], 4 * i);
      starts[i + 1] = 2 * (i + 1);
    }
    // x = µdeg of lon, y = µdeg of lat.
    const out: FlatPieces = { xy: [], starts: [] };
    appendBatchFlat({ cls: "L", coords, starts }, 1, 0, 1, 0, 800, 600, 0, 0, out);
    expect(out.starts.length).toBe(n);
    // A second batch appends after the first.
    appendBatchFlat({ cls: "L", coords, starts }, 1, 0, 1, 0, 800, 600, 0, 0, out);
    expect(endPieces(out).starts.length).toBe(2 * n + 1);
    // A segment that meets the screen's grown box is kept with both ends
    // (the worker cuts it to its frame), one wholly off cuts the line, and a
    // line of one point is dropped; the affine map applies.
    const cut = endPieces(
      (() => {
        const o: FlatPieces = { xy: [], starts: [] };
        appendBatchFlat(
          {
            cls: "P",
            coords: Int32Array.from([0, 0, 0, 1, 0, 5000, 0, 2, 9000, 9000]),
            starts: Uint32Array.from([0, 4, 5]),
          },
          2,
          10,
          1,
          0,
          800,
          600,
          50,
          50,
          o,
        );
        return o;
      })(),
    );
    expect(cut).toEqual({ xy: [10, 0, 10, 1, 10, 5000, 10, 2], starts: [0, 4] });
  });

  test("an overview road draws the same in every answer whose box holds it", async () => {
    const drawer = await openStreetDrawer(await ct());
    const lineSet = (bs: LineBatch[], keep: (box: number[]) => boolean): string[] => {
      const out: string[] = [];
      for (const b of bs)
        for (let i = 0; i + 1 < b.starts.length; i++) {
          const pts = Array.from(
            b.coords.subarray(2 * atIndex(b.starts, i), 2 * atIndex(b.starts, i + 1)),
          );
          const xs = pts.filter((_, k) => k % 2 === 0);
          const ys = pts.filter((_, k) => k % 2 === 1);
          if (keep([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]))
            out.push(`${b.cls}:${pts.join(",")}`);
        }
      return out.sort();
    };
    // Two boxes a pan apart, at the overview's two levels.
    for (const z of [7, 9]) {
      const a = await drawer.view([-73.2, 41.2, -72.4, 41.8], z);
      const b = await drawer.view([-72.9, 41.4, -72.1, 42.0], z);
      if (!a || !b) throw new Error("no answer");
      const inBoth = ([w, s, e, n]: number[]) =>
        (w ?? 0) >= -72.9e6 && (s ?? 0) >= 41.4e6 && (e ?? 0) <= -72.4e6 && (n ?? 0) <= 41.8e6;
      const shared = lineSet(a.batches, inBoth);
      expect(shared.length).toBeGreaterThan(5);
      expect(lineSet(b.batches, inBoth)).toEqual(shared);
    }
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

  test("street-name lettering extracts angled labels at z15+ on US street discs and keeps z14 gated", async () => {
    const files = await ct();
    const box = [-72.69, 41.755, -72.665, 41.775] as const;

    const usDrawer = await openStreetDrawer({ ...files, labelRoads: false });
    const us14 = await usDrawer.view(box, 14);
    expect(us14?.roadLabels).toEqual([]);

    const us15 = await usDrawer.view(box, 15);
    expect(us15).not.toBeNull();
    expect(us15?.roadLabels.length).toBeGreaterThan(5);
    for (const label of us15?.roadLabels ?? []) {
      expect(typeof label.angle).toBe("number");
      expect(label.angle).toBeGreaterThanOrEqual(-90);
      expect(label.angle).toBeLessThan(90);
      expect(label.name.length).toBeGreaterThan(0);
    }

    const us16 = await usDrawer.view(box, 16);
    expect(us16?.roadLabels.length).toBeGreaterThan(10);
    expect(us16?.roadLabels.some((l) => l.angle !== undefined && l.angle !== 0)).toBe(true);

    // Regional discs with labelRoads: true still get horizontal (unangled) labels at z14.
    const regionalDrawer = await openStreetDrawer({ ...files, labelRoads: true });
    const reg14 = await regionalDrawer.view(box, 14);
    expect(reg14?.roadLabels.length).toBeGreaterThan(0);
    expect(reg14?.roadLabels.every((l) => l.angle === undefined)).toBe(true);
  });
});
