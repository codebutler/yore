import { describe, expect, test } from "bun:test";
import { chainCm, TILE_DEG, tileOfMicro } from "../../../apps/atlas/tiger/format.ts";
import { cellMicro, quantCell, streetCm } from "../../../apps/atlas/tiger/street-length.ts";
import { layerChains, topoInput, type TopoChain } from "../../../apps/atlas/tiger/topology.ts";
import { assembleCounty } from "./county.ts";
import { ctFiles } from "./fixture.ts";
import type { Vintage } from "./reader.ts";
import { douglasPeucker, finalPoints, homeTile, planNudges, type NodeEnd } from "./quantize.ts";

const LAT = 41_500_000;
const LON = -72_500_000;
// 1 m of latitude, µdeg.
const M = 1e6 / 111_195;

function chainsOf(v: Vintage): TopoChain[] {
  return layerChains(
    assembleCounty(ctFiles(v), v, "09", "007").chains.flatMap((x) =>
      x.cls === null ? [] : [topoInput({ ...x, cls: x.cls })],
    ),
  );
}

const endsOf = (chains: TopoChain[]): NodeEnd[] =>
  chains.flatMap((c) => [
    { point: c.pts[0] as [number, number], layer: c.ends[0], tlid: c.tlid },
    { point: c.pts[c.pts.length - 1] as [number, number], layer: c.ends[1], tlid: c.tlid },
  ]);

const nk = (p: [number, number], l: number) => `${String(p[0])},${String(p[1])},${String(l)}`;

describe("douglasPeucker", () => {
  test("keeps both ends, and keeps a 5 m bump while dropping a 3 m one", () => {
    const line = (bump: number): [number, number][] => [
      [LON, LAT],
      [LON + 100, LAT + bump * M],
      [LON + 200, LAT],
    ];
    // 100 µdeg of lon at 41.5N is ~8.3 m; use a long baseline so the bump is the offset.
    const long = (bump: number): [number, number][] => [
      [LON, LAT],
      [LON + 1000, LAT + bump * M],
      [LON + 2000, LAT],
    ];
    expect(douglasPeucker(long(5), 4)).toHaveLength(3);
    const dropped = douglasPeucker(long(3), 4);
    expect(dropped).toEqual([
      [LON, LAT],
      [LON + 2000, LAT],
    ]);
    expect(douglasPeucker(line(5), 4)[0]).toEqual([LON, LAT]);
  });

  test("a loop chain (start = end) keeps start and end and stays a loop", () => {
    const loop: [number, number][] = [
      [LON, LAT],
      [LON + 3000, LAT],
      [LON + 3000, LAT + 3000],
      [LON, LAT],
    ];
    const out = douglasPeucker(loop, 4);
    expect(out[0]).toEqual([LON, LAT]);
    expect(out[out.length - 1]).toEqual([LON, LAT]);
    expect(out.length).toBeGreaterThanOrEqual(3);
    const moves = new Map<string, [number, number]>();
    const fin = finalPoints(loop, [0, 0], moves);
    expect(fin[0]).toEqual(fin[fin.length - 1] as [number, number]);
    expect(fin.length).toBeGreaterThanOrEqual(3);
  });

  test("a two-point chain is unchanged by DP", () => {
    const two: [number, number][] = [
      [LON, LAT],
      [LON + 5, LAT + 5],
    ];
    expect(douglasPeucker(two, 4)).toEqual(two);
  });

  test("a two-ends-in-one-cell chain keeps two points; a loop inside one cell too", () => {
    const short: [number, number][] = [
      [1000, 1000],
      [1005, 1003],
    ];
    const fin = finalPoints(short, [0, 0], new Map());
    expect(fin).toHaveLength(2);
    const tiny: [number, number][] = [
      [1000, 1000],
      [1004, 1001],
      [1000, 1000],
    ];
    const fl = finalPoints(tiny, [0, 0], new Map());
    expect(fl[0]).toEqual(fl[fl.length - 1] as [number, number]);
    expect(fl.length).toBeGreaterThanOrEqual(2);
  });
});

describe("planNudges", () => {
  const a: NodeEnd = { point: [1000, 1000], layer: 0, tlid: 5 };
  const b: NodeEnd = { point: [1003, 1000], layer: 0, tlid: 9 };

  test("two exact nodes 3 µdeg apart in one cell, same layer: the higher-min-TLID node moves to the E cell", () => {
    const { moves, count } = planNudges([a, b]);
    expect(count).toBe(1);
    expect(moves.get(nk(b.point, 0))).toEqual([quantCell(1003) + 1, quantCell(1000)]);
    expect(moves.has(nk(a.point, 0))).toBe(false);
  });

  test("same point, different layers: no move", () => {
    const { count } = planNudges([a, { ...a, layer: 1, tlid: 6 }]);
    expect(count).toBe(0);
  });

  test("a node in the tile's east column cannot move E and goes N", () => {
    const tileEast = 50_000 - 15; // cell 2499, the last of tile 0
    const p: NodeEnd = { point: [tileEast, 1000], layer: 0, tlid: 1 };
    const q: NodeEnd = { point: [tileEast + 3, 1000], layer: 0, tlid: 2 };
    const { moves } = planNudges([p, q]);
    expect(moves.get(nk(q.point, 0))).toEqual([2499, quantCell(1000) + 1]);
  });

  test("planNudges is the same for the ends given in any order", () => {
    const ends = endsOf(chainsOf(1992));
    const fwd = planNudges(ends);
    const rev = planNudges([...ends].reverse());
    const byKey = (x: [string, unknown], y: [string, unknown]) => x[0].localeCompare(y[0]);
    expect([...rev.moves].sort(byKey)).toEqual([...fwd.moves].sort(byKey));
    expect(rev.count).toBe(fwd.count);
  });

  test("it throws when no cell is free", () => {
    const ends: NodeEnd[] = [];
    let t = 1;
    // Fill the 5x5 block around cell (10,10), plus one extra in the centre cell.
    for (let x = 8; x <= 12; x++)
      for (let y = 8; y <= 12; y++)
        ends.push({ point: [x * 20 + 1, y * 20 + 1], layer: 0, tlid: t++ });
    ends.push({ point: [10 * 20 + 7, 10 * 20 + 7], layer: 0, tlid: t++ });
    expect(() => planNudges(ends)).toThrow(/no free cell/);
  });
});

describe.each([1992, 2006] as const)("Middlesex %i", (v) => {
  const chains = chainsOf(v);
  const { moves } = planNudges(endsOf(chains));
  const fin = chains.map((c) => finalPoints(c.pts, c.ends, moves));

  test("connectivity: quantized node graph matches the exact one", () => {
    const exact = new Map<string, number>();
    const quant = new Map<string, number>();
    const parentE = new Map<string, string>();
    const parentQ = new Map<string, string>();
    const find = (p: Map<string, string>, x: string): string => {
      let r = x;
      while ((p.get(r) ?? r) !== r) r = p.get(r) as string;
      p.set(x, r);
      return r;
    };
    const union = (p: Map<string, string>, x: string, y: string) => {
      if (!p.has(x)) p.set(x, x);
      if (!p.has(y)) p.set(y, y);
      p.set(find(p, x), find(p, y));
    };
    chains.forEach((c, i) => {
      const f = fin[i] as [number, number][];
      const ea = nk(c.pts[0] as [number, number], c.ends[0]);
      const eb = nk(c.pts[c.pts.length - 1] as [number, number], c.ends[1]);
      const qa = nk(f[0] as [number, number], c.ends[0]);
      const qb = nk(f[f.length - 1] as [number, number], c.ends[1]);
      exact.set(ea, (exact.get(ea) ?? 0) + 1);
      exact.set(eb, (exact.get(eb) ?? 0) + 1);
      quant.set(qa, (quant.get(qa) ?? 0) + 1);
      quant.set(qb, (quant.get(qb) ?? 0) + 1);
      union(parentE, ea, eb);
      union(parentQ, qa, qb);
      // two distinct nodes must stay distinct
      if (ea !== eb) expect(qa).not.toBe(qb);
      else expect(qa).toBe(qb);
    });
    expect(quant.size).toBe(exact.size);
    const degrees = (m: Map<string, number>) => [...m.values()].sort((x, y) => x - y);
    expect(degrees(quant)).toEqual(degrees(exact));
    const comps = (p: Map<string, string>) => new Set([...p.keys()].map((k) => find(p, k))).size;
    expect(comps(parentQ)).toBe(comps(parentE));
  });

  test("0 interiorNodePoints", () => {
    const endPts = new Set<string>();
    for (const f of fin) {
      const a = f[0] as [number, number];
      const b = f[f.length - 1] as [number, number];
      endPts.add(`${String(a[0])},${String(a[1])}`);
      endPts.add(`${String(b[0])},${String(b[1])}`);
    }
    let n = 0;
    for (const f of fin)
      for (let i = 1; i < f.length - 1; i++) {
        const p = f[i] as [number, number];
        if (endPts.has(`${String(p[0])},${String(p[1])}`)) n++;
      }
    expect(n).toBe(0);
  });

  test("final points are cell centres and every chain keeps at least two points", () => {
    for (const f of fin) {
      expect(f.length).toBeGreaterThanOrEqual(2);
      for (const [x, y] of f) {
        expect(x).toBe(cellMicro(quantCell(x)));
        expect(y).toBe(cellMicro(quantCell(y)));
      }
      const [tx, ty] = homeTile(f, TILE_DEG);
      const [sx, sy] = tileOfMicro(
        Math.min(...f.map((p) => p[0])),
        Math.min(...f.map((p) => p[1])),
      );
      expect([tx, ty]).toEqual([sx, sy]);
    }
  });
});

test("streetCm within 0.01% of chainCm on every Middlesex 1992 routable chain", () => {
  for (const c of chainsOf(1992)) {
    const a = chainCm(c.pts);
    const b = streetCm(c.pts);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.max(1, a * 1e-4));
  }
});
