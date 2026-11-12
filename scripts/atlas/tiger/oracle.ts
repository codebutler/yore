// scripts/atlas/tiger/oracle.ts
// The oracle for the composite TIGER router (apps/atlas/tiger/graph-router.ts):
// exhaustive `route` over every routable chain of a routing fixture against
// `routeLeg` over the graph and the stops' windows, both on the same decoded
// disc data (routing-fixture.ts). Used by oracle.test.ts (Middlesex) and
// measure.mjs (whole states). The bar (Global Constraints of the TIGER plan)
// is never loosened: stops within one tile of each other route identically
// (same TLIDs, same cost; an equal-cost different route is a tie, counted);
// longer pairs cost at most 1% more than exact on Quickest. Shortest is exact
// by ellipse pruning, so a Shortest leg is held to the identical bar whenever
// its ellipse fits the tile budget; a leg over the budget is `approximate`
// (a miss when `approximateIsMiss`, else tallied with its excess).

import { route, type RouteOptions } from "../../../apps/atlas/router.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { tileKey, tileOf, type TileChain } from "../../../apps/atlas/tiger/format.ts";
import {
  compositeTlids,
  moveSnap,
  reachesGraph,
  routeLeg,
  SHORTEST_TILE_BUDGET,
  stopWindow,
  windowTiles,
  type StopWindow,
} from "../../../apps/atlas/tiger/graph-router.ts";
import type { RoutingFixture } from "./routing-fixture.ts";

const QUICK: RouteOptions = { objective: "quickest", avoidTolls: false, avoidFerries: false };
const SHORT: RouteOptions = { ...QUICK, objective: "shortest" };

export interface OracleOptions {
  /** Routable pairs of each kind (near, far). */
  pairs: number;
  seed?: number;
  /** Far pairs are more than this many metres apart; default: more than one tile. */
  farMeters?: number;
  /** A Shortest leg over the tile budget counts as a miss (the Middlesex fixture). */
  approximateIsMiss: boolean;
  budget?: number;
}

export interface Tally {
  near: number;
  far: number;
  nearUnroutable: number;
  farUnroutable: number;
  /** Pairs one objective routes and the other does not (there should be none). */
  mixed: string[];
  ties: string[];
  misses: string[];
  /** Shortest legs over the tile budget, with their excess over exact. */
  approximate: string[];
  maxExcess: { quickest: number; shortest: number };
  /** Tiles each Shortest leg's ellipse loaded (fitting legs only). */
  ellipse: number[];
  /** Stop windows by final radius. */
  radii: Map<number, number>;
  /** Stops whose window reached its largest radius without reaching the graph. */
  unreached: number;
  /** Compressed local.bin bytes each stop's window read. */
  windowBytes: number[];
}

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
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
export function midpoint(c: TileChain): [number, number] {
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

/**
 * Runs the oracle. Stops are chain midpoints, picked from the chains in TLID
 * order, so a seed picks the same far pairs at every tile size; near pairs
 * (Chebyshev tile distance ≤ 1) and far pairs draw from separate streams.
 */
export async function runOracle(fx: RoutingFixture, opts: OracleOptions): Promise<Tally> {
  const seed = opts.seed ?? 1992;
  const budget = opts.budget ?? SHORTEST_TILE_BUDGET;
  const stops = [...fx.all].sort((a, b) => a.tlid - b.tlid);
  const mids = stops.map(midpoint);
  const tiles = mids.map((m) => tileOf(m[0], m[1], fx.deg));
  const cheb = (i: number, j: number) =>
    Math.max(Math.abs(tiles[i]![0] - tiles[j]![0]), Math.abs(tiles[i]![1] - tiles[j]![1]));
  const isFar = (i: number, j: number) =>
    opts.farMeters === undefined
      ? cheb(i, j) > 1
      : haversineMeters(mids[i]![0], mids[i]![1], mids[j]![0], mids[j]![1]) > opts.farMeters;
  const t: Tally = {
    near: 0,
    far: 0,
    nearUnroutable: 0,
    farUnroutable: 0,
    mixed: [],
    ties: [],
    misses: [],
    approximate: [],
    maxExcess: { quickest: 0, shortest: 0 },
    ellipse: [],
    radii: new Map(),
    unreached: 0,
    windowBytes: [],
  };
  const windows = new Map<number, StopWindow>();
  const window = async (i: number): Promise<StopWindow> => {
    let w = windows.get(i);
    if (w) return w;
    w = await stopWindow(fx.graph, mids[i]![0], mids[i]![1], fx.load, fx.deg);
    windows.set(i, w);
    t.radii.set(w.radius, (t.radii.get(w.radius) ?? 0) + 1);
    if (!w.snap || !reachesGraph(fx.graph, w.local, w.snap)) t.unreached++;
    let bytes = 0;
    for (const [x, y] of windowTiles(tiles[i]![0], tiles[i]![1], w.radius))
      bytes += fx.blockBytes.get(tileKey(x, y)) ?? 0;
    t.windowBytes.push(bytes);
    return w;
  };
  let pair = 0;
  for (const near of [true, false]) {
    const rand = rng(near ? seed : seed + 1);
    const pick = () => Math.floor(rand() * stops.length);
    for (
      let attempt = 0;
      (near ? t.near : t.far) < opts.pairs && attempt < 4 * opts.pairs;
      attempt++
    ) {
      const i = pick();
      let j = pick();
      for (let k = 0; near ? cheb(i, j) > 1 : !isFar(i, j); k++) {
        if (k > 100_000) throw new Error("no partner stop");
        j = pick();
      }
      const id = pair++;
      const wa = await window(i);
      const wb = await window(j);
      if (!wa.snap || !wb.snap) throw new Error(`pair ${id}: a stop did not snap`);
      const xa = moveSnap(wa.local.net, wa.snap, fx.exact.net)!;
      const xb = moveSnap(wb.local.net, wb.snap, fx.exact.net)!;
      let routable = false;
      let unroutable = false;
      for (const o of [QUICK, SHORT]) {
        const shortest = o.objective === "shortest";
        const exact = route(fx.exact.net, xa, xb, o);
        const leg = await routeLeg(fx.graph, wa, wb, o, fx.load, budget, fx.deg);
        const tag = `pair ${id} (${near ? "near" : "far"}, ${o.objective}, TLIDs ${stops[i]!.tlid}→${stops[j]!.tlid})`;
        if (!exact || !leg) {
          if (exact || leg)
            t.misses.push(
              `${tag}: exact ${exact ? "route" : "null"}, hier ${leg ? "route" : "null"}`,
            );
          else unroutable = true;
          continue;
        }
        routable = true;
        const comp = leg.path;
        const x = shortest ? exact.meters : exact.seconds;
        const y = shortest ? comp.meters : comp.seconds;
        const excess = x === 0 ? 0 : (y - x) / x;
        const line = `${tag}: exact ${x}, hier ${y} (+${(100 * excess).toFixed(4)}%)`;
        if (shortest && leg.approximate) {
          if (opts.approximateIsMiss) t.misses.push(`${line} over the tile budget`);
          else t.approximate.push(line);
          if (y < x - 1e-6) t.misses.push(`${line} below exact`);
          continue;
        }
        if (shortest) t.ellipse.push(leg.tiles);
        t.maxExcess[o.objective] = Math.max(t.maxExcess[o.objective], excess);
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

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** One summary line, then each tie, approximate leg and miss verbatim. */
export function reportLines(label: string, t: Tally, budget = SHORTEST_TILE_BUDGET): string[] {
  const out = [
    `oracle ${label}: near ${t.near} (${t.nearUnroutable} unroutable), far ${t.far} (${t.farUnroutable} unroutable), mixed ${t.mixed.length}, ` +
      `ties ${t.ties.length}, misses ${t.misses.length}, approximate ${t.approximate.length}, max excess quickest ` +
      `${(100 * t.maxExcess.quickest).toFixed(4)}% shortest ${(100 * t.maxExcess.shortest).toFixed(4)}%, ` +
      `ellipse tiles max ${t.ellipse.length ? Math.max(...t.ellipse) : 0} mean ${mean(t.ellipse).toFixed(1)} ` +
      `(budget ${budget}), window radii ${JSON.stringify([...t.radii].sort((a, b) => a[0] - b[0]))}, ` +
      `unreached ${t.unreached}, window bytes mean ${Math.round(mean(t.windowBytes))}`,
  ];
  for (const l of t.mixed) out.push(`  mixed ${l}`);
  for (const l of t.ties) out.push(`  tie ${l}`);
  for (const l of t.approximate) out.push(`  approximate ${l}`);
  for (const l of t.misses) out.push(`  miss ${l}`);
  return out;
}
