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
    expect(douglasPeucker(long(5), 4)[0]).toEqual([LON, LAT]);
    expect(douglasPeucker(long(5), 4)[2]).toEqual([LON + 2000, LAT]);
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
    const byKey = (x: [string, unknown], y: [string, unknown]) => x[0].localeCompare(y[0]);
    // Colliding set with a min-TLID tie: both ends of chain 7 share a cell.
    const set: NodeEnd[] = [
      { point: [1000, 1000], layer: 0, tlid: 7 },
      { point: [1003, 1000], layer: 0, tlid: 7 },
      { point: [1006, 1001], layer: 0, tlid: 8 },
      { point: [1009, 1002], layer: 0, tlid: 3 },
      { point: [1020, 1000], layer: 0, tlid: 2 },
      { point: [1000, 1000], layer: 1, tlid: 7 },
      { point: [1005, 1005], layer: 1, tlid: 9 },
    ];
    const want = planNudges(set);
    expect(want.count).toBeGreaterThan(0);
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let r = 0; r < 20; r++) {
      const shuffled = [...set];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j] as NodeEnd, shuffled[i] as NodeEnd];
      }
      const got = planNudges(shuffled);
      expect([...got.moves].sort(byKey)).toEqual([...want.moves].sort(byKey));
    }
    const ends = endsOf(chainsOf(1992));
    const fwd = planNudges(ends);
    expect(fwd.count).toBeGreaterThan(0);
    const rev = planNudges([...ends].reverse());
    expect([...rev.moves].sort(byKey)).toEqual([...fwd.moves].sort(byKey));
    expect(rev.count).toBe(fwd.count);
  });

  test("a chain's two ends, distinct points on different layers in one cell, are separated", () => {
    const p: NodeEnd = { point: [1000, 1000], layer: 0, tlid: 5 };
    const q: NodeEnd = { point: [1003, 1000], layer: 1, tlid: 5 };
    const { moves, count } = planNudges([p, q]);
    expect(count).toBe(1);
    expect(moves.get(nk(q.point, 1))).toEqual([quantCell(1003) + 1, quantCell(1000)]);
    const fin = finalPoints([p.point, q.point], [0, 1], moves);
    expect(fin[0]).not.toEqual(fin[1] as [number, number]);
  });

  test("a loop whose two ends are one point on two layers moves as one and stays a loop", () => {
    const P: [number, number] = [1003, 1000];
    const ends: NodeEnd[] = [
      { point: [1000, 1000], layer: 0, tlid: 1 },
      { point: P, layer: 0, tlid: 9 },
      { point: P, layer: 1, tlid: 9 },
    ];
    const { moves } = planNudges(ends);
    const a = moves.get(nk(P, 0));
    expect(a).toBeDefined();
    expect(moves.get(nk(P, 1))).toEqual(a);
    const loop: [number, number][] = [P, [2000, 2000], P];
    const fin = finalPoints(loop, [0, 1], moves);
    expect(fin[0]).toEqual(fin[fin.length - 1] as [number, number]);
    const rev = planNudges([...ends].reverse());
    const byKey = (x: [string, unknown], y: [string, unknown]) => x[0].localeCompare(y[0]);
    expect([...rev.moves].sort(byKey)).toEqual([...moves].sort(byKey));
  });

  test("a node at the west/south tile edge cannot move W or S", () => {
    // Cell (0,0) of tile (0,0); E and N are taken, W and S leave the tile: goes NE.
    const ends: NodeEnd[] = [
      { point: [10, 10], layer: 0, tlid: 1 },
      { point: [13, 12], layer: 0, tlid: 2 },
      { point: [30, 10], layer: 0, tlid: 3 },
      { point: [10, 30], layer: 0, tlid: 4 },
    ];
    expect(planNudges(ends).moves.get(nk([13, 12], 0))).toEqual([1, 1]);
  });

  test("a node in a negative tile's east column goes N", () => {
    // lon -5 and -8 are cell -1, the last cell of tile -1; E would be tile 0.
    const ends: NodeEnd[] = [
      { point: [-5, 1000], layer: 0, tlid: 1 },
      { point: [-8, 1000], layer: 0, tlid: 2 },
    ];
    expect(planNudges(ends).moves.get(nk([-8, 1000], 0))).toEqual([-1, 51]);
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
      const pa = c.pts[0] as [number, number];
      const pb = c.pts[c.pts.length - 1] as [number, number];
      const same = pa[0] === pb[0] && pa[1] === pb[1];
      const fa = f[0] as [number, number];
      const fb = f[f.length - 1] as [number, number];
      const fsame = fa[0] === fb[0] && fa[1] === fb[1];
      // distinct end points stay distinct points (layers ignored); a loop stays one
      expect(fsame).toBe(same);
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

test("homeTile is the tile of the SW corner of a bbox spanning tile boundaries", () => {
  expect(
    homeTile(
      [
        [49_990, 49_990],
        [50_010, 50_010],
      ],
      TILE_DEG,
    ),
  ).toEqual([0, 0]);
  expect(
    homeTile(
      [
        [-10, 10],
        [30, 60_000],
      ],
      TILE_DEG,
    ),
  ).toEqual([-1, 0]);
});

test("streetCm within 0.01% of chainCm on every Middlesex 1992 routable chain", () => {
  for (const c of chainsOf(1992)) {
    const a = chainCm(c.pts);
    const b = streetCm(c.pts);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.max(1, a * 1e-4));
  }
});
