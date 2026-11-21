// scripts/atlas/tiger/oracle.ts
// The oracle for the composite TIGER router (apps/atlas/tiger/graph-router.ts):
// exhaustive `route` over every routable chain of a routing fixture against
// `routeLeg` over the graph and the stops' windows, both on the same decoded
// disc data (routing-fixture.ts). Used by oracle.test.ts (Middlesex). The bar (Global Constraints of the TIGER plan)
// is never loosened. Both objectives are exact by ellipse pruning (controller
// ruling on Task 9), so every leg whose ellipse fits the byte budget routes
// identically to exact (same TLIDs, same cost; an equal-cost different route
// is a tie, counted). A leg over the budget is `approximate` (a miss when
// `approximateIsMiss`, else tallied per objective with its excess); a leg the
// router finds no route for within the budget while exact has one is tallied
// apart (`noRouteBudget`); a wrong "unroutable" is a miss.

import { atIndex, must } from "../../../apps/atlas/must.ts";
import { route, type RouteOptions } from "../../../apps/atlas/router.ts";
import { haversineMeters } from "../../../apps/atlas/network.ts";
import { tileKey, tileOf, type TileChain } from "../../../apps/atlas/tiger/format.ts";
import {
  compositeTlids,
  moveSnap,
  reachesGraph,
  ellipseTiles,
  isRoute,
  reachMeters,
  routeLeg,
  byteBudget,
  ROUTE_BYTE_BUDGET,
  stopWindow,
  windowTiles,
  type RouteBudget,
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
  /** A leg of either objective over the budget counts as a miss (the Middlesex fixture). */
  approximateIsMiss: boolean;
  /** Default: the app's, `ROUTE_BYTE_BUDGET` compressed local.bin bytes (a number is tiles). */
  budget?: RouteBudget | number;
  /**
   * Called every 10 pairs ("near 40/150"), to show how far a long run got.
   * Not a keep-alive: under `bun test --parallel` a test's output reaches
   * the runner only when the test ends, so these lines never reset an idle
   * watchdog.
   */
  progress?: (msg: string) => void;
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
  /** Legs over the budget, with their excess over exact, per objective. */
  approximate: { quickest: string[]; shortest: string[] };
  /** Legs with no route within the budget where exact has one. */
  noRouteBudget: string[];
  /** Pairs neither routes, where the router said "budget" rather than "unroutable". */
  bothNullBudget: number;
  /** The largest excess over exact among legs that fit the budget (an
   *  identical leg is 0; a tie is within 1e-9), per objective. */
  maxExcess: { quickest: number; shortest: number };
  /** The largest excess over exact among approximate (over-budget) legs,
   *  per objective. Kept apart: those legs are allowed to cost more. */
  approximateMaxExcess: { quickest: number; shortest: number };
  /** Tiles each fitting leg's ellipse loaded, per objective. */
  ellipse: { quickest: number[]; shortest: number[] };
  /** Tiles each over-budget leg's ellipse would need, per objective. */
  overEllipse: { quickest: number[]; shortest: number[] };
  /** Stop windows by final radius. */
  radii: Map<number, number>;
  /** Stops whose window reached its largest radius without reaching the graph. */
  unreached: number;
  /** Those stops' TLIDs (chain ids on a street disc), in the order met. */
  unreachedStops: number[];
  /** Each pair neither objective routes: "pair N (near|far, TLIDs a→b)". */
  unroutable: string[];
  /** Compressed local.bin bytes each stop's window read. */
  windowBytes: number[];
}

/** The statewide disc oracle's options (oracle.test.ts on the committed CT
 *  1992 disc, oracle-iso.ts on any built disc): far pairs cross counties,
 *  and a leg over the byte budget is approximate (labelled in the app). */
export const STATEWIDE = Object.freeze({
  pairs: 150,
  farMeters: 30_000,
  approximateIsMiss: false,
});

/**
 * Why a run fails the bar, or [] when it passes: any pair routed on one
 * objective only, any miss, any leg with no route within the budget where
 * exact has one, or fewer routable pairs of a kind than asked for (a run
 * that tested less than it says is no pass).
 */
export function oracleFailures(t: Tally, pairs: number): string[] {
  const out: string[] = [];
  if (t.mixed.length) out.push(`${String(t.mixed.length)} mixed`);
  if (t.misses.length) out.push(`${String(t.misses.length)} misses`);
  if (t.noRouteBudget.length)
    out.push(`${String(t.noRouteBudget.length)} with no route within budget`);
  if (t.near < pairs) out.push(`only ${String(t.near)} of ${String(pairs)} near pairs routed`);
  if (t.far < pairs) out.push(`only ${String(t.far)} of ${String(pairs)} far pairs routed`);
  return out;
}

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
export function midpoint(c: TileChain): [number, number] {
  const pts = c.pts.map((p): [number, number] => [p[0] / 1e6, p[1] / 1e6]);
  let total = 0;
  for (let k = 1; k < pts.length; k++)
    total += haversineMeters(
      atIndex(pts, k - 1)[0],
      atIndex(pts, k - 1)[1],
      atIndex(pts, k)[0],
      atIndex(pts, k)[1],
    );
  let want = total / 2;
  for (let k = 1; k < pts.length; k++) {
    const a = atIndex(pts, k - 1);
    const b = atIndex(pts, k);
    const m = haversineMeters(a[0], a[1], b[0], b[1]);
    if (want <= m || k === pts.length - 1) {
      const u = m === 0 ? 0 : Math.min(1, want / m);
      return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    }
    want -= m;
  }
  return atIndex(pts, 0);
}

/** One candidate pair of stops: chain midpoints, degrees. */
export interface StopPair {
  near: boolean;
  /** The stops' chains (indices into the fixture's chains in TLID order). */
  i: number;
  j: number;
  /** Their TLIDs (chain ids on a street fixture). */
  tlids: [number, number];
  a: [number, number];
  b: [number, number];
}

/** The stops a fixture's pairs draw from: its chains in TLID order, their midpoints and tiles. */
interface PairSource {
  stops: TileChain[];
  mids: [number, number][];
  tiles: [number, number][];
  cheb: (i: number, j: number) => number;
  isFar: (i: number, j: number) => boolean;
}

function pairSource(fx: RoutingFixture, farMeters: number | undefined): PairSource {
  const stops = [...fx.all].sort((a, b) => a.tlid - b.tlid);
  const mids = stops.map(midpoint);
  const tiles = mids.map((m) => tileOf(m[0], m[1], fx.deg));
  const cheb = (i: number, j: number) =>
    Math.max(
      Math.abs(atIndex(tiles, i)[0] - atIndex(tiles, j)[0]),
      Math.abs(atIndex(tiles, i)[1] - atIndex(tiles, j)[1]),
    );
  const isFar = (i: number, j: number) =>
    farMeters === undefined
      ? cheb(i, j) > 1
      : haversineMeters(
          atIndex(mids, i)[0],
          atIndex(mids, i)[1],
          atIndex(mids, j)[0],
          atIndex(mids, j)[1],
        ) > farMeters;
  return { stops, mids, tiles, cheb, isFar };
}

/**
 * The endless stream of one kind's candidate pairs (near: Chebyshev tile
 * distance ≤ 1; far: `isFar`), each draw from its own mulberry32 stream:
 * near from `seed`, far from `seed + 1`.
 */
function* pairStream(src: PairSource, near: boolean, seed: number): Generator<StopPair> {
  const rand = rng(near ? seed : seed + 1);
  const pick = () => Math.floor(rand() * src.stops.length);
  for (;;) {
    const i = pick();
    let j = pick();
    for (let k = 0; near ? src.cheb(i, j) > 1 : !src.isFar(i, j); k++) {
      if (k > 100_000) throw new Error("no partner stop");
      j = pick();
    }
    yield {
      near,
      i,
      j,
      tlids: [atIndex(src.stops, i).tlid, atIndex(src.stops, j).tlid],
      a: atIndex(src.mids, i),
      b: atIndex(src.mids, j),
    };
  }
}

/**
 * The oracle's candidate pairs, routable or not: the first `pairs` near
 * pairs then the first `pairs` far ones `runOracle` would draw with this
 * seed (it skips no candidate; it stops each kind once enough route). Stops
 * are chain midpoints in degrees, so another fixture of the same ground can
 * route the same points (format-parity.test.ts).
 */
export function samplePairs(
  fx: RoutingFixture,
  opts: { pairs: number; seed: number; farMeters?: number },
): StopPair[] {
  const src = pairSource(fx, opts.farMeters);
  const out: StopPair[] = [];
  for (const near of [true, false]) {
    const it = pairStream(src, near, opts.seed);
    for (let n = 0; n < opts.pairs; n++) out.push(it.next().value as StopPair);
  }
  return out;
}

/**
 * Runs the oracle. Stops are chain midpoints, picked from the chains in TLID
 * order, so a seed picks the same far pairs at every tile size; near pairs
 * (Chebyshev tile distance ≤ 1) and far pairs draw from separate streams
 * (`pairStream`).
 */
export async function runOracle(fx: RoutingFixture, opts: OracleOptions): Promise<Tally> {
  const seed = opts.seed ?? 1992;
  const budget = opts.budget ?? fixtureByteBudget(fx);
  const src = pairSource(fx, opts.farMeters);
  const { stops, mids, tiles } = src;
  const t: Tally = {
    near: 0,
    far: 0,
    nearUnroutable: 0,
    farUnroutable: 0,
    mixed: [],
    ties: [],
    misses: [],
    approximate: { quickest: [], shortest: [] },
    noRouteBudget: [],
    bothNullBudget: 0,
    maxExcess: { quickest: 0, shortest: 0 },
    approximateMaxExcess: { quickest: 0, shortest: 0 },
    ellipse: { quickest: [], shortest: [] },
    overEllipse: { quickest: [], shortest: [] },
    radii: new Map(),
    unreached: 0,
    unreachedStops: [],
    unroutable: [],
    windowBytes: [],
  };
  const windows = new Map<number, StopWindow>();
  const window = async (i: number): Promise<StopWindow> => {
    let w = windows.get(i);
    if (w) return w;
    w = await stopWindow(fx.graph, atIndex(mids, i)[0], atIndex(mids, i)[1], fx.load, fx.deg);
    windows.set(i, w);
    t.radii.set(w.radius, (t.radii.get(w.radius) ?? 0) + 1);
    if (!w.snap || !reachesGraph(fx.graph, w.makeLocal(), w.snap)) {
      t.unreached++;
      t.unreachedStops.push(atIndex(stops, i).tlid);
    }
    let bytes = 0;
    for (const [x, y] of windowTiles(atIndex(tiles, i)[0], atIndex(tiles, i)[1], w.radius))
      bytes += fx.blockBytes.get(tileKey(x, y)) ?? 0;
    t.windowBytes.push(bytes);
    return w;
  };
  let pair = 0;
  for (const near of [true, false]) {
    const candidates = pairStream(src, near, seed);
    for (
      let attempt = 0;
      (near ? t.near : t.far) < opts.pairs && attempt < 4 * opts.pairs;
      attempt++
    ) {
      const { i, j } = candidates.next().value as StopPair;
      const id = pair++;
      if (opts.progress && id % 10 === 0)
        opts.progress(
          `${near ? "near" : "far"} ${String(near ? t.near : t.far)}/${String(opts.pairs)}`,
        );
      const wa = await window(i);
      const wb = await window(j);
      if (!wa.snap || !wb.snap) throw new Error(`pair ${String(id)}: a stop did not snap`);
      const xa = must(
        moveSnap(wa.makeLocal().net, wa.snap, fx.exact.net),
        "moveSnap(wa.makeLocal().net, wa.snap, fx.exact.net)",
      );
      const xb = must(
        moveSnap(wb.makeLocal().net, wb.snap, fx.exact.net),
        "moveSnap(wb.makeLocal().net, wb.snap, fx.exact.net)",
      );
      let routable = false;
      let unroutable = false;
      for (const o of [QUICK, SHORT]) {
        const shortest = o.objective === "shortest";
        const obj = o.objective;
        const exact = route(fx.exact.net, xa, xb, o);
        const leg = await routeLeg(fx.graph, wa, wb, o, fx.load, budget, fx.deg);
        const tag = `pair ${String(id)} (${near ? "near" : "far"}, ${obj}, TLIDs ${String(atIndex(stops, i).tlid)}→${String(atIndex(stops, j).tlid)})`;
        if (!isRoute(leg)) {
          if (exact && leg.noRoute === "budget") {
            t.noRouteBudget.push(
              `${tag}: exact ${String(shortest ? exact.meters : exact.seconds)}, none within budget`,
            );
            routable = true;
          } else if (exact) t.misses.push(`${tag}: exact route, hier "${leg.noRoute}"`);
          else {
            if (leg.noRoute === "budget") t.bothNullBudget++;
            unroutable = true;
          }
          continue;
        }
        if (!exact) {
          t.misses.push(`${tag}: exact null, hier route`);
          continue;
        }
        routable = true;
        const comp = leg.path;
        const x = shortest ? exact.meters : exact.seconds;
        const y = shortest ? comp.meters : comp.seconds;
        const excess = x === 0 ? 0 : (y - x) / x;
        const line = `${tag}: exact ${String(x)}, hier ${String(y)} (${excess < 0 ? "" : "+"}${(100 * excess).toFixed(4)}%)`;
        if (leg.approximate) {
          if (opts.approximateIsMiss) t.misses.push(`${line} over the budget`);
          else t.approximate[obj].push(line);
          t.approximateMaxExcess[obj] = Math.max(t.approximateMaxExcess[obj], excess);
          const u = shortest ? comp.meters : reachMeters(comp.seconds);
          t.overEllipse[obj].push(
            must(
              ellipseTiles(leg.a, leg.b, u, Infinity, fx.deg),
              "ellipseTiles(leg.a, leg.b, u, Infinity, fx.deg)",
            ).length,
          );
          if (y < x - 1e-6 * x) t.misses.push(`${line} below exact`);
          continue;
        }
        t.ellipse[obj].push(leg.tiles);
        t.maxExcess[obj] = Math.max(t.maxExcess[obj], excess);
        // Identical: same chains and cost; a different sequence only on an exact tie.
        const xs = exact.edges.map(
          (e) => atIndex(fx.exact.net.roads, atIndex(fx.exact.net.edges, e).road).tlid,
        );
        const ys = compositeTlids(fx.graph, leg.local, comp);
        const same = xs.length === ys.length && xs.every((tl, k) => tl === ys[k]);
        if (same && Math.abs(y - x) <= 1e-6 * x) continue;
        if (!same && Math.abs(y - x) <= 1e-9 * x) t.ties.push(line);
        else t.misses.push(line);
      }
      if (routable && !unroutable) {
        if (near) t.near++;
        else t.far++;
      } else if (!routable) {
        if (near) t.nearUnroutable++;
        else t.farUnroutable++;
        t.unroutable.push(
          `pair ${String(id)} (${near ? "near" : "far"}, TLIDs ${String(atIndex(stops, i).tlid)}→${String(atIndex(stops, j).tlid)})`,
        );
      } else t.mixed.push(`pair ${String(id)}: routes on one objective only`);
    }
  }
  return t;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

const stat = (xs: number[]): string =>
  xs.length ? `max ${String(Math.max(...xs))} mean ${mean(xs).toFixed(1)}` : "none";

/** The app's byte budget over a fixture's tiles (their local.bin block lengths). */
function fixtureByteBudget(fx: RoutingFixture, limit = ROUTE_BYTE_BUDGET): RouteBudget {
  return byteBudget((tx, ty) => fx.blockBytes.get(tileKey(tx, ty)) ?? 0, limit);
}

const pct = (x: number): string => `${(100 * x).toFixed(4)}%`;

/** One summary line, then each tie, approximate leg, miss, unroutable pair and unreached stop verbatim. */
export function reportLines(
  label: string,
  t: Tally,
  budget = `${String(ROUTE_BYTE_BUDGET)} bytes`,
): string[] {
  const out = [
    `oracle ${label}: near ${String(t.near)} (${String(t.nearUnroutable)} unroutable), far ${String(t.far)} (${String(t.farUnroutable)} unroutable, ${String(t.bothNullBudget)} of all unroutable said "budget"), mixed ${String(t.mixed.length)}, ` +
      `ties ${String(t.ties.length)}, misses ${String(t.misses.length)}, ` +
      `over budget (approximate) quickest ${String(t.approximate.quickest.length)} shortest ${String(t.approximate.shortest.length)}, ` +
      `no route within budget ${String(t.noRouteBudget.length)}, ` +
      `max excess within budget quickest ${pct(t.maxExcess.quickest)} shortest ${pct(t.maxExcess.shortest)}, ` +
      `max excess over budget quickest ${pct(t.approximateMaxExcess.quickest)} shortest ${pct(t.approximateMaxExcess.shortest)}, ` +
      `ellipse tiles quickest ${stat(t.ellipse.quickest)} shortest ${stat(t.ellipse.shortest)}, over budget needs quickest ${stat(t.overEllipse.quickest)} shortest ${stat(t.overEllipse.shortest)} ` +
      `(budget ${budget}), window radii ${JSON.stringify([...t.radii].sort((a, b) => a[0] - b[0]))}, ` +
      `unreached ${String(t.unreached)}, window bytes mean ${String(Math.round(mean(t.windowBytes)))}`,
  ];
  for (const l of t.mixed) out.push(`  mixed ${l}`);
  for (const l of t.ties) out.push(`  tie ${l}`);
  for (const l of t.approximate.quickest) out.push(`  approximate ${l}`);
  for (const l of t.approximate.shortest) out.push(`  approximate ${l}`);
  for (const l of t.noRouteBudget) out.push(`  no route within budget ${l}`);
  for (const l of t.misses) out.push(`  miss ${l}`);
  for (const l of t.unroutable) out.push(`  unroutable ${l}`);
  for (const tlid of t.unreachedStops) out.push(`  unreached stop TLID ${String(tlid)}`);
  return out;
}
