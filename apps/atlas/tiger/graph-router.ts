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

import { atIndex, must } from "../must.ts";
import { haversineMeters, type NetRoad, type Network } from "../network.ts";
import {
  CHANGE_PENALTY_S,
  driveSeconds,
  Heap,
  canDrive,
  reverseOf,
  sameEdgeT,
  snapLinear,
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
  /** Penalty key per ROAD ("id:<identity>", or kind + name); null for a ramp. */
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
  for (let i = 0; i < m; i++) {
    const e = atIndex(net.edges, i);
    const r = atIndex(net.roads, e.road);
    if (r.cm === undefined || r.cls === undefined)
      throw new Error(`atlas graph router: local road ${String(e.road)} has no cm or class`);
    len[i] = r.cm / 100;
    time[i] = driveSeconds(atIndex(len, i), TIGER_MPH[r.cls]);
    ferry[i] = r.cls === "ferry" ? 1 : 0;
  }
  const key = net.roads.map(roadKey);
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
  for (let e = 0; e < m; e++) {
    const r = atIndex(g.roads, atIndex(g.edgeRoad, e));
    len[e] = atIndex(g.edgeCm, e) / 100;
    time[e] = driveSeconds(atIndex(len, e), TIGER_MPH[r.cls]);
    ferry[e] = r.cls === "ferry" ? 1 : 0;
  }
  const key = g.roads.map((r) => (r.cls === "ramp" ? null : `id:${r.identity}`));
  const c = { len, time, ferry, key };
  graphCosts.set(g, c);
  return c;
}

const GOAL = -1;

/**
 * A search's states, as typed arrays: entry i is a state id (`keys`), its
 * best cost (`g`), the entry it was reached from (`prev`, -1 at the start)
 * and the step code that reached it (`step`). Entries never move (the heap
 * holds entry numbers); an open-addressed index over the ids finds them.
 * Replaced three Maps keyed by state id, which cost about six times as much
 * per state on a long national search (Task 18b).
 */
export class StateTable {
  keys: Float64Array = new Float64Array(1024);
  g: Float64Array = new Float64Array(1024);
  prev: Int32Array = new Int32Array(1024);
  step: Int32Array = new Int32Array(1024);
  size = 0;
  private index = new Int32Array(2048).fill(-1);

  private static hash(key: number): number {
    const lo = key >>> 0;
    const hi = Math.floor(key / 4294967296);
    let h = Math.imul(lo ^ Math.imul(hi, 0x85ebca6b), 0x9e3779b1);
    h ^= h >>> 15;
    return h;
  }

  /** The entry of state `key`, or -1. */
  find(key: number): number {
    const mask = this.index.length - 1;
    for (let i = StateTable.hash(key) & mask; ; i = (i + 1) & mask) {
      const e = atIndex(this.index, i);
      if (e < 0 || this.keys[e] === key) return e;
    }
  }

  /** The entry of state `key`, added (cost Infinity) when new. */
  add(key: number): number {
    const mask = this.index.length - 1;
    let i = StateTable.hash(key) & mask;
    for (; ; i = (i + 1) & mask) {
      const e = atIndex(this.index, i);
      if (e < 0) break;
      if (this.keys[e] === key) return e;
    }
    const e = this.size++;
    if (e === this.keys.length) this.grow();
    this.keys[e] = key;
    this.g[e] = Infinity;
    this.index[i] = e;
    if (2 * this.size > this.index.length) this.reindex();
    return e;
  }

  private grow(): void {
    const n = this.keys.length * 2;
    const f = (a: Float64Array): Float64Array => {
      const b = new Float64Array(n);
      b.set(a);
      return b;
    };
    const i = (a: Int32Array): Int32Array => {
      const b = new Int32Array(n);
      b.set(a);
      return b;
    };
    this.keys = f(this.keys);
    this.g = f(this.g);
    this.prev = i(this.prev);
    this.step = i(this.step);
  }

  private reindex(): void {
    const index = new Int32Array(this.index.length * 2).fill(-1);
    const mask = index.length - 1;
    for (let e = 0; e < this.size; e++) {
      let i = StateTable.hash(atIndex(this.keys, e)) & mask;
      while (atIndex(index, i) >= 0) i = (i + 1) & mask;
      index[i] = e;
    }
    this.index = index;
  }
}

// ---------------------------------------------------------------- routing

/**
 * The best route from snap `a` to snap `b` (both on `local.net`) over the
 * local network and the graph, or null when none exists. `useGraph` false
 * leaves the graph's edges out: a caller passes it when a stop's piece of
 * `local` reaches no graph node, since no route can then use the graph (it
 * would have to reach a graph node from that piece), and without it a stop
 * with no route searched the whole national graph first (1.2 GB, Task 18b).
 */
export function routeComposite(
  g: TigerGraph,
  local: LocalNet,
  a: Snap,
  b: Snap,
  o: RouteOptions,
  stats?: SearchStats,
  useGraph = true,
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
  const lRoadName = Int32Array.from(lc.key, intern);
  const lName = Int32Array.from(net.edges, (e) => atIndex(lRoadName, e.road));
  const gRoadName = Int32Array.from(gc.key, intern);
  const gName = (e: number): number => atIndex(gRoadName, atIndex(g.edgeRoad, e));
  const NONE = ids.size;
  const K = quick ? ids.size + 1 : 1;
  const nameOf = (n: number): number => (quick ? (n < 0 ? NONE : n) : 0);

  // Canonical nodes: local 0..nL-1, graph nL..nL+nG-1; a local node on a
  // graph node is that graph node.
  const nL = net.nodes.length / 2;
  const canon = new Int32Array(nL);
  const localOf = new Map<number, number>(); // graph node → local node
  for (let v = 0; v < nL; v++) {
    const gv = findNode(g, atIndex(keys.lon, v), atIndex(keys.lat, v), keys.layer[v] as 0 | 1);
    if (gv >= 0) {
      canon[v] = nL + gv;
      localOf.set(gv, v);
    } else canon[v] = v;
  }
  const lonOf = (c: number): number =>
    c < nL ? atIndex(net.nodes, 2 * c) : atIndex(g.nodeLon, c - nL) / 1e6;
  const latOf = (c: number): number =>
    c < nL ? atIndex(net.nodes, 2 * c + 1) : atIndex(g.nodeLat, c - nL) / 1e6;
  const hs = quick ? driveSeconds(1, TIGER_MAX_MPH) : 1;
  const h = (c: number): number => haversineMeters(lonOf(c), latOf(c), b.lon, b.lat) * hs;

  const ea = atIndex(net.edges, a.edge);
  const eb = atIndex(net.edges, b.edge);
  const aName = nameOf(atIndex(lName, a.edge));
  const bName = nameOf(atIndex(lName, b.edge));
  const bCost = atIndex(lCost, b.edge);
  const bFrom = atIndex(canon, eb.from);
  const bTo = atIndex(canon, eb.to);

  // Step codes: local edge i → 2i; graph edge e driven A → B → 4e + 1, B → A → 4e + 3.
  const st = new StateTable();
  let goalG = Infinity;
  let goalPrev = -2; // the entry the route reaches b from; -2 when it stays on a's edge
  let goalEdge = -1; // the local directed edge the route ends on
  const heap = new Heap();

  const tb = sameEdgeT(net, a, b);
  if (
    tb !== null &&
    canDrive(net, tb >= a.t ? a.edge : reverseOf(net, a.edge), Math.abs(tb - a.t))
  ) {
    goalG = Math.abs(tb - a.t) * atIndex(lCost, a.edge);
    heap.push(goalG, GOAL);
  }
  const relax = (state: number, c: number, d: number, from: number, step: number): void => {
    const e = st.add(state);
    if (d >= atIndex(st.g, e)) return;
    st.g[e] = d;
    st.prev[e] = from;
    st.step[e] = step;
    heap.push(d + h(c), e);
  };
  const aCost = atIndex(lCost, a.edge);
  // The start state's step says which way the route leaves the snap (a loop
  // chain's ends are one node: the cheaper way wins the state).
  if (canDrive(net, a.edge, 1 - a.t))
    relax(
      atIndex(canon, ea.to) * K + aName,
      atIndex(canon, ea.to),
      (1 - a.t) * aCost,
      -1,
      2 * a.edge,
    );
  const aRev = reverseOf(net, a.edge);
  if (canDrive(net, aRev, a.t))
    relax(atIndex(canon, ea.from) * K + aName, atIndex(canon, ea.from), a.t * aCost, -1, 2 * aRev);
  const bRev = reverseOf(net, b.edge);

  // Entering an edge named `en` from the state named `nm`: the new state's
  // name, and the penalty on top of the edge's cost.
  const nextName = (nm: number, en: number): number => (quick && en >= 0 ? en : nm);
  const change = (nm: number, en: number): number =>
    quick && en >= 0 && en !== nm && nm !== NONE ? penalty : 0;

  while (heap.size > 0) {
    const f = heap.topKey();
    const s = heap.pop();
    if (s === GOAL) {
      if (f > goalG) continue;
      break;
    }
    const state = atIndex(st.keys, s);
    const c = Math.floor(state / K);
    const nm = state - c * K;
    const d = atIndex(st.g, s);
    if (f > d + h(c) + 1e-9 * (1 + f)) continue; // stale entry
    if (d >= goalG) continue;
    if (stats) stats.settled++;
    const pen = nm !== bName && nm !== NONE && bName !== NONE ? penalty : 0;
    // Arrive along b's edge at its `from` end, or against it at its `to`
    // end (a loop chain's one node is both: each is tried).
    for (let k = 0; k < 2; k++) {
      if (
        c !== (k === 0 ? bFrom : bTo) ||
        !canDrive(net, k === 0 ? b.edge : bRev, k === 0 ? b.t : 1 - b.t)
      )
        continue;
      const total = d + (k === 0 ? b.t : 1 - b.t) * bCost + pen;
      if (total < goalG) {
        goalG = total;
        goalPrev = s;
        goalEdge = k === 0 ? b.edge : bRev;
        heap.push(total, GOAL);
      }
    }
    const v = c < nL ? c : (localOf.get(c - nL) ?? -1);
    if (v >= 0)
      for (let i = atIndex(net.out, v); i < atIndex(net.out, v + 1); i++) {
        if (!canDrive(net, i) || (o.avoidFerries && lc.ferry[i])) continue;
        const to = atIndex(canon, atIndex(net.edges, i).to);
        const en = atIndex(lName, i);
        relax(to * K + nextName(nm, en), to, d + (atIndex(lCost, i) + change(nm, en)), s, 2 * i);
      }
    if (useGraph && c >= nL) {
      const gv = c - nL;
      for (let k = atIndex(g.first, gv); k < atIndex(g.first, gv + 1); k++) {
        const e = atIndex(g.adjEdge, k);
        if (o.avoidFerries && gc.ferry[e]) continue;
        const en = gName(e);
        const next = nextName(nm, en);
        const cost = atIndex(gCost, e) + change(nm, en);
        // A loop is listed twice at its node, consecutively: A → B, then B → A.
        const loopAgain = g.edgeB[e] === gv && k > atIndex(g.first, gv) && g.adjEdge[k - 1] === e;
        const fwd = g.edgeA[e] === gv && !loopAgain;
        if (g.directions && !(atIndex(g.directions, e) & (fwd ? 1 : 2))) continue;
        const to = nL + (fwd ? atIndex(g.edgeB, e) : atIndex(g.edgeA, e));
        relax(to * K + next, to, d + cost, s, 4 * e + (fwd ? 1 : 3));
      }
    }
  }
  if (goalG === Infinity) return null;

  const lstep = (i: number): CompositeStep => {
    const e = atIndex(net.edges, i);
    return { graph: false, edge: i, forward: e.seg[0] < e.seg[1] };
  };
  if (goalPrev === -2) {
    if (tb === a.t) return { steps: [], meters: 0, seconds: 0 };
    const forward = must(tb, "tb") > a.t;
    const edge = forward ? a.edge : reverseOf(net, a.edge);
    const frac = Math.abs(must(tb, "tb") - a.t);
    return {
      steps: [lstep(edge)],
      meters: frac * atIndex(lc.len, a.edge),
      seconds: frac * atIndex(lc.time, a.edge),
    };
  }
  const mid: number[] = [];
  let s = goalPrev;
  for (let from = atIndex(st.prev, s); from !== -1; from = atIndex(st.prev, s)) {
    mid.push(atIndex(st.step, s));
    s = from;
  }
  mid.reverse();
  const startEdge = atIndex(st.step, s) / 2;
  const startFrac = startEdge === a.edge ? 1 - a.t : a.t;
  const endEdge = goalEdge;
  const endFrac = endEdge === b.edge ? b.t : 1 - b.t;

  const steps: CompositeStep[] = [lstep(startEdge)];
  let meters = startFrac * atIndex(lc.len, a.edge) + endFrac * atIndex(lc.len, b.edge);
  let seconds = startFrac * atIndex(lc.time, a.edge) + endFrac * atIndex(lc.time, b.edge);
  let last = atIndex(lName, a.edge);
  for (const code of mid) {
    let n: number;
    if (code % 2 === 0) {
      const i = code / 2;
      steps.push(lstep(i));
      meters += atIndex(lc.len, i);
      seconds += atIndex(lc.time, i);
      n = atIndex(lName, i);
    } else {
      const e = (code - 1) >> 2;
      steps.push({ graph: true, edge: e, forward: code % 4 === 1 });
      meters += atIndex(gc.len, e);
      seconds += atIndex(gc.time, e);
      n = gName(e);
    }
    if (n >= 0) {
      if (last >= 0 && n !== last) seconds += CHANGE_PENALTY_S;
      last = n;
    }
  }
  steps.push(lstep(endEdge));
  const bn = atIndex(lName, b.edge);
  if (bn >= 0 && last >= 0 && bn !== last) seconds += CHANGE_PENALTY_S;
  return { steps, meters, seconds };
}

/** The TLIDs a composite route drives, in order (a graph edge's members, in driving order). */
export function compositeTlids(g: TigerGraph, local: LocalNet, p: CompositePath): number[] {
  const out: number[] = [];
  for (const s of p.steps) {
    if (!s.graph) {
      out.push(
        must(
          atIndex(local.net.roads, atIndex(local.net.edges, s.edge).road).tlid,
          "atIndex(local.net.roads, atIndex(local.net.edges, s.edge).road).tlid",
        ),
      );
      continue;
    }
    const list = Array.from(
      g.tlids.subarray(atIndex(g.tlidFirst, s.edge), atIndex(g.tlidFirst, s.edge + 1)),
    );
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
  const e = atIndex(net.edges, s.edge);
  const stack = [e.from, e.to];
  seen[e.from] = 1;
  seen[e.to] = 1;
  while (stack.length > 0) {
    const v = must(stack.pop(), "stack.pop()");
    if (findNode(g, atIndex(keys.lon, v), atIndex(keys.lat, v), keys.layer[v] as 0 | 1) >= 0)
      return true;
    for (let i = atIndex(net.out, v); i < atIndex(net.out, v + 1); i++) {
      const w = atIndex(net.edges, i).to;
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

/**
 * A stop's window: its chains, local network, snap and radius. The network
 * is made again from `chains` by `makeLocal()` (the same network, so `snap`
 * is on it): a window is kept for a whole plan, and keeping its network and
 * snap index too held a city window's ~25 MB through the route (Task 18b).
 * Routing places the snap on other networks by its chain (`placeSnap`).
 */
export interface StopWindow {
  /** The tile the window is centred on: the stop's (not its snap's, which may lie across a tile edge). */
  tile: [number, number];
  radius: number;
  chains: TileChain[];
  /** The window's network, made again from `chains` (the same one `snap` is on). */
  makeLocal(): LocalNet;
  snap: Snap | null;
  /** The snap's chain and direction (along its line), or null with no snap. */
  snapChain: { tlid: number; forward: boolean } | null;
}

/** A window over `chains`, with `s` its snap on `net` (`localNet(chains).net`). */
export function makeWindow(
  tile: [number, number],
  radius: number,
  chains: TileChain[],
  net: Network,
  s: Snap | null,
): StopWindow {
  let snapChain: StopWindow["snapChain"] = null;
  if (s) {
    const e = atIndex(net.edges, s.edge);
    snapChain = {
      tlid: must(atIndex(net.roads, e.road).tlid, "atIndex(net.roads, e.road).tlid"),
      forward: e.seg[0] < e.seg[1],
    };
  }
  return {
    tile,
    radius,
    chains,
    makeLocal: () => localNet(chains),
    snap: s,
    snapChain,
  };
}

/** A window's snap on another network holding its chain (null when it lacks it). */
export function placeSnap(w: StopWindow, to: Network): Snap | null {
  if (!w.snap || !w.snapChain) return null;
  const { tlid, forward } = w.snapChain;
  for (let i = 0; i < to.edges.length; i++) {
    const f = atIndex(to.edges, i);
    if (atIndex(to.roads, f.road).tlid === tlid && f.seg[0] < f.seg[1] === forward)
      return { ...w.snap, edge: i };
  }
  return null;
}

/**
 * The window around a stop at (lon, lat), degrees: radius `WINDOW_RADIUS`,
 * grown one ring at a time while the stop's piece reaches no graph node, up
 * to `MAX_WINDOW_RADIUS` — and no further once the piece lies wholly inside
 * the window (`cutOff`: an island, a plaza's loop; growing cannot join it to
 * anything, and Boston City Hall's island piece grew to radius 8, 13 MB of
 * city tiles and 1.1 GB of heap, Task 18b). `load` gives a tile's chains
 * (empty when absent); `deg` is the size of the tiles it reads.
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
    const tiles = windowTiles(tx, ty, r);
    const lists = await Promise.all(tiles.map(([x, y]) => Promise.resolve(load(x, y))));
    const chains = uniqueChains(lists);
    const local = localNet(chains);
    // A window's network is let go once it is made (`StopWindow`), so its
    // stop is snapped by one scan rather than through a snap grid.
    const s = chains.length > 0 ? snapLinear(local.net, lon, lat) : null;
    w = makeWindow([tx, ty], r, chains, local.net, s);
    // No road in the window yet: keep growing.
    if (!s) continue;
    if (reachesGraph(g, local, s)) break;
    const loaded = new Set(tiles.map(([x, y]) => tileKey(x, y)));
    if (cutOff(g, local, s, null, chains, loaded, deg)) break;
  }
  return must(w, "w");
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
  const e = atIndex(from.edges, s.edge);
  const tlid = atIndex(from.roads, e.road).tlid;
  const forward = e.seg[0] < e.seg[1];
  for (let i = 0; i < to.edges.length; i++) {
    const f = atIndex(to.edges, i);
    if (atIndex(to.roads, f.road).tlid === tlid && f.seg[0] < f.seg[1] === forward)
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
  cost: (tx: number, ty: number) => number;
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
 * Measured (Task 18b fix round) in the app's own route worker, driven
 * through the page (stops chosen, Get Directions), on the national discs;
 * V8 heap (`Runtime.getHeapUsage`, sampled every ~10 ms, a forced GC
 * before each plan) and typed-array buffers (`backingStorageSize`: the
 * graph's buffer, its cost tables, the search state) reported apart.
 * Peak heap / peak typed buffers / total, one plan:
 *
 * | Trip | 2006 | 1992 |
 * |---|---|---|
 * | Hartford → Boston | 193 / 135 / 318 MB | 167 / 306 / 473 MB |
 * | Seattle → Miami | 189 / 145 / 330 MB | 200 / 554 / 747 MB |
 * | Baltimore centre → east (exact, 4.0 MB) | 219 / 155 / 374 MB | 176 / 305 / 480 MB |
 * | Boston City Hall point (an island in 2006) | 151 / 140 / 286 MB | 172 / 311 / 483 MB |
 *
 * Resident after a plan: 2006 75–87 MB heap + 105 MB buffers; 1992 96 MB +
 * 285 MB. A second plan started while the first runs (a stop dragged)
 * peaks higher, the first plan's garbage not yet collected: 2006 208–287
 * MB heap, 1992 225–238 MB. 4 MB keeps one plan's heap under 256 MB with a
 * city centre's windows at both ends. The total footprint is the buffers':
 * decoding graph.bin keeps its whole ArrayBuffer (87 MB in 2006, 243 MB in
 * 1992); streaming graph.bin from its Blob into only the arrays the router
 * reads is the follow-up for it.
 *
 * Before Task 18b the CT 1992 measurements of Task 12 set 5 MB; on the
 * national disc a long trip with no ellipse then peaked at 380–390 MB of
 * heap and a stop on an island piece at 1.1 GB, so the budget was not the
 * peak's cause.
 */
export const ROUTE_BYTE_BUDGET = 4_000_000;

/**
 * A street-format disc's tile costs, against the budget and the tile cache,
 * `STREET_BLOCK_COST` per byte of its compressed geometry block plus
 * `STREET_CHAIN_COST` per chain homed in it (Task 8 fix round 2, replacing
 * ruling 10's flat 38 per chain). The two constants solve
 *   a × block + b × chains = local.bin blocks
 * for two discs, so both total what today's budget charges them:
 *   CT 1992:      1,101,342 B of blocks, 188,642 chains,  7,046,134 B of local.bin blocks
 *   Wyoming 2006: 5,349,206 B of blocks, 359,808 chains, 25,080,581 B of local.bin blocks
 * giving a = 3.5835 and b = 16.43, rounded to 3.58 and 16.4. A dense city
 * tile (short chains, small block per chain) and a rural one (long chains,
 * many points) are each charged as local.bin's copies of them were.
 */
export const STREET_BLOCK_COST = 3.58;
/** See `STREET_BLOCK_COST`. */
export const STREET_CHAIN_COST = 16.4;

/** A street tile's cost from its geometry block's length and its home chain count. */
export function streetTileCost(blockBytes: number, chains: number): number {
  return chains > 0 ? Math.round(blockBytes * STREET_BLOCK_COST + chains * STREET_CHAIN_COST) : 0;
}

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
 *
 * Longitudes are searched within ±180° (no tile lies past them). Before the
 * box is scanned, the tiles under the straight line from a to b are costed:
 * each passes the same test (or is skipped), so they are part of the answer,
 * and when they alone pass the budget the answer is null without scanning
 * the box. A cross-country leg's box was ~300 million tiles: 20 s and 13 GB
 * of allocation per plan before this (Task 18b).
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
  const step = Math.round(deg * 1e6) / 1e6;
  const meets = (tx: number, ty: number): boolean => {
    const w = tx * step;
    const s = ty * step;
    return (
      boxDistanceLow(a.lon, a.lat, w, s, w + step, s + step) +
        boxDistanceLow(b.lon, b.lat, w, s, w + step, s + step) <=
      u
    );
  };
  const [ax, ay] = tileOf(a.lon, a.lat, deg);
  const [bx, by] = tileOf(b.lon, b.lat, deg);
  const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * 2 + 1;
  const onLine = new Set<string>();
  let lineCost = 0;
  for (let k = 0; k <= n; k++) {
    const [tx, ty] = tileOf(
      a.lon + ((b.lon - a.lon) * k) / n,
      a.lat + ((b.lat - a.lat) * k) / n,
      deg,
    );
    const key = tileKey(tx, ty);
    if (onLine.has(key) || !meets(tx, ty)) continue;
    onLine.add(key);
    lineCost += cost(tx, ty);
    if (lineCost > limit) return null;
  }
  const dLat = (u / R_M / RAD) * 1.001;
  const top = Math.min(89, Math.max(Math.abs(a.lat), Math.abs(b.lat)) + dLat + 1);
  const dLon = dLat / Math.cos(top * RAD);
  const [x0, y0] = tileOf(
    Math.max(-180, Math.min(a.lon, b.lon) - dLon),
    Math.min(a.lat, b.lat) - dLat,
    deg,
  );
  const [x1, y1] = tileOf(
    Math.min(180, Math.max(a.lon, b.lon) + dLon),
    Math.max(a.lat, b.lat) + dLat,
    deg,
  );
  const out: [number, number][] = [];
  let spent = 0;
  for (let tx = x0; tx <= x1; tx++)
    for (let ty = y0; ty <= y1; ty++) {
      if (!meets(tx, ty)) continue;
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
  const found = await windowsRoute(g, wa, wb, o, load, b$, deg, stats);
  if ("noRoute" in found) return found;
  const u = o.objective === "shortest" ? found.path.meters : reachMeters(found.path.seconds);
  const tiles = ellipseTiles(found.a, found.b, u, b$, deg);
  if (!tiles) return { ...found, approximate: true, tiles: 0, cost: 0 };
  // The windows' route is let go before the ellipse's network is built: on a
  // dense pair it was ~30 MB of the exact search's peak (Task 18b).
  return exactLeg(g, wa, wb, o, load, b$, tiles, stats);
}

/** The composite route over the two windows, or the rings' (`ringSearch`). */
async function windowsRoute(
  g: TigerGraph,
  wa: StopWindow,
  wb: StopWindow,
  o: RouteOptions,
  load: Load,
  budget: RouteBudget,
  deg: number,
  stats?: SearchStats,
): Promise<{ path: CompositePath; local: LocalNet; a: Snap; b: Snap } | NoRoute> {
  const local = pairNet(wa, wb);
  const a = must(placeSnap(wa, local.net), "placeSnap(wa, local.net)");
  const b = must(placeSnap(wb, local.net), "placeSnap(wb, local.net)");
  const viaGraph = reachesGraph(g, local, a) && reachesGraph(g, local, b);
  const path = routeComposite(g, local, a, b, o, stats, viaGraph);
  return path
    ? { path, local, a, b }
    : ringSearch(g, wa, wb, o, load, budget, deg, local, a, b, stats);
}

/** The exact route over the windows and the ellipse's `tiles`. */
async function exactLeg(
  g: TigerGraph,
  wa: StopWindow,
  wb: StopWindow,
  o: RouteOptions,
  load: Load,
  budget: RouteBudget,
  tiles: [number, number][],
  stats?: SearchStats,
): Promise<LegRoute> {
  let cost = 0;
  for (const [x, y] of tiles) cost += budget.cost(x, y);
  const lists = await Promise.all(tiles.map(([x, y]) => Promise.resolve(load(x, y))));
  const big = localNet(uniqueChains([wa.chains, wb.chains, ...lists]));
  const ea = must(placeSnap(wa, big.net), "placeSnap(wa, big.net)");
  const eb = must(placeSnap(wb, big.net), "placeSnap(wb, big.net)");
  const exact = must(
    routeComposite(g, big, ea, eb, o, stats),
    "routeComposite(g, big, ea, eb, o, stats)",
  );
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
    chains = uniqueChains(
      await Promise.all([...tiles.values()].map(([x, y]) => Promise.resolve(load(x, y)))),
    );
    local = localNet(chains);
    a = must(placeSnap(wa, local.net), "placeSnap(wa, local.net)");
    b = must(placeSnap(wb, local.net), "placeSnap(wb, local.net)");
    const path = routeComposite(
      g,
      local,
      a,
      b,
      o,
      stats,
      reachesGraph(g, local, a) && reachesGraph(g, local, b),
    );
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
  const used = leg.path.steps
    .filter((s) => !s.graph)
    .map((s) => atIndex(chains, atIndex(net.edges, s.edge).road));
  const local = localNet(uniqueChains([...keep, used]));
  const edgeOf = new Map<number, number>(); // 2 × TLID + 1 along its line
  local.net.edges.forEach((e, i) =>
    edgeOf.set(
      2 * must(atIndex(local.net.roads, e.road).tlid, "atIndex(local.net.roads, e.road).tlid") +
        (e.seg[0] < e.seg[1] ? 1 : 0),
      i,
    ),
  );
  const move = (i: number): number => {
    const e = atIndex(net.edges, i);
    const k = edgeOf.get(
      2 * must(atIndex(net.roads, e.road).tlid, "atIndex(net.roads, e.road).tlid") +
        (e.seg[0] < e.seg[1] ? 1 : 0),
    );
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
  other: Snap | null,
  chains: TileChain[],
  loaded: Set<string>,
  deg: number,
): boolean {
  const { net, keys } = local;
  const byTlid = new Map(chains.map((c) => [c.tlid, c]));
  const seen = new Uint8Array(net.nodes.length / 2);
  const e = atIndex(net.edges, s.edge);
  const o = other ? atIndex(net.edges, other.edge) : null;
  const stack = [e.from, e.to];
  seen[e.from] = 1;
  seen[e.to] = 1;
  while (stack.length > 0) {
    const v = must(stack.pop(), "stack.pop()");
    if (o && (v === o.from || v === o.to)) return false;
    if (findNode(g, atIndex(keys.lon, v), atIndex(keys.lat, v), keys.layer[v] as 0 | 1) >= 0)
      return false;
    for (let i = atIndex(net.out, v); i < atIndex(net.out, v + 1); i++) {
      const f = atIndex(net.edges, i);
      const c = must(
        byTlid.get(must(atIndex(net.roads, f.road).tlid, "atIndex(net.roads, f.road).tlid")),
        'byTlid.get(must(atIndex(net.roads, f.road).tlid, "atIndex(net.roads, f',
      );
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
  // A local road is its window chain itself (road r of a LocalNet is chain
  // r), so the network shares the chain's road and points (`buildTigerNetwork`).
  for (const { chains } of locals)
    for (const c of chains) {
      if (byTlid.has(c.tlid)) continue;
      byTlid.set(c.tlid, inputs.length);
      inputs.push(c);
    }
  for (const leg of legs)
    for (const s of leg.path.steps) {
      if (!s.graph || byGraph.has(s.edge)) continue;
      const line = lines.get(s.edge);
      if (!line) throw new Error(`atlas graph router: no line for graph edge ${String(s.edge)}`);
      const r = atIndex(g.roads, atIndex(g.edgeRoad, s.edge));
      byGraph.set(s.edge, inputs.length);
      inputs.push({
        tlid: -1,
        cls: r.cls,
        identities: [],
        pts: line,
        ends: [
          g.nodeLayer[atIndex(g.edgeA, s.edge)] as 0 | 1,
          g.nodeLayer[atIndex(g.edgeB, s.edge)] as 0 | 1,
        ],
        road: {
          name: r.name,
          ...(r.alt !== undefined ? { alt: r.alt } : {}),
          lvl: r.lvl,
          ...(r.state !== undefined ? { state: r.state } : {}),
          identity: r.identity,
        },
        cm: atIndex(g.edgeCm, s.edge),
      });
    }
  const { net, chainOfRoad } = buildTigerNetwork(inputs);
  // A graph edge's road is no one chain.
  for (let r = 0; r < net.roads.length; r++)
    if (atIndex(inputs, atIndex(chainOfRoad, r)).tlid === -1) delete atIndex(net.roads, r).tlid;
  // Directed edge per input chain: [along, against].
  const edgeOf: [number, number][] = inputs.map(() => [-1, -1]);
  net.edges.forEach((e, i) => {
    const k = atIndex(chainOfRoad, e.road);
    atIndex(edgeOf, k)[e.seg[0] < e.seg[1] ? 0 : 1] = i;
  });
  const moveLocal = (local: LocalNet, i: number): number => {
    const e = atIndex(local.net.edges, i);
    const k = must(
      byTlid.get(
        must(atIndex(local.net.roads, e.road).tlid, "atIndex(local.net.roads, e.road).tlid"),
      ),
      'byTlid.get(must(atIndex(local.net.roads, e.road).tlid, "atIndex(local.',
    );
    return atIndex(atIndex(edgeOf, k), e.seg[0] < e.seg[1] ? 0 : 1);
  };
  const out: PathResult[] = [];
  const snaps: [Snap, Snap][] = [];
  for (const leg of legs) {
    const local = atIndex(locals, leg.local);
    const edges = leg.path.steps.map((s) =>
      s.graph
        ? atIndex(
            atIndex(edgeOf, must(byGraph.get(s.edge), "byGraph.get(s.edge)")),
            s.forward ? 0 : 1,
          )
        : moveLocal(local, s.edge),
    );
    out.push({ edges, meters: leg.path.meters, seconds: leg.path.seconds });
    snaps.push([
      { ...leg.a, edge: moveLocal(local, leg.a.edge) },
      { ...leg.b, edge: moveLocal(local, leg.b.edge) },
    ]);
  }
  return { net, legs: out, snaps };
}
