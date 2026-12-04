import { atIndex, must } from "./must.ts";
// Atlas's routable road network: Natural Earth roads made into a graph by the
// junction rule (spec § "Connectivity on the Natural Earth editions", ruling
// 2026-11-12). Natural Earth does not node its crossings, interstates cross
// other highways mid-line and there are no ramps, so:
//
// - every crossing of two roads (any classes; ferries excluded) is a junction:
//   both roads are split there;
// - endpoints within `joinMeters` of each other are one node (merged nearest
//   pair first; no node spans more than 2 × joinMeters);
// - an endpoint within `joinMeters` of another road's interior is a
//   T-junction: the nearest such road is split at the projected point (not
//   within `joinMeters` of that road's own ends, and never onto a ferry);
// - a road end still dangling (one edge) after that is bridged to the nearest
//   point on another road within `bridgeMeters` by a synthetic connector edge
//   (`Edge.connector`) whose length is the real gap. Ferries never get
//   connectors;
// - then every piece of the network other than the largest is linked to the
//   largest by one more connector, from its node nearest a road of the
//   largest, within `linkMeters` (an island of the data, not of the world:
//   Tucson's AZ 210, El Paso's TX 20).
//
// Output shape, beyond the bare graph:
// - `Network.roads` are COPIES of the input roads with every split point
//   (crossing, T-junction, bridge target) inserted as a vertex, so an edge's
//   `seg` is an integer index range of `Network.roads[edge.road].pts`. Index
//   that array, not the input.
// - `Network.stats` counts what the rule did (for scripts/atlas/measure-junctions.mjs).
//
// Pure and headless (bun-tested); it runs in the routing worker.

import type { TigerClass } from "./tiger/classes.ts";

export type RouteKind = "I" | "US" | "S" | "O" | "F";

export interface NetRoad {
  pts: [number, number][];
  name: string;
  type: string;
  lvl: RouteKind;
  toll: boolean;
  expressway: boolean;
  /** Travel follows increasing vertex order when the source marks this road one-way. */
  oneWay?: true;
  alt?: string;
  /** TIGER editions: the chain's effective class (drives speed, ferries, limited access). */
  cls?: TigerClass;
  /** TIGER editions: an A63 ramp. */
  ramp?: true;
  /** TIGER editions: the full state name, when the chain lies in one state. */
  state?: string;
  /** TIGER editions: the chain's TLID. */
  tlid?: number;
  /** TIGER editions: the identity the change penalty compares (`roadIdentity`). */
  identity?: string;
  /**
   * TIGER editions with routing data: the road's routing length in integer
   * centimetres (`chainCm`, or a graph edge's `edgeCm`). The router costs a
   * road by it instead of its drawn line, so a graph edge and its local
   * copies cost exactly the same.
   */
  cm?: number;
}

/**
 * One directed edge. `seg` is the index range of `Network.roads[road].pts` it
 * follows, `seg[0]` at the `from` end (the reverse edge has the pair swapped).
 * A connector (`connector: true`) is a straight bridge from the dangling end
 * of `road` (both seg indices are that end's vertex); it follows no road and
 * an itinerary should not name it.
 */
export interface Edge {
  from: number;
  to: number;
  meters: number;
  road: number;
  seg: [number, number];
  connector?: true;
}

export interface NetworkStats {
  /** Endpoint pairs (of different line ends) within joinMeters. */
  endpointPairs: number;
  /** Pairs merged into one node. */
  endpointJoins: number;
  /** Pairs refused because the merged node would span more than 2 × joinMeters. */
  capRefusals: number;
  /** Widest endpoint node, metres. */
  maxClusterMeters: number;
  /** Crossings of two roads made junctions. */
  crossings: number;
  /** Endpoints joined into another road's interior. */
  tJunctions: number;
  /** Connector edges added (undirected). */
  connectors: number;
  /** Pieces off the largest linked to it (connector edges, undirected). */
  componentLinks: number;
  /** Non-ferry road ends still dangling after bridging. */
  danglingEnds: number;
}

export interface Network {
  /** lon,lat pairs, one per node. */
  nodes: Float64Array;
  /** Sorted by `from`; `out[v]..out[v+1]` are node v's edges. */
  edges: Edge[];
  out: Uint32Array;
  roads: NetRoad[];
  stats: NetworkStats;
}

export interface NetworkOptions {
  joinMeters: number;
  /** Largest gap a dangling end is bridged across (0 or absent: none). */
  bridgeMeters?: number;
  /** Largest gap a piece off the main network is linked across (0 or absent: none). */
  linkMeters?: number;
}

/** Natural Earth editions: endpoints within this are one node (measured, 2026-11-11). */
export const NE_JOIN_METERS = 50;
/** Natural Earth editions: dangling ends bridged across at most this (measured, 2026-11-12). */
export const NE_BRIDGE_METERS = 1000;
/** Natural Earth editions: pieces off the main network linked across at most this (ruling 2026-11-12). */
export const NE_LINK_METERS = 10_000;

const R_M = 6_371_008.8;
const RAD = Math.PI / 180;
const M_PER_DEG = R_M * RAD;
/** Split points on one road closer than this are one node. */
const SAME_POINT_M = 1;

/** Great-circle distance in metres. */
export function haversineMeters(aLon: number, aLat: number, bLon: number, bLat: number): number {
  const dLat = (bLat - aLat) * RAD;
  const dLon = (bLon - aLon) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Interstate or expressway (drives the speed table, not connectivity). */
export function limitedAccess(r: NetRoad): boolean {
  if (r.cls) return r.cls === "A1";
  return r.lvl === "I" || r.expressway;
}

/** A ferry route (Natural Earth's type or level, or TIGER's A65). */
export function isFerry(r: NetRoad): boolean {
  return r.lvl === "F" || r.type === "Ferry Route" || r.cls === "ferry";
}

/** The vertices from index `a` to `b` (either direction). */
function slice(pts: [number, number][], a: number, b: number): [number, number][] {
  const out: [number, number][] = [];
  if (a <= b) for (let k = a; k <= b; k++) out.push(atIndex(pts, k));
  else for (let k = a; k >= b; k--) out.push(atIndex(pts, k));
  return out;
}

/** An edge's line, from its `from` node to its `to` node. */
export function edgeGeometry(net: Network, e: Edge): [number, number][] {
  const from: [number, number] = [
    atIndex(net.nodes, e.from * 2),
    atIndex(net.nodes, e.from * 2 + 1),
  ];
  const to: [number, number] = [atIndex(net.nodes, e.to * 2), atIndex(net.nodes, e.to * 2 + 1)];
  if (e.connector) return [from, to];
  const line = slice(atIndex(net.roads, e.road).pts, e.seg[0], e.seg[1]);
  line[0] = from;
  line[line.length - 1] = to;
  return line;
}

function lineMeters(line: [number, number][]): number {
  let m = 0;
  for (let k = 1; k < line.length; k++) {
    const p = atIndex(line, k - 1);
    const q = atIndex(line, k);
    m += haversineMeters(p[0], p[1], q[0], q[1]);
  }
  return m;
}

const GRID_OFFSET = 1_048_576;
const GRID_SPAN = 2_097_152;

/** A uniform lon/lat grid whose cells are at least `meters` wide everywhere in `maxAbsLat`. */
class Grid<T> {
  readonly cellLat: number;
  readonly cellLon: number;
  readonly cells = new Map<number, T[]>();
  constructor(meters: number, maxAbsLat: number) {
    this.cellLat = meters / M_PER_DEG;
    this.cellLon = this.cellLat / Math.cos(Math.min(maxAbsLat, 85) * RAD);
  }
  key(cx: number, cy: number): number {
    // Cells stay well inside ±2^20 for any lon/lat at the sizes used here.
    return (cx + GRID_OFFSET) * GRID_SPAN + (cy + GRID_OFFSET);
  }
  cx(lon: number): number {
    return Math.floor(lon / this.cellLon);
  }
  cy(lat: number): number {
    return Math.floor(lat / this.cellLat);
  }
  add(cx: number, cy: number, v: T): void {
    const k = this.key(cx, cy);
    const list = this.cells.get(k);
    if (list) list.push(v);
    else this.cells.set(k, [v]);
  }
  /** Values in the cells within `reach` cells of a point (3×3 by default). */
  near(lon: number, lat: number, fn: (v: T) => void, reach = 1): void {
    const x = this.cx(lon);
    const y = this.cy(lat);
    for (let dx = -reach; dx <= reach; dx++)
      for (let dy = -reach; dy <= reach; dy++) {
        const list = this.cells.get(this.key(x + dx, y + dy));
        if (list) for (const v of list) fn(v);
      }
  }
}

/** A point where a road is cut; `item` is its node in the union-find. */
interface Cut {
  pos: number;
  lon: number;
  lat: number;
  item: number;
  /** Vertex index in the copied road, filled in when the copy is made. */
  idx: number;
}

interface Hit {
  road: number;
  pos: number;
  lon: number;
  lat: number;
  d: number;
}

/**
 * Build the network: endpoints become nodes (merged with nearby endpoints),
 * crossings and T-junctions split roads, dangling ends are bridged, and every
 * piece between nodes is an edge in both directions.
 */
export function buildNetwork(roads: NetRoad[], opts: NetworkOptions): Network {
  const join = opts.joinMeters;
  const bridge = opts.bridgeMeters ?? 0;
  const cap = 2 * join;
  const n = roads.length;
  const usable = roads.map((r) => r.pts.length >= 2);
  const ferry = roads.map(isFerry);
  let maxAbsLat = 0;
  for (let r = 0; r < n; r++)
    if (usable[r])
      for (const p of atIndex(roads, r).pts) maxAbsLat = Math.max(maxAbsLat, Math.abs(p[1]));

  const endLon = new Float64Array(2 * n);
  const endLat = new Float64Array(2 * n);
  for (let r = 0; r < n; r++) {
    if (!usable[r]) continue;
    const pts = atIndex(roads, r).pts;
    endLon[2 * r] = atIndex(pts, 0)[0];
    endLat[2 * r] = atIndex(pts, 0)[1];
    endLon[2 * r + 1] = atIndex(pts, pts.length - 1)[0];
    endLat[2 * r + 1] = atIndex(pts, pts.length - 1)[1];
  }

  // ── 1. Endpoint nodes: merge nearest pairs first, never wider than 2 × join.
  const endGrid = new Grid<number>(join, maxAbsLat);
  for (let e = 0; e < 2 * n; e++)
    if (usable[e >> 1])
      endGrid.add(endGrid.cx(atIndex(endLon, e)), endGrid.cy(atIndex(endLat, e)), e);
  const pairs: { a: number; b: number; d: number }[] = [];
  for (let a = 0; a < 2 * n; a++) {
    if (!usable[a >> 1]) continue;
    endGrid.near(atIndex(endLon, a), atIndex(endLat, a), (b) => {
      if (b <= a) return;
      const d = haversineMeters(
        atIndex(endLon, a),
        atIndex(endLat, a),
        atIndex(endLon, b),
        atIndex(endLat, b),
      );
      if (d <= join) pairs.push({ a, b, d });
    });
  }
  pairs.sort((p, q) => p.d - q.d);
  const members: number[][] = [];
  const clusterOf = new Int32Array(2 * n).fill(-1);
  for (let e = 0; e < 2 * n; e++) {
    if (!usable[e >> 1]) continue;
    clusterOf[e] = members.length;
    members.push([e]);
  }
  let endpointJoins = 0;
  let capRefusals = 0;
  let endpointPairs = 0;
  for (const { a, b } of pairs) {
    if (a >> 1 !== b >> 1) endpointPairs++;
    const ca = atIndex(clusterOf, a);
    const cb = atIndex(clusterOf, b);
    if (ca === cb) continue;
    const ma = atIndex(members, ca);
    const mb = atIndex(members, cb);
    let wide = false;
    for (const x of ma) {
      for (const y of mb)
        if (
          haversineMeters(
            atIndex(endLon, x),
            atIndex(endLat, x),
            atIndex(endLon, y),
            atIndex(endLat, y),
          ) > cap
        ) {
          wide = true;
          break;
        }
      if (wide) break;
    }
    if (wide) {
      capRefusals++;
      continue;
    }
    const [keep, drop] = ma.length >= mb.length ? [ca, cb] : [cb, ca];
    for (const x of atIndex(members, drop)) {
      atIndex(members, keep).push(x);
      clusterOf[x] = keep;
    }
    members[drop] = [];
    endpointJoins++;
  }
  let maxClusterMeters = 0;
  for (const m of members)
    for (let i = 0; i < m.length; i++)
      for (let j = i + 1; j < m.length; j++)
        maxClusterMeters = Math.max(
          maxClusterMeters,
          haversineMeters(
            atIndex(endLon, atIndex(m, i)),
            atIndex(endLat, atIndex(m, i)),
            atIndex(endLon, atIndex(m, j)),
            atIndex(endLat, atIndex(m, j)),
          ),
        );

  // Union-find over items: endpoint clusters first, then one item per cut.
  const parent: number[] = [];
  for (let c = 0; c < members.length; c++) parent.push(c);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = atIndex(parent, atIndex(parent, x));
      x = atIndex(parent, x);
    }
    return x;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  const newItem = (): number => {
    parent.push(parent.length);
    return parent.length - 1;
  };
  const cuts: Cut[][] = roads.map(() => []);
  /** Join `item` to road r at `pos`: its end node when within join of an end, else a cut. */
  const attach = (r: number, pos: number, lon: number, lat: number, item: number): void => {
    if (haversineMeters(lon, lat, atIndex(endLon, 2 * r), atIndex(endLat, 2 * r)) <= join)
      union(item, atIndex(clusterOf, 2 * r));
    else if (
      haversineMeters(lon, lat, atIndex(endLon, 2 * r + 1), atIndex(endLat, 2 * r + 1)) <= join
    )
      union(item, atIndex(clusterOf, 2 * r + 1));
    else atIndex(cuts, r).push({ pos, lon, lat, item, idx: -1 });
  };

  // Segment grid over every usable non-ferry road.
  const segCell = Math.max(join, 2000);
  const segGrid = new Grid<number>(segCell, maxAbsLat);
  const segRoad: number[] = [];
  const segIdx: number[] = [];
  for (let r = 0; r < n; r++) {
    if (!usable[r] || ferry[r]) continue;
    const pts = atIndex(roads, r).pts;
    for (let i = 0; i + 1 < pts.length; i++) {
      const id = segRoad.length;
      segRoad.push(r);
      segIdx.push(i);
      const a = atIndex(pts, i);
      const b = atIndex(pts, i + 1);
      const x1 = segGrid.cx(Math.max(a[0], b[0]));
      const y1 = segGrid.cy(Math.max(a[1], b[1]));
      for (let x = segGrid.cx(Math.min(a[0], b[0])); x <= x1; x++)
        for (let y = segGrid.cy(Math.min(a[1], b[1])); y <= y1; y++) segGrid.add(x, y, id);
    }
  }

  // ── 2. Crossings: every proper intersection of two roads' segments.
  let crossings = 0;
  for (const [key, ids] of segGrid.cells) {
    const cx = Math.floor(key / GRID_SPAN) - GRID_OFFSET;
    const cy = (key % GRID_SPAN) - GRID_OFFSET;
    for (let x = 0; x < ids.length; x++) {
      const s = atIndex(ids, x);
      const ra = atIndex(segRoad, s);
      const A = atIndex(roads, ra).pts;
      const p = atIndex(A, atIndex(segIdx, s));
      const q = atIndex(A, atIndex(segIdx, s) + 1);
      for (let y = x + 1; y < ids.length; y++) {
        const t = atIndex(ids, y);
        const rb = atIndex(segRoad, t);
        if (rb === ra) continue;
        const B = atIndex(roads, rb).pts;
        const u = atIndex(B, atIndex(segIdx, t));
        const v = atIndex(B, atIndex(segIdx, t) + 1);
        const d = (q[0] - p[0]) * (v[1] - u[1]) - (q[1] - p[1]) * (v[0] - u[0]);
        if (d === 0) continue; // parallel or collinear
        const ta = ((u[0] - p[0]) * (v[1] - u[1]) - (u[1] - p[1]) * (v[0] - u[0])) / d;
        if (ta < 0 || ta > 1) continue;
        const tb = ((u[0] - p[0]) * (q[1] - p[1]) - (u[1] - p[1]) * (q[0] - p[0])) / d;
        if (tb < 0 || tb > 1) continue;
        const lon = p[0] + (q[0] - p[0]) * ta;
        const lat = p[1] + (q[1] - p[1]) * ta;
        // Count each crossing once: in the cell that holds it.
        if (segGrid.cx(lon) !== cx || segGrid.cy(lat) !== cy) continue;
        crossings++;
        const item = newItem();
        attach(ra, atIndex(segIdx, s) + ta, lon, lat, item);
        attach(rb, atIndex(segIdx, t) + tb, lon, lat, item);
      }
    }
  }

  /** The nearest point on another non-ferry road's segments within `limit` of (lon, lat). */
  function nearestOn(
    lon: number,
    lat: number,
    self: number,
    limit: number,
    interiorOnly: boolean,
    skip: (r: number) => boolean,
  ): Hit | null {
    const kx = M_PER_DEG * Math.cos(lat * RAD);
    let best: Hit | null = null;
    const seen = new Set<number>();
    const reach = Math.max(1, Math.ceil(limit / segCell));
    segGrid.near(
      lon,
      lat,
      (s) => {
        if (seen.has(s)) return;
        seen.add(s);
        const r = atIndex(segRoad, s);
        if (r === self || skip(r)) return;
        const pts = atIndex(roads, r).pts;
        const i = atIndex(segIdx, s);
        const a = atIndex(pts, i);
        const b = atIndex(pts, i + 1);
        // Local metres around the point.
        const ax = (a[0] - lon) * kx;
        const ay = (a[1] - lat) * M_PER_DEG;
        const vx = (b[0] - lon) * kx - ax;
        const vy = (b[1] - lat) * M_PER_DEG - ay;
        const len2 = vx * vx + vy * vy;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * vx + ay * vy) / len2));
        const px = ax + vx * t;
        const py = ay + vy * t;
        const d = Math.hypot(px, py);
        if (d > limit || (best && d >= best.d)) return;
        const plon = lon + px / kx;
        const plat = lat + py / M_PER_DEG;
        if (interiorOnly) {
          if (haversineMeters(plon, plat, atIndex(endLon, 2 * r), atIndex(endLat, 2 * r)) <= join)
            return;
          if (
            haversineMeters(plon, plat, atIndex(endLon, 2 * r + 1), atIndex(endLat, 2 * r + 1)) <=
            join
          )
            return;
        }
        best = { road: r, pos: i + t, lon: plon, lat: plat, d };
      },
      reach,
    );
    return best;
  }

  // ── 3. T-junctions: each endpoint against the interiors of other roads.
  let tJunctions = 0;
  for (let e = 0; e < 2 * n; e++) {
    if (!usable[e >> 1]) continue;
    const ce = atIndex(clusterOf, e);
    // A road that already meets this end at one of its own ends is skipped.
    const hit = nearestOn(
      atIndex(endLon, e),
      atIndex(endLat, e),
      e >> 1,
      join,
      true,
      (r) => clusterOf[2 * r] === ce || clusterOf[2 * r + 1] === ce,
    );
    if (!hit) continue;
    tJunctions++;
    const item = newItem();
    union(item, ce);
    atIndex(cuts, hit.road).push({ pos: hit.pos, lon: hit.lon, lat: hit.lat, item, idx: -1 });
  }

  // ── 4. Bridges: a non-ferry end whose node has one piece reaches the
  // nearest point on another non-ferry road within `bridge`.
  // `src` is set when the connector starts at a cut (step 4b) rather than at
  // road `road`'s end `end`.
  const bridges: {
    a: number;
    b: number;
    road: number;
    end: number;
    src?: Cut;
    link?: true;
  }[] = [];
  if (bridge > 0) {
    const degree = new Map<number, number>();
    const bump = (item: number) => {
      const root = find(item);
      degree.set(root, (degree.get(root) ?? 0) + 1);
    };
    for (let r = 0; r < n; r++) {
      if (!usable[r]) continue;
      const stops = [
        atIndex(clusterOf, 2 * r),
        ...atIndex(cuts, r)
          .sort((a, b) => a.pos - b.pos)
          .map((c) => c.item),
        atIndex(clusterOf, 2 * r + 1),
      ];
      for (let k = 1; k < stops.length; k++)
        if (find(atIndex(stops, k - 1)) !== find(atIndex(stops, k))) {
          bump(atIndex(stops, k - 1));
          bump(atIndex(stops, k));
        }
    }
    for (let e = 0; e < 2 * n; e++) {
      const r = e >> 1;
      if (!usable[r] || ferry[r]) continue;
      const root = find(atIndex(clusterOf, e));
      if ((degree.get(root) ?? 0) !== 1) continue;
      const hit = nearestOn(atIndex(endLon, e), atIndex(endLat, e), r, bridge, false, () => false);
      if (!hit) continue;
      const item = newItem();
      attach(hit.road, hit.pos, hit.lon, hit.lat, item);
      if (find(item) === root) continue;
      bridges.push({ a: atIndex(clusterOf, e), b: item, road: r, end: e & 1 });
      degree.set(root, 2);
      const target = find(item);
      degree.set(target, (degree.get(target) ?? 0) + 1);
    }
  }

  // ── 5. Cuts on one road at the same point are one node (again after 4b,
  // which adds cuts of its own).
  const mergeSamePointCuts = (): void => {
    for (const list of cuts) {
      list.sort((a, b) => a.pos - b.pos);
      for (let k = 1; k < list.length; k++) {
        const a = atIndex(list, k - 1);
        const b = atIndex(list, k);
        if (haversineMeters(a.lon, a.lat, b.lon, b.lat) <= SAME_POINT_M) union(a.item, b.item);
      }
    }
  };
  mergeSamePointCuts();

  // ── 4b. Islands: every piece of the network other than the largest (by
  // road length) is linked to the largest by one connector, from whichever
  // of its non-ferry nodes lies nearest a non-ferry road of the largest,
  // within `linkMeters`.
  let componentLinks = 0;
  const link = opts.linkMeters ?? 0;
  if (link > 0) {
    // Pieces over items: consecutive stops on a road, and the bridges.
    // A copy of the item union-find, joined further along every piece.
    const comp = Int32Array.from(parent);
    const cfind = (x: number): number => {
      while (comp[x] !== x) {
        comp[x] = atIndex(comp, atIndex(comp, x));
        x = atIndex(comp, x);
      }
      return x;
    };
    const cunion = (a: number, b: number): void => {
      const ra = cfind(a);
      const rb = cfind(b);
      if (ra !== rb) comp[ra] = rb;
    };
    for (let r = 0; r < n; r++) {
      if (!usable[r]) continue;
      let prev = atIndex(clusterOf, 2 * r);
      for (const c of atIndex(cuts, r)) {
        cunion(prev, c.item);
        prev = c.item;
      }
      cunion(prev, atIndex(clusterOf, 2 * r + 1));
    }
    for (const br of bridges) cunion(br.a, br.b);
    const compOf = new Int32Array(n).fill(-1);
    const km = new Map<number, number>();
    for (let r = 0; r < n; r++) {
      if (!usable[r]) continue;
      const c = (compOf[r] = cfind(atIndex(clusterOf, 2 * r)));
      km.set(c, (km.get(c) ?? 0) + lineMeters(atIndex(roads, r).pts));
    }
    let main = -1;
    for (const [c, m] of km) if (main < 0 || m > must(km.get(main), "km.get(main)")) main = c;
    const roadComp = (r: number): number => atIndex(compOf, r);
    // Each other piece's candidate points: its non-ferry roads' ends and cuts.
    const best = new Map<
      number,
      { hit: Hit; road: number; end: number; src?: Cut; item: number }
    >();
    const consider = (
      r: number,
      lon: number,
      lat: number,
      item: number,
      end: number,
      src?: Cut,
    ) => {
      const c = roadComp(r);
      if (c === main) return;
      const had = best.get(c);
      // Search near first (a small grid reach), then out to the link distance,
      // never past the piece's best so far: a wide reach is the expensive part.
      const cap = had ? had.hit.d : link;
      let hit: Hit | null = null;
      for (const limit of cap > segCell ? [segCell, cap] : [cap]) {
        hit = nearestOn(lon, lat, r, limit, false, (q) => compOf[q] !== main);
        if (hit) break;
      }
      if (hit && (!had || hit.d < had.hit.d))
        best.set(c, { hit, road: r, end, item, ...(src ? { src } : {}) });
    };
    if (main >= 0)
      for (let r = 0; r < n; r++) {
        if (!usable[r] || ferry[r]) continue;
        consider(r, atIndex(endLon, 2 * r), atIndex(endLat, 2 * r), atIndex(clusterOf, 2 * r), 0);
        consider(
          r,
          atIndex(endLon, 2 * r + 1),
          atIndex(endLat, 2 * r + 1),
          atIndex(clusterOf, 2 * r + 1),
          1,
        );
        for (const c of atIndex(cuts, r)) consider(r, c.lon, c.lat, c.item, 0, c);
      }
    for (const { hit, road, end, src, item } of best.values()) {
      const target = newItem();
      attach(hit.road, hit.pos, hit.lon, hit.lat, target);
      bridges.push({ a: item, b: target, road, end, link: true, ...(src ? { src } : {}) });
      componentLinks++;
    }
    mergeSamePointCuts();
  }

  // ── 6. Node positions: a cut's point when the node has one (the road it
  // cuts runs there), else the mean of its endpoints.
  const pos = new Map<number, { lon: number; lat: number; n: number; fixed: boolean }>();
  for (let c = 0; c < members.length; c++) {
    if (atIndex(members, c).length === 0) continue;
    const root = find(c);
    const acc = pos.get(root) ?? { lon: 0, lat: 0, n: 0, fixed: false };
    if (!acc.fixed)
      for (const e of atIndex(members, c)) {
        acc.lon += atIndex(endLon, e);
        acc.lat += atIndex(endLat, e);
        acc.n++;
      }
    pos.set(root, acc);
  }
  for (const list of cuts)
    for (const c of list) {
      const root = find(c.item);
      const acc = pos.get(root);
      if (!acc || !acc.fixed) pos.set(root, { lon: c.lon, lat: c.lat, n: 1, fixed: true });
    }
  const nodeOfRoot = new Map<number, number>();
  const lons: number[] = [];
  const lats: number[] = [];
  for (const [root, acc] of pos) {
    nodeOfRoot.set(root, lons.length);
    lons.push(acc.lon / acc.n);
    lats.push(acc.lat / acc.n);
  }
  const nodeOf = (item: number): number =>
    must(nodeOfRoot.get(find(item)), "nodeOfRoot.get(find(item))");

  // ── 7. Edges: each road copied with its cuts as vertices, cut into pieces.
  const edges: Edge[] = [];
  const outRoads: NetRoad[] = roads.map((road, r) => {
    const list = atIndex(cuts, r);
    if (!usable[r] || list.length === 0) return road;
    const pts: [number, number][] = [];
    let c = 0;
    for (let i = 0; i < road.pts.length; i++) {
      pts.push(atIndex(road.pts, i));
      while (c < list.length && atIndex(list, c).pos < i + 1) {
        const cut = atIndex(list, c++);
        if (cut.pos === i) cut.idx = pts.length - 1;
        else {
          pts.push([cut.lon, cut.lat]);
          cut.idx = pts.length - 1;
        }
      }
    }
    return { ...road, pts };
  });
  for (let r = 0; r < n; r++) {
    if (!usable[r]) continue;
    const pts = atIndex(outRoads, r).pts;
    const stops = [
      { idx: 0, node: nodeOf(atIndex(clusterOf, 2 * r)) },
      ...atIndex(cuts, r).map((c) => ({ idx: c.idx, node: nodeOf(c.item) })),
      { idx: pts.length - 1, node: nodeOf(atIndex(clusterOf, 2 * r + 1)) },
    ];
    for (let k = 1; k < stops.length; k++) {
      const a = atIndex(stops, k - 1);
      const b = atIndex(stops, k);
      if (a.node === b.node) continue;
      const meters = lineMeters(slice(pts, a.idx, b.idx));
      edges.push({ from: a.node, to: b.node, meters, road: r, seg: [a.idx, b.idx] });
      edges.push({ from: b.node, to: a.node, meters, road: r, seg: [b.idx, a.idx] });
    }
  }
  let connectors = 0;
  for (const br of bridges) {
    const a = nodeOf(br.a);
    const b = nodeOf(br.b);
    if (a === b) continue;
    const at = br.src ? br.src.idx : br.end === 0 ? 0 : atIndex(outRoads, br.road).pts.length - 1;
    const meters = haversineMeters(
      atIndex(lons, a),
      atIndex(lats, a),
      atIndex(lons, b),
      atIndex(lats, b),
    );
    edges.push({ from: a, to: b, meters, road: br.road, seg: [at, at], connector: true });
    edges.push({ from: b, to: a, meters, road: br.road, seg: [at, at], connector: true });
    if (!br.link) connectors++;
  }

  // ── 8. CSR by from-node.
  const nodeCount = lons.length;
  const out = new Uint32Array(nodeCount + 1);
  for (const e of edges) out[e.from + 1] = atIndex(out, e.from + 1) + 1;
  for (let v = 0; v < nodeCount; v++) out[v + 1] = atIndex(out, v + 1) + atIndex(out, v);
  const sorted = edges.slice(); // overwritten in from-node order below
  const fill = out.slice(0, nodeCount);
  for (const e of edges) {
    const slot = atIndex(fill, e.from);
    fill[e.from] = slot + 1;
    sorted[slot] = e;
  }
  let danglingEnds = 0;
  for (let e = 0; e < 2 * n; e++) {
    if (!usable[e >> 1] || ferry[e >> 1]) continue;
    const v = nodeOf(atIndex(clusterOf, e));
    if (atIndex(out, v + 1) - atIndex(out, v) === 1) danglingEnds++;
  }

  const nodes = new Float64Array(nodeCount * 2);
  for (let v = 0; v < nodeCount; v++) {
    nodes[2 * v] = atIndex(lons, v);
    nodes[2 * v + 1] = atIndex(lats, v);
  }
  return {
    nodes,
    edges: sorted,
    out,
    roads: outRoads,
    stats: {
      endpointPairs,
      endpointJoins,
      capRefusals,
      maxClusterMeters,
      crossings,
      tJunctions,
      connectors,
      componentLinks,
      danglingEnds,
    },
  };
}
