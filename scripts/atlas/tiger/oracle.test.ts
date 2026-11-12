// The oracle for the composite TIGER router (apps/atlas/tiger/graph-router.ts):
// exhaustive `route` over every routable Middlesex County chain against
// `routeComposite` over the graph and the stops' windows, built from the same
// decoded disc data (routing-fixture.ts). The bar (Global Constraints of the
// TIGER plan) is never loosened: stops within one tile of each other route
// identically (same TLIDs, same cost; an equal-cost different route is a tie,
// counted); longer pairs cost at most 1% more than exact on Quickest. Shortest
// is exact by ellipse pruning (graph-router.ts `routeLeg`), so every Shortest
// pair is held to the near bar whenever its ellipse fits the tile budget —
// on this fixture, every pair.

import { describe, expect, test } from "bun:test";
import { route, type RouteOptions } from "../../../apps/atlas/router.ts";
import { chainCm, NO_IDENTITY, tileOf, type TileChain } from "../../../apps/atlas/tiger/format.ts";
import {
  compositeTlids,
  moveSnap,
  routeLeg,
  SHORTEST_TILE_BUDGET,
  stopWindow,
} from "../../../apps/atlas/tiger/graph-router.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import type { Vintage } from "./reader.ts";
import { routingFixture } from "./routing-fixture.ts";

const QUICK: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
const SHORT: RouteOptions = { ...QUICK, objective: "shortest" };
const PAIRS = 150;

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The point halfway along a chain, degrees. */
function midpoint(c: TileChain): [number, number] {
  const pts = c.pts.map((p): [number, number] => [p[0] / 1e6, p[1] / 1e6]);
  let total = 0;
  for (let k = 1; k < pts.length; k++)
    total += haversineMeters(pts[k - 1]![0], pts[k - 1]![1], pts[k]![0], pts[k]![1]);
  let want = total / 2;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1]!;
    const b = pts[k]!;
    const m = haversineMeters(a[0], a[1], b[0], b[1]);
    if (want <= m || k === pts.length - 1) {
      const u = m === 0 ? 0 : Math.min(1, want / m);
      return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    }
    want -= m;
  }
  return pts[0]!;
}

interface Tally {
  near: number;
  far: number;
  nearUnroutable: number;
  farUnroutable: number;
  /** Pairs one objective routes and the other does not (there should be none). */
  mixed: string[];
  ties: string[];
  misses: string[];
  maxExcess: { quickest: number; shortest: number };
  /** Tiles each Shortest leg's ellipse loaded. */
  ellipse: number[];
  radii: Map<number, number>;
}

async function oracle(v: Vintage): Promise<Tally> {
  const fx = await routingFixture(v);
  const rand = rng(1992);
  const mids = fx.all.map(midpoint);
  const tiles = mids.map((m) => tileOf(m[0], m[1]));
  const cheb = (i: number, j: number) =>
    Math.max(Math.abs(tiles[i]![0] - tiles[j]![0]), Math.abs(tiles[i]![1] - tiles[j]![1]));
  const pick = () => Math.floor(rand() * fx.all.length);
  const t: Tally = {
    near: 0,
    far: 0,
    nearUnroutable: 0,
    farUnroutable: 0,
    mixed: [],
    ties: [],
    misses: [],
    maxExcess: { quickest: 0, shortest: 0 },
    ellipse: [],
    radii: new Map(),
  };
  let pair = 0;
  for (const near of [true, false]) {
    for (let attempt = 0; (near ? t.near : t.far) < PAIRS && attempt < 4 * PAIRS; attempt++) {
      const i = pick();
      let j = pick();
      for (let k = 0; cheb(i, j) <= 1 !== near; k++) {
        if (k > 100_000) throw new Error("no partner stop");
        j = pick();
      }
      const id = pair++;
      const wa = await stopWindow(fx.graph, mids[i]![0], mids[i]![1], fx.load);
      const wb = await stopWindow(fx.graph, mids[j]![0], mids[j]![1], fx.load);
      for (const w of [wa, wb]) t.radii.set(w.radius, (t.radii.get(w.radius) ?? 0) + 1);
      if (!wa.snap || !wb.snap) throw new Error(`pair ${id}: a stop did not snap`);
      const xa = moveSnap(wa.local.net, wa.snap, fx.exact.net)!;
      const xb = moveSnap(wb.local.net, wb.snap, fx.exact.net)!;
      let routable = false;
      let unroutable = false;
      for (const o of [QUICK, SHORT]) {
        const shortest = o.objective === "shortest";
        const exact = route(fx.exact.net, xa, xb, o);
        const leg = await routeLeg(fx.graph, wa, wb, o, fx.load);
        const tag = `pair ${id} (${near ? "near" : "far"}, ${o.objective})`;
        if (!exact || !leg) {
          if (exact || leg)
            t.misses.push(
              `${tag}: exact ${exact ? "route" : "null"}, hier ${leg ? "route" : "null"}`,
            );
          else unroutable = true;
          continue;
        }
        routable = true;
        if (shortest) {
          if (leg.approximate) t.misses.push(`${tag}: over the tile budget on the fixture`);
          t.ellipse.push(leg.tiles);
        }
        const comp = leg.path;
        const x = shortest ? exact.meters : exact.seconds;
        const y = shortest ? comp.meters : comp.seconds;
        const excess = x === 0 ? 0 : (y - x) / x;
        t.maxExcess[o.objective] = Math.max(t.maxExcess[o.objective], excess);
        const line = `${tag}: exact ${x}, hier ${y} (+${(100 * excess).toFixed(4)}%)`;
        if (near || shortest) {
          // Identical: same chains and cost; a different sequence only on an exact tie.
          const xs = exact.edges.map((e) => fx.exact.net.roads[fx.exact.net.edges[e]!.road]!.tlid);
          const ys = compositeTlids(fx.graph, leg.local, comp);
          const same = xs.length === ys.length && xs.every((tl, k) => tl === ys[k]);
          if (same && Math.abs(y - x) <= 1e-6 * x) continue;
          if (!same && Math.abs(y - x) <= 1e-9 * x) t.ties.push(line);
          else t.misses.push(line);
        } else if (!(y >= x - 1e-6 && y <= 1.01 * x)) t.misses.push(line);
      }
      if (routable && !unroutable) {
        if (near) t.near++;
        else t.far++;
      } else if (!routable) {
        if (near) t.nearUnroutable++;
        else t.farUnroutable++;
      } else t.mixed.push(`pair ${id}: routes on one objective only`);
    }
  }
  return t;
}

function report(v: Vintage, t: Tally): void {
  console.log(
    `oracle ${v}: near ${t.near} (${t.nearUnroutable} unroutable), far ${t.far} (${t.farUnroutable} unroutable), mixed ${t.mixed.length}, ` +
      `ties ${t.ties.length}, misses ${t.misses.length}, max excess quickest ` +
      `${(100 * t.maxExcess.quickest).toFixed(4)}% shortest ${(100 * t.maxExcess.shortest).toFixed(4)}%, ` +
      `ellipse tiles max ${Math.max(...t.ellipse)} mean ${(t.ellipse.reduce((a, b) => a + b, 0) / t.ellipse.length).toFixed(1)} ` +
      `(budget ${SHORTEST_TILE_BUDGET}), ` +
      `window radii ${JSON.stringify([...t.radii].sort((a, b) => a[0] - b[0]))}`,
  );
  for (const l of t.ties) console.log(`  tie ${l}`);
  for (const l of t.misses) console.log(`  miss ${l}`);
}

describe("composite router oracle, Middlesex", () => {
  for (const v of [1992, 2006] as const)
    test(`oracle ${v}`, async () => {
      const t = await oracle(v);
      report(v, t);
      expect(t.near).toBeGreaterThanOrEqual(PAIRS);
      expect(t.far).toBeGreaterThanOrEqual(PAIRS);
      expect(t.mixed).toEqual([]);
      expect(t.misses).toEqual([]);
    }, 240_000);

  for (const v of [1992, 2006] as const)
    test(`tiles are lossless, ${v}`, async () => {
      // Every routable chain of the county comes back from local.bin once,
      // as written plus its cm (unnamed identity normalised to "").
      const fx = await routingFixture(v);
      expect(fx.all.length).toBe(fx.chains.length);
      const back = new Map(fx.all.map((c) => [c.tlid, c]));
      for (const c of fx.chains) {
        const d = back.get(c.tlid)!;
        expect(d).toBeDefined();
        expect(d).toEqual({
          ...c,
          cm: chainCm(c.pts),
          road: { ...c.road, identity: c.road.identity ?? NO_IDENTITY },
        });
      }
    }, 60_000);
});
