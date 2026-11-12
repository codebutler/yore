// apps/atlas/tiger/graph-router.ts
// Routing on a TIGER disc: the long-distance graph (graph.bin) joined to the
// local tiles around the stops (local.bin). Pure and headless (bun-tested);
// it runs in the routing worker.
//
// - A stop's WINDOW is the (2r + 1)² local tiles around its tile, r from
//   `WINDOW_RADIUS`, grown until the stop's piece of the window reaches a
//   graph node (`MAX_WINDOW_RADIUS` at most; `stopWindow`). A route's local
//   network is the windows of its two stops, one `buildTigerNetwork` over
//   their chains (each chain's layers come from the disc, never recomputed
//   on a subset).
// - `routeComposite` is A* over the union: a local node whose (lon, lat,
//   layer) is a graph node (`findNode`) IS that node, and both its local and
//   its graph edges are expanded. A graph-class chain may be in a window and
//   inside a contracted graph edge at once; both cost the same, so either
//   serves.
// - The cost model is `router.route`'s, line for line: Shortest weighs
//   metres, Quickest estimated seconds (`driveSeconds` at TIGER's class
//   speed) plus `CHANGE_PENALTY_S` between named roads (identity keys
//   "id:<identity>"; ramps transparent; the state "no named road yet" for a
//   stop on a ramp). Lengths are the disc's integer centimetres, so a
//   contracted edge costs exactly its member chains. Heuristic: great-circle
//   distance to the goal (Shortest), ÷ `TIGER_MAX_MPH` (Quickest). Avoid
//   ferries makes ferry edges impassable except the two snapped edges.
// - `materialize` makes one `Network` of the windows' chains and the graph
//   edges a route used (their lines fetched by the caller), with each leg as
//   a `PathResult` on it, for the itinerary and the drawn route.

import { haversineMeters, type NetRoad, type Network } from "../network.ts";
import {
  CHANGE_PENALTY_S,
  driveSeconds,
  Heap,
  reverseOf,
  sameEdgeT,
  snap,
  type PathResult,
  type RouteOptions,
  type Snap,
} from "../router.ts";
import { TIGER_MAX_MPH, TIGER_MPH } from "./classes.ts";
import {
  findNode,
  TILE_DEG,
  tileKey,
  tileOf,
  tileOfMicro,
  uniqueChains,
  type TigerGraph,
  type TileChain,
} from "./format.ts";
import { buildTigerNetwork, type NodeKeys, type TopoChain } from "./topology.ts";

/** Tiles around a stop: (2r + 1)². */
export const WINDOW_RADIUS = 2;
/** A window grows until the stop's piece reaches a graph node, to this radius at most. */
export const MAX_WINDOW_RADIUS = 8;

/**
 * A local network: a window's chains made into a network, with each node's
 * key. Road r of `net` is chain r of `chains` (`buildTigerNetwork` keeps the
 * order).
 */
export interface LocalNet {
  net: Network;
  keys: NodeKeys;
  chains: TileChain[];
}

/** Counters a search adds to (the worker's `[atlas-route]` lines). */
export interface SearchStats {
  /** States popped from the heap and expanded. */
  settled: number;
}

/**
 * One step of a composite route. A local step is a directed edge of the local
 * network; a graph step is a graph edge, driven A → B when `forward`. For a
 * local step `forward` says whether the edge runs along its chain's line.
 */
export interface CompositeStep {
  graph: boolean;
  edge: number;
  forward: boolean;
}

/**
 * A composite route, as `router.route`'s `PathResult`: the first and last
 * steps are the snapped local edges, driven only from and to the snaps.
 */
export interface CompositePath {
  steps: CompositeStep[];
  meters: number;
  seconds: number;
}

// ---------------------------------------------------------------- tables

/** Per-network and per-graph cost tables (cm → metres → seconds). */
interface Costs {
  len: Float64Array;
  time: Float64Array;
  ferry: Uint8Array;
  /** Penalty key per edge ("id:<identity>", or kind + name); null for a ramp. */
  key: (string | null)[];
}

const localCosts = new WeakMap<Network, Costs>();
const graphCosts = new WeakMap<TigerGraph, Costs>();

function roadKey(r: NetRoad): string | null {
  if (r.ramp || r.cls === "ramp") return null;
  return r.identity !== undefined ? `id:${r.identity}` : `${r.lvl}:${r.name}`;
}

function localTables(net: Network): Costs {
  const have = localCosts.get(net);
  if (have) return have;
  const m = net.edges.length;
  const len = new Float64Array(m);
  const time = new Float64Array(m);
  const ferry = new Uint8Array(m);
  const key: (string | null)[] = [];
  for (let i = 0; i < m; i++) {
    const e = net.edges[i]!;
    const r = net.roads[e.road]!;
    if (r.cm === undefined || r.cls === undefined)
      throw new Error(`atlas graph router: local road ${e.road} has no cm or class`);
    len[i] = r.cm / 100;
    time[i] = driveSeconds(len[i]!, TIGER_MPH[r.cls]);
    ferry[i] = r.cls === "ferry" ? 1 : 0;
    key.push(roadKey(r));
  }
  const c = { len, time, ferry, key };
  localCosts.set(net, c);
  return c;
}

function graphTables(g: TigerGraph): Costs {
  const have = graphCosts.get(g);
  if (have) return have;
  const m = g.edgeA.length;
  const len = new Float64Array(m);
  const time = new Float64Array(m);
  const ferry = new Uint8Array(m);
  const key: (string | null)[] = [];
  for (let e = 0; e < m; e++) {
    const r = g.roads[g.edgeRoad[e]!]!;
    len[e] = g.edgeCm[e]! / 100;
    time[e] = driveSeconds(len[e]!, TIGER_MPH[r.cls]);
    ferry[e] = r.cls === "ferry" ? 1 : 0;
    key.push(r.cls === "ramp" ? null : `id:${r.identity}`);
  }
  const c = { len, time, ferry, key };
  graphCosts.set(g, c);
  return c;
}

const GOAL = -1;

// ---------------------------------------------------------------- routing

/**
 * The best route from snap `a` to snap `b` (both on `local.net`) over the
 * local network and the graph, or null when none exists.
 */
export function routeComposite(
  g: TigerGraph,
  local: LocalNet,
  a: Snap,
  b: Snap,
  o: RouteOptions,
  stats?: SearchStats,
): CompositePath | null {
  const { net, keys } = local;
  const lc = localTables(net);
  const gc = graphTables(g);
  const quick = o.objective === "quickest";
  const lCost = quick ? lc.time : lc.len;
  const gCost = quick ? gc.time : gc.len;
  const penalty = quick ? CHANGE_PENALTY_S : 0;

  // One name table for both sides.
  const ids = new Map<string, number>();
  const intern = (k: string | null): number => {
    if (k === null) return -1;
    let id = ids.get(k);
    if (id === undefined) ids.set(k, (id = ids.size));
    return id;
  };
  const lName = Int32Array.from(lc.key, intern);
  const gName = Int32Array.from(gc.key, intern);
  const NONE = ids.size;
  const K = quick ? ids.size + 1 : 1;
  const nameOf = (n: number): number => (quick ? (n < 0 ? NONE : n) : 0);

  // Canonical nodes: local 0..nL-1, graph nL..nL+nG-1; a local node on a
  // graph node is that graph node.
  const nL = net.nodes.length / 2;
  const canon = new Int32Array(nL);
  const localOf = new Map<number, number>(); // graph node → local node
  for (let v = 0; v < nL; v++) {
    const gv = findNode(g, keys.lon[v]!, keys.lat[v]!, keys.layer[v] as 0 | 1);
    if (gv >= 0) {
      canon[v] = nL + gv;
      localOf.set(gv, v);
    } else canon[v] = v;
  }
  const lonOf = (c: number): number => (c < nL ? net.nodes[2 * c]! : g.nodeLon[c - nL]! / 1e6);
  const latOf = (c: number): number => (c < nL ? net.nodes[2 * c + 1]! : g.nodeLat[c - nL]! / 1e6);
  const hs = quick ? driveSeconds(1, TIGER_MAX_MPH) : 1;
  const h = (c: number): number => haversineMeters(lonOf(c), latOf(c), b.lon, b.lat) * hs;

  const ea = net.edges[a.edge]!;
  const eb = net.edges[b.edge]!;
  const aName = nameOf(lName[a.edge]!);
  const bName = nameOf(lName[b.edge]!);
  const bCost = lCost[b.edge]!;
  const bFrom = canon[eb.from]!;
  const bTo = canon[eb.to]!;

  // Step codes: local edge i → 2i; graph edge e driven A → B → 4e + 1, B → A → 4e + 3.
  const g0 = new Map<number, number>();
  const prevState = new Map<number, number>();
  const prevStep = new Map<number, number>();
  let goalG = Infinity;
  let goalPrev = -2;
  let goalEdge = -1; // the local directed edge the route ends on
  const heap = new Heap();

  const tb = sameEdgeT(net, a, b);
  if (tb !== null) {
    goalG = Math.abs(tb - a.t) * lCost[a.edge]!;
    heap.push(goalG, GOAL);
  }
  const relax = (state: number, c: number, d: number, from: number, step: number): void => {
    if (d >= (g0.get(state) ?? Infinity)) return;
    g0.set(state, d);
    prevState.set(state, from);
    prevStep.set(state, step);
    heap.push(d + h(c), state);
  };
  const aCost = lCost[a.edge]!;
  // The start state's step says which way the route leaves the snap (a loop
  // chain's ends are one node: the cheaper way wins the state).
  relax(canon[ea.to]! * K + aName, canon[ea.to]!, (1 - a.t) * aCost, -1, 2 * a.edge);
  relax(canon[ea.from]! * K + aName, canon[ea.from]!, a.t * aCost, -1, 2 * reverseOf(net, a.edge));
  const bRev = reverseOf(net, b.edge);

  const enter = (nm: number, en: number, c: number): [number, number] => {
    if (quick && en >= 0) return [en, en !== nm && nm !== NONE ? c + penalty : c];
    return [nm, c];
  };

  while (heap.size > 0) {
    const f = heap.topKey();
    const s = heap.pop();
    if (s === GOAL) {
      if (f > goalG) continue;
      break;
    }
    const c = Math.floor(s / K);
    const nm = s - c * K;
    const d = g0.get(s)!;
    if (f > d + h(c) + 1e-9 * (1 + f)) continue; // stale entry
    if (d >= goalG) continue;
    if (stats) stats.settled++;
    const pen = nm !== bName && nm !== NONE && bName !== NONE ? penalty : 0;
    // Arrive along b's edge at its `from` end, or against it at its `to`
    // end (a loop chain's one node is both: each is tried).
    for (const [end, part, edge] of [
      [bFrom, b.t * bCost, b.edge],
      [bTo, (1 - b.t) * bCost, bRev],
    ] as const) {
      if (c !== end) continue;
      const total = d + part + pen;
      if (total < goalG) {
        goalG = total;
        goalPrev = s;
        goalEdge = edge;
        heap.push(total, GOAL);
      }
    }
    const v = c < nL ? c : (localOf.get(c - nL) ?? -1);
    if (v >= 0)
      for (let i = net.out[v]!; i < net.out[v + 1]!; i++) {
        if (o.avoidFerries && lc.ferry[i]) continue;
        const to = canon[net.edges[i]!.to]!;
        const [next, cost] = enter(nm, lName[i]!, lCost[i]!);
        relax(to * K + next, to, d + cost, s, 2 * i);
      }
    if (c >= nL) {
      const gv = c - nL;
      for (let k = g.first[gv]!; k < g.first[gv + 1]!; k++) {
        const e = g.adjEdge[k]!;
        if (o.avoidFerries && gc.ferry[e]) continue;
        const [next, cost] = enter(nm, gName[e]!, gCost[e]!);
        // A loop is listed twice at its node, consecutively: A → B, then B → A.
        const loopAgain = g.edgeB[e] === gv && k > g.first[gv]! && g.adjEdge[k - 1] === e;
        const fwd = g.edgeA[e] === gv && !loopAgain;
        const to = nL + (fwd ? g.edgeB[e]! : g.edgeA[e]!);
        relax(to * K + next, to, d + cost, s, 4 * e + (fwd ? 1 : 3));
      }
    }
  }
  if (goalG === Infinity) return null;

  const lstep = (i: number): CompositeStep => {
    const e = net.edges[i]!;
    return { graph: false, edge: i, forward: e.seg[0] < e.seg[1] };
  };
  if (goalPrev === -2) {
    if (tb === a.t) return { steps: [], meters: 0, seconds: 0 };
    const forward = tb! > a.t;
    const edge = forward ? a.edge : reverseOf(net, a.edge);
    const frac = Math.abs(tb! - a.t);
    return {
      steps: [lstep(edge)],
      meters: frac * lc.len[a.edge]!,
      seconds: frac * lc.time[a.edge]!,
    };
  }
  const mid: number[] = [];
  let s = goalPrev;
  for (let from = prevState.get(s)!; from !== -1; from = prevState.get(s)!) {
    mid.push(prevStep.get(s)!);
    s = from;
  }
  mid.reverse();
  const startEdge = prevStep.get(s)! / 2;
  const startFrac = startEdge === a.edge ? 1 - a.t : a.t;
  const endEdge = goalEdge;
  const endFrac = endEdge === b.edge ? b.t : 1 - b.t;

  const steps: CompositeStep[] = [lstep(startEdge)];
  let meters = startFrac * lc.len[a.edge]! + endFrac * lc.len[b.edge]!;
  let seconds = startFrac * lc.time[a.edge]! + endFrac * lc.time[b.edge]!;
  let last = lName[a.edge]!;
  for (const code of mid) {
    let n: number;
    if (code % 2 === 0) {
      const i = code / 2;
      steps.push(lstep(i));
      meters += lc.len[i]!;
      seconds += lc.time[i]!;
      n = lName[i]!;
    } else {
      const e = (code - 1) >> 2;
      steps.push({ graph: true, edge: e, forward: code % 4 === 1 });
      meters += gc.len[e]!;
      seconds += gc.time[e]!;
      n = gName[e]!;
    }
    if (n >= 0) {
      if (last >= 0 && n !== last) seconds += CHANGE_PENALTY_S;
      last = n;
    }
  }
  steps.push(lstep(endEdge));
  const bn = lName[b.edge]!;
  if (bn >= 0 && last >= 0 && bn !== last) seconds += CHANGE_PENALTY_S;
  return { steps, meters, seconds };
}

/** The TLIDs a composite route drives, in order (a graph edge's members, in driving order). */
export function compositeTlids(g: TigerGraph, local: LocalNet, p: CompositePath): number[] {
  const out: number[] = [];
  for (const s of p.steps) {
    if (!s.graph) {
      out.push(local.net.roads[local.net.edges[s.edge]!.road]!.tlid!);
      continue;
    }
    const list = Array.from(g.tlids.subarray(g.tlidFirst[s.edge]!, g.tlidFirst[s.edge + 1]!));
    if (!s.forward) list.reverse();
    out.push(...list);
  }
  return out;
}

// ---------------------------------------------------------------- windows

/** A local network over chains read from tiles (their layers as stored). */
export function localNet(chains: TileChain[]): LocalNet {
  const { net, keys } = buildTigerNetwork(chains);
  return { net, keys, chains };
}

/** Whether the piece of `local` holding snap `s` reaches a graph node. */
export function reachesGraph(g: TigerGraph, local: LocalNet, s: Snap): boolean {
  const { net, keys } = local;
  const seen = new Uint8Array(net.nodes.length / 2);
  const e = net.edges[s.edge]!;
  const stack = [e.from, e.to];
  seen[e.from] = 1;
  seen[e.to] = 1;
  while (stack.length > 0) {
    const v = stack.pop()!;
    if (findNode(g, keys.lon[v]!, keys.lat[v]!, keys.layer[v] as 0 | 1) >= 0) return true;
    for (let i = net.out[v]!; i < net.out[v + 1]!; i++) {
      const w = net.edges[i]!.to;
      if (!seen[w]) {
        seen[w] = 1;
        stack.push(w);
      }
    }
  }
  return false;
}

/** The tiles of a window of radius `r` around tile (tx, ty). */
export function windowTiles(tx: number, ty: number, r: number): [number, number][] {
  const out: [number, number][] = [];
  for (let x = tx - r; x <= tx + r; x++) for (let y = ty - r; y <= ty + r; y++) out.push([x, y]);
  return out;
}

/** A stop's window: its chains, local network, snap and radius. */
export interface StopWindow {
  /** The tile the window is centred on: the stop's (not its snap's, which may lie across a tile edge). */
  tile: [number, number];
  radius: number;
  chains: TileChain[];
  local: LocalNet;
  snap: Snap | null;
}

/**
 * The window around a stop at (lon, lat), degrees: radius `WINDOW_RADIUS`,
 * grown one ring at a time while the stop's piece reaches no graph node, up
 * to `MAX_WINDOW_RADIUS`. `load` gives a tile's chains (empty when absent);
 * `deg` is the size of the tiles it reads.
 */
export async function stopWindow(
  g: TigerGraph,
  lon: number,
  lat: number,
  load: (tx: number, ty: number) => Promise<TileChain[]> | TileChain[],
  deg: number = TILE_DEG,
): Promise<StopWindow> {
  const [tx, ty] = tileOf(lon, lat, deg);
  let w: StopWindow | null = null;
  for (let r = WINDOW_RADIUS; r <= MAX_WINDOW_RADIUS; r++) {
    const lists = await Promise.all(windowTiles(tx, ty, r).map(([x, y]) => load(x, y)));
    const chains = uniqueChains(lists);
    const local = localNet(chains);
    const s = chains.length > 0 ? snap(local.net, lon, lat) : null;
    w = { tile: [tx, ty], radius: r, chains, local, snap: s };
    if (s && reachesGraph(g, local, s)) break;
  }
  return w!;
}

/** The local network of a route between two stops' windows. */
export function pairNet(a: StopWindow, b: StopWindow): LocalNet {
  return localNet(uniqueChains([a.chains, b.chains]));
}

/**
 * Snap `s` (on `from`) moved onto the same chain, same direction, in `to`
 * (both TIGER networks with TLIDs); null when `to` lacks the chain.
 */
export function moveSnap(from: Network, s: Snap, to: Network): Snap | null {
  const e = from.edges[s.edge]!;
  const tlid = from.roads[e.road]!.tlid;
  const forward = e.seg[0] < e.seg[1];
  for (let i = 0; i < to.edges.length; i++) {
    const f = to.edges[i]!;
    if (to.roads[f.road]!.tlid === tlid && f.seg[0] < f.seg[1] === forward)
      return { ...s, edge: i };
  }
  return null;
}

// ---------------------------------------------------------------- legs

/**
 * A leg is made exact by ellipse pruning, for both objectives. The composite
 * route bounds the best route's length: Shortest by its metres U; Quickest by
 * its time T, since a route no slower than T is no longer than T at
 * `TIGER_MAX_MPH` (every class is that fast or slower, and penalties only add
 * time). Every point p of such a route has d(a, p) + d(p, b) ≤ U, so the
 * local tiles meeting that ellipse hold every chain it can use. When the
 * ellipse costs more than the leg's `RouteBudget`, the composite route stands
 * and the leg is `approximate` (shown as "by main roads (long trip)"). The
 * same budget bounds the search for a route the windows could not find
 * (`routeLeg`).
 */
export interface RouteBudget {
  /** The most the tiles a leg loads may cost together. */
  limit: number;
  /** A tile's cost, more than 0 (a search must end over empty tiles too). */
  cost(tx: number, ty: number): number;
}

/** A budget of `n` tiles, each costing 1 (tests, and data with no directory). */
export function tileBudget(n: number): RouteBudget {
  return { limit: n, cost: () => 1 };
}

/** The tile-count budget `routeLeg` uses when given none (tests). */
export const ROUTE_TILE_BUDGET = 600;

/**
 * The app's budget: what a leg's ellipse may cost in compressed local.bin
 * bytes (plus `TILE_VISIT_BYTES` a tile). The ruling counts bytes, not
 * tiles, since most tiles of a big ellipse are empty or small.
 *
 * Measured (Task 12 fix round): the real route worker in Chromium 156 on
 * the CT 1992 disc, with the worker's V8 heap sampled over CDP
 * (`Runtime.getHeapUsage`, every ~10 ms during the search). Peak committed
 * heap was 165 MB at a 2.4 MB ellipse, 235 MB at 3.7 MB, 236 MB at 5.4 MB,
 * 259 MB at 5.6 MB and 281 MB at 7.4 MB (peak used heap 116–239 MB); the
 * search took at most 1 s. Five MB keeps every measured leg's peak, resident
 * data included, at or under 236 MB.
 *
 * Resident data counts against the same 256 MB: on the CT disc the decoded
 * graph, the 64-tile cache, places and highways come to 8–15 MB after GC.
 * The national graph is far larger and stays resident while a TIGER
 * edition is shown; Task 18 measures it on the national discs and lowers
 * this budget by what it adds (about 25 MB of resident heap per MB of
 * budget), so a leg's peak stays at or under 256 MB there too.
 */
export const ROUTE_BYTE_BUDGET = 5_000_000;

/**
 * What visiting a tile costs on top of its bytes: an empty tile (the sea, a
 * desert, past the disc's edge) is not free, or a ring search around a stop
 * that reaches nothing would grow forever. 256 bytes a tile bounds a search
 * at about 31,000 tiles (a radius near 300 mi).
 */
export const TILE_VISIT_BYTES = 256;

/** The app's budget over a tile directory's compressed block lengths. */
export function byteBudget(
  bytes: (tx: number, ty: number) => number,
  limit: number = ROUTE_BYTE_BUDGET,
): RouteBudget {
  return { limit, cost: (tx, ty) => bytes(tx, ty) + TILE_VISIT_BYTES };
}

const asBudget = (b: RouteBudget | number): RouteBudget =>
  typeof b === "number" ? tileBudget(b) : b;

/** Metres a route of `seconds` can cover at most (at `TIGER_MAX_MPH`). */
export function reachMeters(seconds: number): number {
  return seconds / driveSeconds(1, TIGER_MAX_MPH);
}

const R_M = 6_371_008.8;
const RAD = Math.PI / 180;
/** Lengths are rounded centimetres per chain: U is widened by this much. */
const ELLIPSE_SLACK_M = 1;

/**
 * A lower bound on the great-circle distance, metres, from (lon, lat) to any
 * point of the box [w, e] × [s, n] (degrees): the gap in latitude and the gap
 * in longitude scaled by the cosine of the highest latitude a short great
 * circle between them can reach (one degree past both), shrunk by 0.1%.
 */
function boxDistanceLow(
  lon: number,
  lat: number,
  w: number,
  s: number,
  e: number,
  n: number,
): number {
  const dLat = lat < s ? s - lat : lat > n ? lat - n : 0;
  const dLon = lon < w ? w - lon : lon > e ? lon - e : 0;
  const top = Math.min(90, Math.max(Math.abs(lat), Math.abs(s), Math.abs(n)) + 1);
  const x = dLon * Math.cos(top * RAD);
  return Math.hypot(dLat, x) * RAD * R_M * 0.999;
}

/**
 * Every tile that may meet the ellipse {p : d(a, p) + d(p, b) ≤ meters}
 * (a and b in degrees): a tile is left out only when even the lower bound
 * of d(a, tile) + d(tile, b) exceeds it. Returns null as soon as the tiles'
 * cost passes `budget` (a number is that many tiles).
 */
export function ellipseTiles(
  a: { lon: number; lat: number },
  b: { lon: number; lat: number },
  meters: number,
  budget: RouteBudget | number,
  deg: number = TILE_DEG,
): [number, number][] | null {
  const { limit, cost } = asBudget(budget);
  const u = meters + ELLIPSE_SLACK_M;
  const dLat = (u / R_M / RAD) * 1.001;
  const top = Math.min(89, Math.max(Math.abs(a.lat), Math.abs(b.lat)) + dLat + 1);
  const dLon = dLat / Math.cos(top * RAD);
  const [x0, y0] = tileOf(Math.min(a.lon, b.lon) - dLon, Math.min(a.lat, b.lat) - dLat, deg);
  const [x1, y1] = tileOf(Math.max(a.lon, b.lon) + dLon, Math.max(a.lat, b.lat) + dLat, deg);
  const step = Math.round(deg * 1e6) / 1e6;
  const out: [number, number][] = [];
  let spent = 0;
  for (let tx = x0; tx <= x1; tx++)
    for (let ty = y0; ty <= y1; ty++) {
      const w = tx * step;
      const s = ty * step;
      const low =
        boxDistanceLow(a.lon, a.lat, w, s, w + step, s + step) +
        boxDistanceLow(b.lon, b.lat, w, s, w + step, s + step);
      if (low > u) continue;
      out.push([tx, ty]);
      spent += cost(tx, ty);
      if (spent > limit) return null;
    }
  return out;
}

/** One routed leg: its path on `local`, with the snaps on `local`. */
export interface LegRoute {
  path: CompositePath;
  local: LocalNet;
  a: Snap;
  b: Snap;
  /** The ellipse passed the budget, so the route is the composite's (by main roads). */
  approximate: boolean;
  /** Tiles the ellipse loaded (0 when over budget). */
  tiles: number;
  /** What the ellipse's tiles cost against the budget (0 when over budget). */
  cost: number;
}

/**
 * No route: `unroutable` when a stop's piece of the map is complete in the
 * tiles loaded and reaches neither the graph nor the other stop (no route
 * exists); `budget` when none was found within the budget, after searching
 * `searchedMeters` around the stops (the half-width of the widest ring).
 */
export type NoRoute = { noRoute: "unroutable" } | { noRoute: "budget"; searchedMeters: number };

export function isRoute(r: LegRoute | NoRoute): r is LegRoute {
  return !("noRoute" in r);
}

type Load = (tx: number, ty: number) => Promise<TileChain[]> | TileChain[];

/**
 * The route between two stops' windows. The composite route over the
 * windows and the graph first; when there is none, `ringSearch`. Then the
 * exact route over the ellipse's tiles when they fit `budget`, else the route
 * found, marked `approximate`.
 */
export async function routeLeg(
  g: TigerGraph,
  wa: StopWindow,
  wb: StopWindow,
  o: RouteOptions,
  load: Load,
  budget: RouteBudget | number = ROUTE_TILE_BUDGET,
  deg: number = TILE_DEG,
  stats?: SearchStats,
): Promise<LegRoute | NoRoute> {
  if (!wa.snap || !wb.snap) return { noRoute: "unroutable" };
  const b$ = asBudget(budget);
  const local = pairNet(wa, wb);
  const a = moveSnap(wa.local.net, wa.snap, local.net)!;
  const b = moveSnap(wb.local.net, wb.snap, local.net)!;
  const path = routeComposite(g, local, a, b, o, stats);
  const found = path
    ? { path, local, a, b }
    : await ringSearch(g, wa, wb, o, load, b$, deg, local, a, b, stats);
  if ("noRoute" in found) return found;
  const u = o.objective === "shortest" ? found.path.meters : reachMeters(found.path.seconds);
  const tiles = ellipseTiles(found.a, found.b, u, b$, deg);
  if (!tiles) return { ...found, approximate: true, tiles: 0, cost: 0 };
  let cost = 0;
  for (const [x, y] of tiles) cost += b$.cost(x, y);
  const lists = await Promise.all(tiles.map(([x, y]) => load(x, y)));
  const big = localNet(uniqueChains([wa.chains, wb.chains, ...lists]));
  const ea = moveSnap(wa.local.net, wa.snap, big.net)!;
  const eb = moveSnap(wb.local.net, wb.snap, big.net)!;
  const exact = routeComposite(g, big, ea, eb, o, stats)!;
  return { path: exact, local: big, a: ea, b: eb, approximate: false, tiles: tiles.length, cost };
}

/**
 * The windows found no route: grow square rings of tiles around the stops,
 * one ring at a time, routing over each union, until a route is found, a
 * stop is shown to be cut off, or the union passes `budget`. Only stops
 * whose piece does not yet reach the graph grow (a far stop's ring would
 * spend the budget on tiles a route through the graph never needs); when
 * both reach it, both grow.
 */
async function ringSearch(
  g: TigerGraph,
  wa: StopWindow,
  wb: StopWindow,
  o: RouteOptions,
  load: Load,
  budget: RouteBudget,
  deg: number,
  local: LocalNet,
  a: Snap,
  b: Snap,
  stats?: SearchStats,
): Promise<{ path: CompositePath; local: LocalNet; a: Snap; b: Snap } | NoRoute> {
  // Rings are centred where the windows are, so `loaded` is exactly the
  // tiles read (a snap may lie across a tile edge from its stop).
  const [ax, ay] = wa.tile;
  const [bx, by] = wb.tile;
  let ra = wa.radius;
  let rb = wb.radius;
  let chains = uniqueChains([wa.chains, wb.chains]);
  for (;;) {
    const loaded = new Set<string>();
    for (const [x, y] of windowTiles(ax, ay, ra)) loaded.add(tileKey(x, y));
    for (const [x, y] of windowTiles(bx, by, rb)) loaded.add(tileKey(x, y));
    if (cutOff(g, local, a, b, chains, loaded, deg) || cutOff(g, local, b, a, chains, loaded, deg))
      return { noRoute: "unroutable" };
    const ga = reachesGraph(g, local, a);
    const gb = reachesGraph(g, local, b);
    const was = Math.max(ra, rb);
    if (!ga || ga === gb) ra++;
    if (!gb || ga === gb) rb++;
    const tiles = new Map<string, [number, number]>();
    for (const t of windowTiles(ax, ay, ra)) tiles.set(tileKey(...t), t);
    for (const t of windowTiles(bx, by, rb)) tiles.set(tileKey(...t), t);
    let spent = 0;
    for (const [x, y] of tiles.values()) spent += budget.cost(x, y);
    if (spent > budget.limit)
      return { noRoute: "budget", searchedMeters: (was + 0.5) * deg * RAD * R_M };
    chains = uniqueChains(await Promise.all([...tiles.values()].map(([x, y]) => load(x, y))));
    local = localNet(chains);
    a = moveSnap(wa.local.net, wa.snap!, local.net)!;
    b = moveSnap(wb.local.net, wb.snap!, local.net)!;
    const path = routeComposite(g, local, a, b, o, stats);
    if (path) return { path, local, a, b };
  }
}

/**
 * A leg moved onto a small network: the chains of `keep` (the stops'
 * windows) and the chains its path drives, so the ellipse's network can be
 * let go before the next leg is routed. The path, its cost and its snaps are
 * unchanged.
 */
export function trimLeg(leg: LegRoute, keep: TileChain[][]): LegRoute {
  const { net, chains } = leg.local;
  const used = leg.path.steps.filter((s) => !s.graph).map((s) => chains[net.edges[s.edge]!.road]!);
  const local = localNet(uniqueChains([...keep, used]));
  const edgeOf = new Map<string, number>();
  local.net.edges.forEach((e, i) =>
    edgeOf.set(`${local.net.roads[e.road]!.tlid},${e.seg[0] < e.seg[1] ? 1 : 0}`, i),
  );
  const move = (i: number): number => {
    const e = net.edges[i]!;
    const k = edgeOf.get(`${net.roads[e.road]!.tlid},${e.seg[0] < e.seg[1] ? 1 : 0}`);
    if (k === undefined) throw new Error("atlas graph router: a trimmed leg lost a chain");
    return k;
  };
  return {
    ...leg,
    local,
    path: {
      ...leg.path,
      steps: leg.path.steps.map((s) => (s.graph ? s : { ...s, edge: move(s.edge) })),
    },
    a: { ...leg.a, edge: move(leg.a.edge) },
    b: { ...leg.b, edge: move(leg.b.edge) },
  };
}

/**
 * Whether snap `s`'s piece of `local` is all there is of it: no graph node,
 * not the other stop's piece, and every chain in it lies in loaded tiles (so
 * every chain meeting it at a node is loaded too).
 */
function cutOff(
  g: TigerGraph,
  local: LocalNet,
  s: Snap,
  other: Snap,
  chains: TileChain[],
  loaded: Set<string>,
  deg: number,
): boolean {
  const { net, keys } = local;
  const byTlid = new Map(chains.map((c) => [c.tlid, c]));
  const seen = new Uint8Array(net.nodes.length / 2);
  const e = net.edges[s.edge]!;
  const o = net.edges[other.edge]!;
  const stack = [e.from, e.to];
  seen[e.from] = 1;
  seen[e.to] = 1;
  while (stack.length > 0) {
    const v = stack.pop()!;
    if (v === o.from || v === o.to) return false;
    if (findNode(g, keys.lon[v]!, keys.lat[v]!, keys.layer[v] as 0 | 1) >= 0) return false;
    for (let i = net.out[v]!; i < net.out[v + 1]!; i++) {
      const f = net.edges[i]!;
      const c = byTlid.get(net.roads[f.road]!.tlid!)!;
      for (const [x, y] of c.pts) if (!loaded.has(tileKey(...tileOfMicro(x, y, deg)))) return false;
      if (!seen[f.to]) {
        seen[f.to] = 1;
        stack.push(f.to);
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------- materialize

/** One network for drawing and describing routes, with each leg on it. */
export interface Materialized {
  net: Network;
  legs: PathResult[];
  snaps: [Snap, Snap][];
}

/**
 * One network holding every window's chains and the graph edges the legs
 * use (`lines`: graph edge → its µdeg line, A → B, fetched by the caller),
 * and each leg as a `PathResult` on it with its snaps moved onto it. A graph
 * edge's road carries the graph road's class, names and identity and its
 * `cm`, so the router's tables cost it exactly as `routeComposite` did.
 * `legs[k].local` indexes `locals`, the network the leg's path and snaps are on.
 */
export function materialize(
  g: TigerGraph,
  lines: Map<number, [number, number][]>,
  locals: LocalNet[],
  legs: { path: CompositePath; a: Snap; b: Snap; local: number }[],
): Materialized {
  const inputs: (TopoChain & { cm: number })[] = [];
  const byTlid = new Map<number, number>();
  const byGraph = new Map<number, number>();
  const micro = (x: number): number => Math.round(x * 1e6);
  for (const { net, keys } of locals)
    for (const e of net.edges) {
      if (e.seg[0] > e.seg[1]) continue;
      const r = net.roads[e.road]!;
      if (r.tlid === undefined || byTlid.has(r.tlid)) continue;
      byTlid.set(r.tlid, inputs.length);
      inputs.push({
        tlid: r.tlid,
        cls: r.cls!,
        identities: [],
        pts: r.pts.map((p): [number, number] => [micro(p[0]), micro(p[1])]),
        ends: [keys.layer[e.from] as 0 | 1, keys.layer[e.to] as 0 | 1],
        road: {
          name: r.name,
          ...(r.alt !== undefined ? { alt: r.alt } : {}),
          lvl: r.lvl,
          ...(r.state !== undefined ? { state: r.state } : {}),
          ...(r.identity !== undefined ? { identity: r.identity } : {}),
        },
        cm: r.cm!,
      });
    }
  for (const leg of legs)
    for (const s of leg.path.steps) {
      if (!s.graph || byGraph.has(s.edge)) continue;
      const line = lines.get(s.edge);
      if (!line) throw new Error(`atlas graph router: no line for graph edge ${s.edge}`);
      const r = g.roads[g.edgeRoad[s.edge]!]!;
      byGraph.set(s.edge, inputs.length);
      inputs.push({
        tlid: -1,
        cls: r.cls,
        identities: [],
        pts: line,
        ends: [g.nodeLayer[g.edgeA[s.edge]!] as 0 | 1, g.nodeLayer[g.edgeB[s.edge]!] as 0 | 1],
        road: {
          name: r.name,
          ...(r.alt !== undefined ? { alt: r.alt } : {}),
          lvl: r.lvl,
          ...(r.state !== undefined ? { state: r.state } : {}),
          identity: r.identity,
        },
        cm: g.edgeCm[s.edge]!,
      });
    }
  const { net, chainOfRoad } = buildTigerNetwork(inputs);
  // A graph edge's road is no one chain.
  for (let r = 0; r < net.roads.length; r++)
    if (inputs[chainOfRoad[r]!]!.tlid === -1) delete net.roads[r]!.tlid;
  // Directed edge per input chain: [along, against].
  const edgeOf: [number, number][] = inputs.map(() => [-1, -1]);
  net.edges.forEach((e, i) => {
    const k = chainOfRoad[e.road]!;
    edgeOf[k]![e.seg[0] < e.seg[1] ? 0 : 1] = i;
  });
  const moveLocal = (local: LocalNet, i: number): number => {
    const e = local.net.edges[i]!;
    const k = byTlid.get(local.net.roads[e.road]!.tlid!)!;
    return edgeOf[k]![e.seg[0] < e.seg[1] ? 0 : 1]!;
  };
  const out: PathResult[] = [];
  const snaps: [Snap, Snap][] = [];
  for (const leg of legs) {
    const local = locals[leg.local]!;
    const edges = leg.path.steps.map((s) =>
      s.graph ? edgeOf[byGraph.get(s.edge)!]![s.forward ? 0 : 1]! : moveLocal(local, s.edge),
    );
    out.push({ edges, meters: leg.path.meters, seconds: leg.path.seconds });
    snaps.push([
      { ...leg.a, edge: moveLocal(local, leg.a.edge) },
      { ...leg.b, edge: moveLocal(local, leg.b.edge) },
    ]);
  }
  return { net, legs: out, snaps };
}
