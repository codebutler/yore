// Atlas's router: snap a point to the routable network, then A* between two
// snaps (spec § "Routing"). Pure and headless (bun-tested); it runs in the
// routing worker.
//
// Cost model:
// - Shortest weighs metres; Quickest weighs estimated seconds by the speed
//   table (`speedMph`) plus `CHANGE_PENALTY_S` whenever the route changes from
//   one named road to another (route kind + name, so I 80 → US 80 is a change;
//   a TIGER road compares its `identity` instead, so CT 9 filed as "Chester
//   Bowles Hwy" is still CT 9. Within a TIGER network only unnamed roads lack
//   an identity, and they differ by kind + name from every named one, so the
//   two keys never disagree). Speeds are TIGER's by class when a road has one.
//   Connectors (`Edge.connector`) run at `CONNECTOR_MPH`, carry no name and
//   never trigger the penalty themselves; TIGER ramps carry no name either: the penalty is charged when the road
//   after them differs from the road before them.
// - An edge's length is the length of its drawn line (`edgeGeometry`, node
//   positions included), so every edge is at least as long as the
//   great-circle distance between its ends and the heuristic is consistent.
//   A TIGER road read from routing data uses its integer centimetres
//   (`NetRoad.cm`) instead, the figure the composite router uses too.
// - The search state is (node, last named road): Quickest needs it for the
//   penalty. Shortest has one state per node.
// - Stops are snaps: points on an edge's interior. The route starts and ends
//   there, covering the snapped edges partly.
// - Avoid Tolls / Avoid Ferries make every toll or ferry edge impassable (the
//   route fails rather than use one) EXCEPT the two snapped edges: a stop on
//   a toll road has to drive along it to leave it or reach it, so those
//   partial edges are always usable (ruling 2026-11-12). Ferries are never
//   snapped to, so in practice the exception is tolls.
// - Stops on different pieces of the network return null without searching.
// - Heuristic: great-circle distance to the destination point (Shortest), or
//   that ÷ the fastest speed in the table (Quickest; TIGER's table when the
//   network's roads carry a class).

import { atIndex, must } from "./must.ts";
import { TIGER_MAX_MPH, TIGER_MPH } from "./tiger/classes.ts";
import {
  edgeGeometry,
  haversineMeters,
  isFerry,
  limitedAccess,
  type NetRoad,
  type Network,
} from "./network.ts";
import type { City, StateRing } from "./itinerary.ts";

/** us-routing.json as scripts/build-mapdata.mjs --routing writes it. */
export interface RoutingFile {
  roads: {
    pts: [number, number][];
    name: string;
    type: string;
    lvl: NetRoad["lvl"];
    toll?: number;
    xw?: number;
    oneWay?: true;
    alt?: string;
  }[];
  /** The states and towns the itinerary names, when the file brings its own
   *  (the Detailed disc's reach Alaska and Hawaii; the built-in map's don't). */
  states?: StateRing[];
  towns?: City[];
}

/** The routing file's roads as network input. */
export function routingRoads(file: RoutingFile): NetRoad[] {
  return file.roads.map((r) => ({
    pts: r.pts,
    name: r.name,
    type: r.type,
    lvl: r.lvl,
    toll: r.toll === 1,
    expressway: r.xw === 1,
    ...(r.oneWay ? { oneWay: true as const } : {}),
    ...(r.alt ? { alt: r.alt } : {}),
  }));
}

/** A stop projected onto the nearest routable edge. `t` runs 0..1 along the
 *  edge's line from its `from` node; `meters` is the distance from the asked
 *  point to the projection. */
export interface Snap {
  edge: number;
  t: number;
  lon: number;
  lat: number;
  meters: number;
}

export type Objective = "quickest" | "shortest";

export interface RouteOptions {
  objective: Objective;
  avoidTolls: boolean;
  avoidFerries: boolean;
}

/**
 * A route: the directed edges driven, in order (the first and last only in
 * part, from and to the snaps; one edge when both stops are on it, none when
 * they are the same point). `seconds` is an estimate (speed table + change
 * penalties) whichever objective was used.
 */
export interface PathResult {
  edges: number[];
  meters: number;
  seconds: number;
}

/** Estimated cost of changing from one named road to another, seconds. */
export const CHANGE_PENALTY_S = 120;
/** Connector edges (bridged gaps): an estimate. */
export const CONNECTOR_MPH = 25;
/** The fastest speed in the table: the Quickest heuristic divides by it. */
const MAX_MPH = 65;
const MPS_PER_MPH = 1609.344 / 3600;

/**
 * Seconds to drive `meters` at `mph`. The one conversion: the TIGER composite
 * router (tiger/graph-router.ts) times graph edges with it too, so a graph
 * edge and its local copies cost the same.
 */
export function driveSeconds(meters: number, mph: number): number {
  return meters / (mph * MPS_PER_MPH);
}

/** Estimated speed on a road (Global Constraints' table; TIGER's by class). */
export function speedMph(r: NetRoad): number {
  if (r.cls) return TIGER_MPH[r.cls];
  if (isFerry(r)) return 10;
  if (limitedAccess(r)) return 65;
  switch (r.type) {
    case "Major Highway":
    case "Beltway":
    case "Bypass":
      return 55;
    case "Secondary Highway":
      return 45;
    default:
      return 35;
  }
}

/** Per-network tables the router derives once. */
interface Prep {
  /** Edge line length, metres. */
  len: Float64Array;
  /** Estimated seconds to drive the whole edge. */
  time: Float64Array;
  /** Interned route (identity, else kind + name) per edge; -1 for a connector or ramp. */
  name: Int32Array;
  names: number;
  /** The fastest speed on the network's table (the Quickest heuristic). */
  maxMph: number;
  toll: Uint8Array;
  ferry: Uint8Array;
  /** Connected piece of the network per node (over all edges). */
  comp: Int32Array;
  /** Spatial index over the snappable segments, built on the first snap. */
  grid?: SegGrid;
}

/** Snappable segments (one direction of each non-ferry, non-connector edge) bucketed by cell. */
interface SegGrid {
  cell: number;
  minLon: number;
  minLat: number;
  cols: number;
  rows: number;
  /** Segment `s`: edge, index within the edge's line, and its two ends. */
  edge: Int32Array;
  seg: Int32Array;
  xy: Float64Array;
  cells: Map<number, number[]>;
}

/** Cell size in degrees: a few edges' worth of road across the continental US. */
const GRID_CELL_DEG = 0.25;

const preps = new WeakMap<Network, Prep>();

function prep(net: Network): Prep {
  const have = preps.get(net);
  if (have) return have;
  const m = net.edges.length;
  const len = new Float64Array(m);
  const time = new Float64Array(m);
  const name = new Int32Array(m);
  const toll = new Uint8Array(m);
  const ferry = new Uint8Array(m);
  const ids = new Map<string, number>();
  for (let i = 0; i < m; i++) {
    const e = atIndex(net.edges, i);
    const r = atIndex(net.roads, e.road);
    let l = 0;
    if (r.cm !== undefined && !e.connector) {
      // A TIGER road with routing data: its integer centimetres (every TIGER
      // edge covers its whole road).
      l = r.cm / 100;
    } else {
      const line = edgeGeometry(net, e);
      for (let k = 1; k < line.length; k++)
        l += haversineMeters(
          atIndex(line, k - 1)[0],
          atIndex(line, k - 1)[1],
          atIndex(line, k)[0],
          atIndex(line, k)[1],
        );
    }
    len[i] = l;
    if (e.connector) {
      time[i] = driveSeconds(l, CONNECTOR_MPH);
      name[i] = -1;
      continue;
    }
    time[i] = driveSeconds(l, speedMph(r));
    toll[i] = r.toll ? 1 : 0;
    ferry[i] = isFerry(r) ? 1 : 0;
    // A ramp is transparent like a connector: I-95 → ramp → US 1 is one
    // change, I-95 → ramp → I-95 none (ruling, TIGER Task 5).
    if (r.ramp || r.cls === "ramp") {
      name[i] = -1;
      continue;
    }
    // One road under two names (a route's number, its local name) is one
    // road: TIGER roads compare their identity, others kind + name.
    const key = r.identity !== undefined ? `id:${r.identity}` : `${r.lvl}:${r.name}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    name[i] = id;
  }
  const nodes = net.nodes.length / 2;
  const comp = Int32Array.from({ length: nodes }, (_, v) => v);
  const find = (x: number): number => {
    while (comp[x] !== x) {
      comp[x] = atIndex(comp, atIndex(comp, x));
      x = atIndex(comp, x);
    }
    return x;
  };
  for (const e of net.edges) {
    const a = find(e.from);
    const b = find(e.to);
    if (a !== b) comp[a] = b;
  }
  for (let v = 0; v < nodes; v++) comp[v] = find(v);
  const tiger = net.roads.some((r) => r.cls !== undefined);
  const maxMph = tiger ? TIGER_MAX_MPH : MAX_MPH;
  const p: Prep = { len, time, name, names: ids.size, maxMph, toll, ferry, comp };
  preps.set(net, p);
  return p;
}

/** Paired edges retain both orientations for snapping and clipping geometry.
 * A zero-length partial edge at a junction traverses no road. */
export function canDrive(net: Network, i: number, fraction = 1): boolean {
  const e = atIndex(net.edges, i);
  return fraction === 0 || e.seg[0] <= e.seg[1] || !atIndex(net.roads, e.road).oneWay;
}

/** The reverse of a directed edge (same road piece, other direction). */
export function reverseOf(net: Network, i: number): number {
  const e = atIndex(net.edges, i);
  for (let j = atIndex(net.out, e.to); j < atIndex(net.out, e.to + 1); j++) {
    const f = atIndex(net.edges, j);
    if (
      f.to === e.from &&
      f.road === e.road &&
      f.seg[0] === e.seg[1] &&
      f.seg[1] === e.seg[0] &&
      !f.connector === !e.connector
    )
      return j;
  }
  throw new Error(`atlas router: edge ${String(i)} has no reverse`);
}

/**
 * The nearest point on a routable edge (not a ferry, not a connector) to
 * (lon, lat), or null when the network has none.
 */
export function snap(net: Network, lon: number, lat: number): Snap | null {
  const p = prep(net);
  const g = (p.grid ||= buildGrid(net, p));
  const RAD = Math.PI / 180;
  const kx = Math.cos(lat * RAD);
  let best = -1;
  let bestD = Infinity;
  let bestSeg = 0;
  let bestU = 0;
  const cx = Math.floor((lon - g.minLon) / g.cell);
  const cy = Math.floor((lat - g.minLat) / g.cell);
  const maxRing =
    Math.max(Math.abs(cx), Math.abs(cx - g.cols), Math.abs(cy), Math.abs(cy - g.rows)) + 1;
  for (let r = 0; r <= maxRing; r++) {
    // Ring r's cells are at least r - 1 whole cells away in x or y (the point
    // sits somewhere inside its own cell); stop once the best is closer.
    if (best >= 0 && (r - 1) * g.cell * Math.min(1, kx) >= Math.sqrt(bestD)) break;
    for (let x = cx - r; x <= cx + r; x++) {
      const edgeRow = x === cx - r || x === cx + r;
      for (let y = cy - r; y <= cy + r; y += edgeRow || r === 0 ? 1 : 2 * r) {
        const list = g.cells.get(x * 100003 + y);
        if (!list) continue;
        for (const s of list) {
          const o = s * 4;
          const ax = (atIndex(g.xy, o) - lon) * kx;
          const ay = atIndex(g.xy, o + 1) - lat;
          const vx = (atIndex(g.xy, o + 2) - atIndex(g.xy, o)) * kx;
          const vy = atIndex(g.xy, o + 3) - atIndex(g.xy, o + 1);
          const l2 = vx * vx + vy * vy;
          const u = l2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * vx + ay * vy) / l2));
          const dx = ax + vx * u;
          const dy = ay + vy * u;
          const d = dx * dx + dy * dy;
          const i = atIndex(g.edge, s);
          const k = atIndex(g.seg, s);
          if (d < bestD || (d === bestD && (i < best || (i === best && k < bestSeg)))) {
            bestD = d;
            best = i;
            bestSeg = k;
            bestU = u;
          }
        }
      }
    }
  }
  return snapResult(net, p, lon, lat, best, bestSeg, bestU);
}

function buildGrid(net: Network, p: Prep): SegGrid {
  let minLon = Infinity;
  let minLat = Infinity;
  for (let v = 0; v < net.nodes.length / 2; v++) {
    minLon = Math.min(minLon, atIndex(net.nodes, 2 * v));
    minLat = Math.min(minLat, atIndex(net.nodes, 2 * v + 1));
  }
  if (!Number.isFinite(minLon)) {
    minLon = 0;
    minLat = 0;
  }
  const cell = GRID_CELL_DEG;
  const edge: number[] = [];
  const seg: number[] = [];
  const xy: number[] = [];
  const cells = new Map<number, number[]>();
  let cols = 1;
  let rows = 1;
  for (let i = 0; i < net.edges.length; i++) {
    const e = atIndex(net.edges, i);
    if (e.connector || p.ferry[i] || e.from > e.to) continue;
    const line = edgeGeometry(net, e);
    for (let k = 1; k < line.length; k++) {
      const a = atIndex(line, k - 1);
      const b = atIndex(line, k);
      const s = edge.length;
      edge.push(i);
      seg.push(k - 1);
      xy.push(a[0], a[1], b[0], b[1]);
      const x0 = Math.floor((Math.min(a[0], b[0]) - minLon) / cell);
      const x1 = Math.floor((Math.max(a[0], b[0]) - minLon) / cell);
      const y0 = Math.floor((Math.min(a[1], b[1]) - minLat) / cell);
      const y1 = Math.floor((Math.max(a[1], b[1]) - minLat) / cell);
      cols = Math.max(cols, x1 + 1);
      rows = Math.max(rows, y1 + 1);
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
          const key = x * 100003 + y;
          const list = cells.get(key);
          if (list) list.push(s);
          else cells.set(key, [s]);
        }
    }
  }
  return {
    cell,
    minLon,
    minLat,
    cols,
    rows,
    edge: Int32Array.from(edge),
    seg: Int32Array.from(seg),
    xy: Float64Array.from(xy),
    cells,
  };
}

/**
 * The linear-scan snap the grid replaced: the same answer (the oracle for
 * tests), without building a grid, for a network snapped once and dropped
 * (a TIGER stop window).
 */
export function snapLinear(net: Network, lon: number, lat: number): Snap | null {
  const p = prep(net);
  const RAD = Math.PI / 180;
  const kx = Math.cos(lat * RAD);
  let best = -1;
  let bestD = Infinity;
  let bestSeg = 0;
  let bestU = 0;
  // Nearest by local equirectangular distance (degrees scaled at the stop's
  // latitude), over one direction of each edge.
  for (let i = 0; i < net.edges.length; i++) {
    const e = atIndex(net.edges, i);
    if (e.connector || p.ferry[i] || e.from > e.to) continue;
    const line = edgeGeometry(net, e);
    for (let k = 1; k < line.length; k++) {
      const a = atIndex(line, k - 1);
      const b = atIndex(line, k);
      const ax = (a[0] - lon) * kx;
      const ay = a[1] - lat;
      const vx = (b[0] - a[0]) * kx;
      const vy = b[1] - a[1];
      const l2 = vx * vx + vy * vy;
      const u = l2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * vx + ay * vy) / l2));
      const dx = ax + vx * u;
      const dy = ay + vy * u;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = i;
        bestSeg = k - 1;
        bestU = u;
      }
    }
  }
  return snapResult(net, p, lon, lat, best, bestSeg, bestU);
}

function snapResult(
  net: Network,
  p: Prep,
  lon: number,
  lat: number,
  best: number,
  bestSeg: number,
  bestU: number,
): Snap | null {
  if (best < 0) return null;
  const line = edgeGeometry(net, atIndex(net.edges, best));
  const a = atIndex(line, bestSeg);
  const b = atIndex(line, bestSeg + 1);
  const plon = a[0] + (b[0] - a[0]) * bestU;
  const plat = a[1] + (b[1] - a[1]) * bestU;
  let before = 0;
  for (let k = 1; k <= bestSeg; k++)
    before += haversineMeters(
      atIndex(line, k - 1)[0],
      atIndex(line, k - 1)[1],
      atIndex(line, k)[0],
      atIndex(line, k)[1],
    );
  before += haversineMeters(a[0], a[1], plon, plat);
  const total = atIndex(p.len, best);
  return {
    edge: best,
    t: total === 0 ? 0 : Math.min(1, before / total),
    lon: plon,
    lat: plat,
    meters: haversineMeters(lon, lat, plon, plat),
  };
}

/** A min-heap of (key, state) pairs (shared with tiger/graph-router.ts). */
export class Heap {
  // Typed and grown by doubling: a national search pushes millions of
  // entries, and two number[]s of them were a large share of its JS heap.
  private keys = new Float64Array(1024);
  private vals = new Float64Array(1024);
  private n = 0;
  get size(): number {
    return this.n;
  }
  push(key: number, val: number): void {
    if (this.n === this.keys.length) {
      const k = new Float64Array(this.n * 2);
      k.set(this.keys);
      this.keys = k;
      const v = new Float64Array(this.n * 2);
      v.set(this.vals);
      this.vals = v;
    }
    const ks = this.keys;
    const vs = this.vals;
    let i = this.n++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (atIndex(ks, p) <= key) break;
      ks[i] = atIndex(ks, p);
      vs[i] = atIndex(vs, p);
      i = p;
    }
    ks[i] = key;
    vs[i] = val;
  }
  /** Removes the minimum; returns its state (read its key with `topKey` first). */
  pop(): number {
    const ks = this.keys;
    const vs = this.vals;
    const top = atIndex(vs, 0);
    const n = --this.n;
    const key = atIndex(ks, n);
    const val = atIndex(vs, n);
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && atIndex(ks, r) < atIndex(ks, l) ? r : l;
        if (atIndex(ks, c) >= key) break;
        ks[i] = atIndex(ks, c);
        vs[i] = atIndex(vs, c);
        i = c;
      }
      ks[i] = key;
      vs[i] = val;
    }
    return top;
  }
  topKey(): number {
    return atIndex(this.keys, 0);
  }
}

/** Same undirected edge? Returns `b.t` in `a.edge`'s direction, else null. */
export function sameEdgeT(net: Network, a: Snap, b: Snap): number | null {
  if (a.edge === b.edge) return b.t;
  const ea = atIndex(net.edges, a.edge);
  const eb = atIndex(net.edges, b.edge);
  if (
    ea.from === eb.to &&
    ea.to === eb.from &&
    ea.road === eb.road &&
    ea.seg[0] === eb.seg[1] &&
    ea.seg[1] === eb.seg[0] &&
    !ea.connector === !eb.connector
  )
    return 1 - b.t;
  return null;
}

const GOAL = -1;

/**
 * The best route from snap `a` to snap `b`, or null when no route exists
 * (different pieces of the network, or only through avoided edges).
 */
export function route(net: Network, a: Snap, b: Snap, o: RouteOptions): PathResult | null {
  const p = prep(net);
  const quick = o.objective === "quickest";
  const cost = quick ? p.time : p.len;
  const penalty = quick ? CHANGE_PENALTY_S : 0;
  // Shortest has no penalty, so one state per node. Quickest's last-road
  // value `NONE` is "no named road yet" (a stop on a ramp): it never charges.
  const NONE = p.names;
  const K = quick ? p.names + 1 : 1;
  const nameOf = (i: number): number =>
    quick ? (atIndex(p.name, i) < 0 ? NONE : atIndex(p.name, i)) : 0;
  const hScale = quick ? 1 / (p.maxMph * MPS_PER_MPH) : 1;
  const h = (v: number): number =>
    haversineMeters(atIndex(net.nodes, 2 * v), atIndex(net.nodes, 2 * v + 1), b.lon, b.lat) *
    hScale;

  const ea = atIndex(net.edges, a.edge);
  const eb = atIndex(net.edges, b.edge);
  const aName = nameOf(a.edge);
  const bName = nameOf(b.edge);
  const bCost = atIndex(cost, b.edge);

  // g per state (node * K + name), predecessor state and the edge taken.
  const g = new Map<number, number>();
  const prevState = new Map<number, number>();
  const prevEdge = new Map<number, number>();
  let goalG = Infinity;
  let goalPrev = -2; // -2: straight along the shared edge
  let goalEdge = -1; // the directed edge the route ends on
  const heap = new Heap();

  const tb = sameEdgeT(net, a, b);
  // Different pieces of the network: nothing to search.
  if (tb === null && p.comp[ea.from] !== p.comp[eb.from]) return null;
  if (
    tb !== null &&
    canDrive(net, tb >= a.t ? a.edge : reverseOf(net, a.edge), Math.abs(tb - a.t))
  ) {
    goalG = Math.abs(tb - a.t) * atIndex(cost, a.edge);
    heap.push(goalG, GOAL);
  }
  const relax = (state: number, v: number, d: number, from: number, edge: number): void => {
    if (d >= (g.get(state) ?? Infinity)) return;
    g.set(state, d);
    prevState.set(state, from);
    prevEdge.set(state, edge);
    heap.push(d + h(v), state);
  };
  const aCost = atIndex(cost, a.edge);
  // The start state's edge says which way the route leaves the snap (on a
  // loop chain both ends are one node: the cheaper way wins the state).
  if (canDrive(net, a.edge, 1 - a.t))
    relax(ea.to * K + aName, ea.to, (1 - a.t) * aCost, -1, a.edge);
  const aRev = reverseOf(net, a.edge);
  if (canDrive(net, aRev, a.t)) relax(ea.from * K + aName, ea.from, a.t * aCost, -1, aRev);
  const bRev = reverseOf(net, b.edge);

  while (heap.size > 0) {
    const f = heap.topKey();
    const s = heap.pop();
    if (s === GOAL) {
      if (f > goalG) continue;
      break;
    }
    const v = Math.floor(s / K);
    const nm = s - v * K;
    const d = must(g.get(s), "g.get(s)");
    if (f > d + h(v) + 1e-9 * (1 + f)) continue; // stale entry
    if (d >= goalG) continue;
    const pen = nm !== bName && nm !== NONE && bName !== NONE ? penalty : 0;
    // Arrive along b's edge at its `from` end, or against it at its `to`
    // end (a loop chain's one node is both: each is tried).
    for (const [end, part, edge] of [
      [eb.from, b.t * bCost, b.edge],
      [eb.to, (1 - b.t) * bCost, bRev],
    ] as const) {
      if (v !== end || !canDrive(net, edge, edge === b.edge ? b.t : 1 - b.t)) continue;
      const total = d + part + pen;
      if (total < goalG) {
        goalG = total;
        goalPrev = s;
        goalEdge = edge;
        heap.push(total, GOAL);
      }
    }
    for (let i = atIndex(net.out, v); i < atIndex(net.out, v + 1); i++) {
      if (!canDrive(net, i) || (o.avoidTolls && p.toll[i]) || (o.avoidFerries && p.ferry[i]))
        continue;
      const e = atIndex(net.edges, i);
      const en = atIndex(p.name, i);
      let next = nm;
      let c = atIndex(cost, i);
      if (quick && en >= 0) {
        if (en !== nm && nm !== NONE) c += penalty;
        next = en;
      }
      relax(e.to * K + next, e.to, d + c, s, i);
    }
  }
  if (goalG === Infinity) return null;

  // Reconstruct: the directed edges driven, with how much of the first and last.
  if (goalPrev === -2) {
    if (tb === a.t) return { edges: [], meters: 0, seconds: 0 };
    const forward = must(tb, "tb") > a.t;
    const edge = forward ? a.edge : reverseOf(net, a.edge);
    const frac = Math.abs(must(tb, "tb") - a.t);
    return {
      edges: [edge],
      meters: frac * atIndex(p.len, a.edge),
      seconds: frac * atIndex(p.time, a.edge),
    };
  }
  // Walk back to the start state; the edges between are driven whole.
  const mid: number[] = [];
  let s = goalPrev;
  for (
    let from = must(prevState.get(s), "prevState.get(s)");
    from !== -1;
    from = must(prevState.get(s), "prevState.get(s)")
  ) {
    mid.push(must(prevEdge.get(s), "prevEdge.get(s)"));
    s = from;
  }
  mid.reverse();
  // The start left toward ea.to (along a.edge) or ea.from (against it); the
  // end arrived at eb.from (along b.edge) or eb.to (against it).
  const startEdge = must(prevEdge.get(s), "prevEdge.get(s)");
  const startFrac = startEdge === a.edge ? 1 - a.t : a.t;
  const endEdge = goalEdge;
  const endFrac = endEdge === b.edge ? b.t : 1 - b.t;

  const edges = [startEdge, ...mid, endEdge];
  let meters = startFrac * atIndex(p.len, a.edge) + endFrac * atIndex(p.len, b.edge);
  let seconds = startFrac * atIndex(p.time, a.edge) + endFrac * atIndex(p.time, b.edge);
  let last = atIndex(p.name, a.edge);
  for (const i of mid) {
    meters += atIndex(p.len, i);
    seconds += atIndex(p.time, i);
    const n = atIndex(p.name, i);
    if (n >= 0) {
      if (last >= 0 && n !== last) seconds += CHANGE_PENALTY_S;
      last = n;
    }
  }
  const bn = atIndex(p.name, b.edge);
  if (bn >= 0 && last >= 0 && bn !== last) seconds += CHANGE_PENALTY_S;
  return { edges, meters, seconds };
}

/** The point at fraction `t` of a line's length, and the vertex index after it. */
function cut(line: [number, number][], t: number): { pt: [number, number]; k: number } {
  let total = 0;
  const segs: number[] = [];
  for (let k = 1; k < line.length; k++) {
    const m = haversineMeters(
      atIndex(line, k - 1)[0],
      atIndex(line, k - 1)[1],
      atIndex(line, k)[0],
      atIndex(line, k)[1],
    );
    segs.push(m);
    total += m;
  }
  let want = t * total;
  for (let k = 1; k < line.length; k++) {
    const m = atIndex(segs, k - 1);
    if (want <= m || k === line.length - 1) {
      const u = m === 0 ? 0 : Math.min(1, want / m);
      const a = atIndex(line, k - 1);
      const b = atIndex(line, k);
      return { pt: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], k };
    }
    want -= m;
  }
  return { pt: atIndex(line, 0), k: 1 };
}

/** Part of a line between fractions t0 < t1 of its length. */
function part(line: [number, number][], t0: number, t1: number): [number, number][] {
  const a = cut(line, t0);
  const b = cut(line, t1);
  const out: [number, number][] = [a.pt];
  for (let k = a.k; k < b.k; k++) out.push(atIndex(line, k));
  out.push(b.pt);
  return out;
}

/**
 * One driven piece of a route: a directed edge, or the part of it between a
 * snap and its end. `meters` and `seconds` are the router's own figures for
 * the piece (the edge's length and time × the fraction driven); `penalty` is
 * the change penalty the router charged on entering it (Quickest's
 * `CHANGE_PENALTY_S` when its named road differs from the last named road
 * before it; connectors never carry one). So the pieces' meters sum to
 * `PathResult.meters`, and their seconds + penalties to `PathResult.seconds`.
 */
export interface PathPiece {
  edge: number;
  line: [number, number][];
  meters: number;
  seconds: number;
  penalty: number;
}

/** A route as its driven pieces, from snap `a` to snap `b`, in order. */
export function pathPieces(net: Network, a: Snap, b: Snap, r: PathResult): PathPiece[] {
  const p = prep(net);
  const n = r.edges.length;
  if (n === 0) return [];
  const same = (s: Snap, i: number): boolean => i === s.edge || i === reverseOf(net, s.edge);
  if (!same(a, atIndex(r.edges, 0)) || !same(b, atIndex(r.edges, n - 1)))
    throw new Error("atlas router: path does not start and end on its snaps");
  // Fraction of the edge's line (from its `from` node) where a snap sits.
  const at = (s: Snap, i: number): number => (i === s.edge ? s.t : 1 - s.t);
  const out: PathPiece[] = [];
  let last = -1;
  for (let k = 0; k < n; k++) {
    const i = atIndex(r.edges, k);
    const full = edgeGeometry(net, atIndex(net.edges, i));
    const t0 = k === 0 ? at(a, i) : 0;
    const t1 = k === n - 1 ? at(b, i) : 1;
    const line = t0 === 0 && t1 === 1 ? full : part(full, t0, t1);
    const frac = t1 - t0;
    const name = atIndex(p.name, i);
    let penalty = 0;
    if (name >= 0) {
      if (last >= 0 && name !== last) penalty = CHANGE_PENALTY_S;
      last = name;
    }
    out.push({
      edge: i,
      line,
      meters: frac * atIndex(p.len, i),
      seconds: frac * atIndex(p.time, i),
      penalty,
    });
  }
  return out;
}

/** The route's line, from snap `a` to snap `b` (lon, lat pairs). */
export function pathCoords(net: Network, a: Snap, b: Snap, r: PathResult): [number, number][] {
  if (r.edges.length === 0) return [[a.lon, a.lat]];
  const out: [number, number][] = [];
  for (const piece of pathPieces(net, a, b, r))
    for (const q of piece.line) {
      const l = out[out.length - 1];
      if (!l || l[0] !== q[0] || l[1] !== q[1]) out.push(q);
    }
  out[0] = [a.lon, a.lat];
  out[out.length - 1] = [b.lon, b.lat];
  return out;
}
