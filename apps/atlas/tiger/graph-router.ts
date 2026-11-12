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
  snap,
  type PathResult,
  type RouteOptions,
  type Snap,
} from "../router.ts";
import { TIGER_MAX_MPH, TIGER_MPH } from "./classes.ts";
import {
  findNode,
  TILE_DEG,
  tileOf,
  uniqueChains,
  type TigerGraph,
  type TileChain,
} from "./format.ts";
import { buildTigerNetwork, type NodeKeys, type TopoChain } from "./topology.ts";

/** Tiles around a stop: (2r + 1)². */
export const WINDOW_RADIUS = 2;
/** A window grows until the stop's piece reaches a graph node, to this radius at most. */
export const MAX_WINDOW_RADIUS = 8;

/** A local network: a window's chains made into a network, with each node's key. */
export interface LocalNet {
  net: Network;
  keys: NodeKeys;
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

/** The reverse of a local directed edge. */
function reverseOf(net: Network, i: number): number {
  const e = net.edges[i]!;
  for (let j = net.out[e.to]!; j < net.out[e.to + 1]!; j++) {
    const f = net.edges[j]!;
    if (f.to === e.from && f.road === e.road && f.seg[0] === e.seg[1] && f.seg[1] === e.seg[0])
      return j;
  }
  throw new Error(`atlas graph router: edge ${i} has no reverse`);
}

/** Same undirected local edge? `b.t` in `a.edge`'s direction, else null. */
function sameEdgeT(net: Network, a: Snap, b: Snap): number | null {
  if (a.edge === b.edge) return b.t;
  const ea = net.edges[a.edge]!;
  const eb = net.edges[b.edge]!;
  if (
    ea.from === eb.to &&
    ea.to === eb.from &&
    ea.road === eb.road &&
    ea.seg[0] === eb.seg[1] &&
    ea.seg[1] === eb.seg[0]
  )
    return 1 - b.t;
  return null;
}

/** A min-heap of (key, state) pairs. */
class Heap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size(): number {
    return this.keys.length;
  }
  push(key: number, val: number): void {
    const ks = this.keys;
    const vs = this.vals;
    let i = ks.length;
    ks.push(key);
    vs.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (ks[p]! <= key) break;
      ks[i] = ks[p]!;
      vs[i] = vs[p]!;
      i = p;
    }
    ks[i] = key;
    vs[i] = val;
  }
  pop(): number {
    const ks = this.keys;
    const vs = this.vals;
    const top = vs[0]!;
    const key = ks.pop()!;
    const val = vs.pop()!;
    const n = ks.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && ks[r]! < ks[l]! ? r : l;
        if (ks[c]! >= key) break;
        ks[i] = ks[c]!;
        vs[i] = vs[c]!;
        i = c;
      }
      ks[i] = key;
      vs[i] = val;
    }
    return top;
  }
  topKey(): number {
    return this.keys[0]!;
  }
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
  relax(canon[ea.to]! * K + aName, canon[ea.to]!, (1 - a.t) * aCost, -1, 2 * a.edge);
  relax(canon[ea.from]! * K + aName, canon[ea.from]!, a.t * aCost, -1, 2 * a.edge);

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
    const pen = nm !== bName && nm !== NONE && bName !== NONE ? penalty : 0;
    if (c === bFrom || c === bTo) {
      const part = c === bFrom ? b.t * bCost : (1 - b.t) * bCost;
      const total = d + part + pen;
      if (total < goalG) {
        goalG = total;
        goalPrev = s;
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
  const startNode = Math.floor(s / K);
  const startEdge = startNode === canon[ea.to]! ? a.edge : reverseOf(net, a.edge);
  const startFrac = startEdge === a.edge ? 1 - a.t : a.t;
  const endNode = Math.floor(goalPrev / K);
  const endEdge = endNode === bFrom ? b.edge : reverseOf(net, b.edge);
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
  return { net, keys };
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
  radius: number;
  chains: TileChain[];
  local: LocalNet;
  snap: Snap | null;
}

/**
 * The window around a stop at (lon, lat), degrees: radius `WINDOW_RADIUS`,
 * grown one ring at a time while the stop's piece reaches no graph node, up
 * to `MAX_WINDOW_RADIUS`. `load` gives a tile's chains (empty when absent).
 */
export async function stopWindow(
  g: TigerGraph,
  lon: number,
  lat: number,
  load: (tx: number, ty: number) => Promise<TileChain[]> | TileChain[],
): Promise<StopWindow> {
  const [tx, ty] = tileOf(lon, lat);
  let w: StopWindow | null = null;
  for (let r = WINDOW_RADIUS; r <= MAX_WINDOW_RADIUS; r++) {
    const lists = await Promise.all(windowTiles(tx, ty, r).map(([x, y]) => load(x, y)));
    const chains = uniqueChains(lists);
    const local = localNet(chains);
    const s = chains.length > 0 ? snap(local.net, lon, lat) : null;
    w = { radius: r, chains, local, snap: s };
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
 * Shortest is made exact by ellipse pruning: the composite route's length U
 * bounds the best route, and every point p of a route no longer than U has
 * d(a, p) + d(p, b) ≤ U, so the local tiles meeting that ellipse hold every
 * chain such a route can use. When the ellipse needs more tiles than this,
 * the composite route stands and the leg is `approximate` (shown as
 * "Shortest by main roads (long trip)"). Quickest is always the composite.
 */
export const SHORTEST_TILE_BUDGET = 600;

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
 * of d(a, tile) + d(tile, b) exceeds it. Returns null as soon as the count
 * passes `budget`.
 */
export function ellipseTiles(
  a: { lon: number; lat: number },
  b: { lon: number; lat: number },
  meters: number,
  budget: number,
): [number, number][] | null {
  const u = meters + ELLIPSE_SLACK_M;
  const dLat = (u / R_M / RAD) * 1.001;
  const top = Math.min(89, Math.max(Math.abs(a.lat), Math.abs(b.lat)) + dLat + 1);
  const dLon = dLat / Math.cos(top * RAD);
  const [x0, y0] = tileOf(Math.min(a.lon, b.lon) - dLon, Math.min(a.lat, b.lat) - dLat);
  const [x1, y1] = tileOf(Math.max(a.lon, b.lon) + dLon, Math.max(a.lat, b.lat) + dLat);
  const step = Math.round(TILE_DEG * 1e6) / 1e6;
  const out: [number, number][] = [];
  for (let tx = x0; tx <= x1; tx++)
    for (let ty = y0; ty <= y1; ty++) {
      const w = tx * step;
      const s = ty * step;
      const low =
        boxDistanceLow(a.lon, a.lat, w, s, w + step, s + step) +
        boxDistanceLow(b.lon, b.lat, w, s, w + step, s + step);
      if (low > u) continue;
      out.push([tx, ty]);
      if (out.length > budget) return null;
    }
  return out;
}

/** One routed leg: its path on `local`, with the snaps on `local`. */
export interface LegRoute {
  path: CompositePath;
  local: LocalNet;
  a: Snap;
  b: Snap;
  /** Shortest only: the ellipse passed the tile budget, so the route is by main roads. */
  approximate: boolean;
  /** Shortest only: tiles the ellipse loaded (0 when over budget or Quickest). */
  tiles: number;
}

/**
 * The route between two stops' windows (both snapped): Quickest is the
 * composite route; Shortest is exact over the ellipse's tiles when they fit
 * `budget`, else the composite route marked `approximate`. Null when no
 * route exists.
 */
export async function routeLeg(
  g: TigerGraph,
  wa: StopWindow,
  wb: StopWindow,
  o: RouteOptions,
  load: (tx: number, ty: number) => Promise<TileChain[]> | TileChain[],
  budget: number = SHORTEST_TILE_BUDGET,
): Promise<LegRoute | null> {
  if (!wa.snap || !wb.snap) return null;
  const local = pairNet(wa, wb);
  const a = moveSnap(wa.local.net, wa.snap, local.net)!;
  const b = moveSnap(wb.local.net, wb.snap, local.net)!;
  const path = routeComposite(g, local, a, b, o);
  if (!path) return null;
  if (o.objective !== "shortest") return { path, local, a, b, approximate: false, tiles: 0 };
  const tiles = ellipseTiles(a, b, path.meters, budget);
  if (!tiles) return { path, local, a, b, approximate: true, tiles: 0 };
  const lists = await Promise.all(tiles.map(([x, y]) => load(x, y)));
  const big = localNet(uniqueChains([wa.chains, wb.chains, ...lists]));
  const ea = moveSnap(wa.local.net, wa.snap, big.net)!;
  const eb = moveSnap(wb.local.net, wb.snap, big.net)!;
  const exact = routeComposite(g, big, ea, eb, o)!;
  return { path: exact, local: big, a: ea, b: eb, approximate: false, tiles: tiles.length };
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
