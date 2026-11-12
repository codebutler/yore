// Atlas's routable road network: the built-in map's Natural Earth roads made
// into a graph by the junction rule (spec § "Connectivity on the Natural Earth
// editions"). Natural Earth lines are only partly noded, interstates cross
// other highways mid-line and there are no ramps, so:
//
// - endpoints within `joinMeters` of each other are one node;
// - an endpoint within `joinMeters` of another road's interior is a
//   T-junction — that road is split there — unless the other road is limited
//   access (Interstate or expressway), which joins only at its endpoints;
// - a mid-line crossing is never a junction.
//
// Pure and headless (bun-tested); it runs in the routing worker.

export type RouteKind = "I" | "US" | "S" | "O" | "F";

export interface NetRoad {
  pts: [number, number][];
  name: string;
  type: string;
  lvl: RouteKind;
  toll: boolean;
  expressway: boolean;
  alt?: string;
}

/**
 * One directed edge. `seg` is the index range of `Network.roads[road].pts` it
 * follows, `seg[0]` at the `from` end (the reverse edge has the pair swapped).
 * The network's roads are copies whose `pts` carry each T-junction's split
 * point, so every edge starts and ends on a vertex.
 */
export interface Edge {
  from: number;
  to: number;
  meters: number;
  road: number;
  seg: [number, number];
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
  /** Endpoints joined into another road's interior. */
  tJunctions: number;
  /** Endpoints within joinMeters of a limited-access road's interior (not joined). */
  tRefusedLimited: number;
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

const R_M = 6_371_008.8;
const RAD = Math.PI / 180;
const M_PER_DEG = R_M * RAD;

/** Great-circle distance in metres. */
export function haversineMeters(aLon: number, aLat: number, bLon: number, bLat: number): number {
  const dLat = (bLat - aLat) * RAD;
  const dLon = (bLon - aLon) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** A road that only meets others at its endpoints. */
export function limitedAccess(r: NetRoad): boolean {
  return r.lvl === "I" || r.expressway;
}

/** The vertices from index `a` to `b` (either direction). */
function slice(pts: [number, number][], a: number, b: number): [number, number][] {
  const out: [number, number][] = [];
  if (a <= b) for (let k = a; k <= b; k++) out.push(pts[k]!);
  else for (let k = a; k >= b; k--) out.push(pts[k]!);
  return out;
}

/** An edge's line, from its `from` node to its `to` node. */
export function edgeGeometry(net: Network, e: Edge): [number, number][] {
  const line = slice(net.roads[e.road]!.pts, e.seg[0], e.seg[1]);
  line[0] = [net.nodes[e.from * 2]!, net.nodes[e.from * 2 + 1]!];
  line[line.length - 1] = [net.nodes[e.to * 2]!, net.nodes[e.to * 2 + 1]!];
  return line;
}

function lineMeters(line: [number, number][]): number {
  let m = 0;
  for (let k = 1; k < line.length; k++) {
    const p = line[k - 1]!;
    const q = line[k]!;
    m += haversineMeters(p[0], p[1], q[0], q[1]);
  }
  return m;
}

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
    return (cx + 1_048_576) * 2_097_152 + (cy + 1_048_576);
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
  /** Values in the 3×3 cells around a point. */
  near(lon: number, lat: number, fn: (v: T) => void): void {
    const x = this.cx(lon);
    const y = this.cy(lat);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const list = this.cells.get(this.key(x + dx, y + dy));
        if (list) for (const v of list) fn(v);
      }
  }
}

interface Split {
  road: number;
  pos: number;
  lon: number;
  lat: number;
  /** Endpoint ids (road * 2 + end) joined here. */
  ends: number[];
}

/**
 * Build the network. Each road's two endpoints become nodes (merged with
 * nearby endpoints), T-junctions split roads at the projected point, and
 * every piece between nodes is an edge in both directions.
 */
export function buildNetwork(roads: NetRoad[], opts: { joinMeters: number }): Network {
  const join = opts.joinMeters;
  const cap = 2 * join;
  const n = roads.length;
  const usable = roads.map((r) => r.pts.length >= 2);
  let maxAbsLat = 0;
  for (let r = 0; r < n; r++)
    if (usable[r]) for (const p of roads[r]!.pts) maxAbsLat = Math.max(maxAbsLat, Math.abs(p[1]));

  const endLon = new Float64Array(2 * n);
  const endLat = new Float64Array(2 * n);
  for (let r = 0; r < n; r++) {
    if (!usable[r]) continue;
    const pts = roads[r]!.pts;
    endLon[2 * r] = pts[0]![0];
    endLat[2 * r] = pts[0]![1];
    endLon[2 * r + 1] = pts[pts.length - 1]![0];
    endLat[2 * r + 1] = pts[pts.length - 1]![1];
  }

  // ── 1. Endpoint nodes: merge nearest pairs first, never wider than 2 × join.
  const endGrid = new Grid<number>(join, maxAbsLat);
  for (let e = 0; e < 2 * n; e++)
    if (usable[e >> 1]) endGrid.add(endGrid.cx(endLon[e]!), endGrid.cy(endLat[e]!), e);
  const pairs: { a: number; b: number; d: number }[] = [];
  for (let a = 0; a < 2 * n; a++) {
    if (!usable[a >> 1]) continue;
    endGrid.near(endLon[a]!, endLat[a]!, (b) => {
      if (b <= a) return;
      const d = haversineMeters(endLon[a]!, endLat[a]!, endLon[b]!, endLat[b]!);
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
    const ca = clusterOf[a]!;
    const cb = clusterOf[b]!;
    if (ca === cb) continue;
    const ma = members[ca]!;
    const mb = members[cb]!;
    let wide = false;
    for (const x of ma) {
      for (const y of mb)
        if (haversineMeters(endLon[x]!, endLat[x]!, endLon[y]!, endLat[y]!) > cap) {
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
    for (const x of members[drop]!) {
      members[keep]!.push(x);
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
          haversineMeters(endLon[m[i]!]!, endLat[m[i]!]!, endLon[m[j]!]!, endLat[m[j]!]!),
        );

  // ── 2. T-junctions: each endpoint against the interiors of other roads.
  const segCell = Math.max(join, 2000);
  const segGrid = new Grid<number>(segCell, maxAbsLat);
  const segRoad: number[] = [];
  const segIdx: number[] = [];
  for (let r = 0; r < n; r++) {
    if (!usable[r] || limitedAccess(roads[r]!)) continue;
    const pts = roads[r]!.pts;
    for (let i = 0; i + 1 < pts.length; i++) {
      const id = segRoad.length;
      segRoad.push(r);
      segIdx.push(i);
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const x0 = segGrid.cx(Math.min(a[0], b[0]));
      const x1 = segGrid.cx(Math.max(a[0], b[0]));
      const y0 = segGrid.cy(Math.min(a[1], b[1]));
      const y1 = segGrid.cy(Math.max(a[1], b[1]));
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) segGrid.add(x, y, id);
    }
  }
  // Endpoints near a limited-access interior are counted, not joined.
  const limGrid = new Grid<number>(segCell, maxAbsLat);
  const limRoad: number[] = [];
  const limIdx: number[] = [];
  for (let r = 0; r < n; r++) {
    if (!usable[r] || !limitedAccess(roads[r]!)) continue;
    const pts = roads[r]!.pts;
    for (let i = 0; i + 1 < pts.length; i++) {
      const id = limRoad.length;
      limRoad.push(r);
      limIdx.push(i);
      const a = pts[i]!;
      const b = pts[i + 1]!;
      for (let x = limGrid.cx(Math.min(a[0], b[0])); x <= limGrid.cx(Math.max(a[0], b[0])); x++)
        for (let y = limGrid.cy(Math.min(a[1], b[1])); y <= limGrid.cy(Math.max(a[1], b[1])); y++)
          limGrid.add(x, y, id);
    }
  }

  /** The nearest interior projection of endpoint e onto a segment set, or null. */
  function nearestInterior(
    grid: Grid<number>,
    sRoad: number[],
    sIdx: number[],
    e: number,
  ): { road: number; pos: number; lon: number; lat: number; d: number } | null {
    const lon = endLon[e]!;
    const lat = endLat[e]!;
    const kx = M_PER_DEG * Math.cos(lat * RAD);
    let best: { road: number; pos: number; lon: number; lat: number; d: number } | null = null;
    const seen = new Set<number>();
    grid.near(lon, lat, (s) => {
      if (seen.has(s)) return;
      seen.add(s);
      const r = sRoad[s]!;
      if (r === e >> 1) return;
      // Already meets that road at one of its ends.
      const ce = clusterOf[e]!;
      if (clusterOf[2 * r] === ce || clusterOf[2 * r + 1] === ce) return;
      const pts = roads[r]!.pts;
      const i = sIdx[s]!;
      const a = pts[i]!;
      const b = pts[i + 1]!;
      // Local metres around the endpoint.
      const ax = (a[0] - lon) * kx;
      const ay = (a[1] - lat) * M_PER_DEG;
      const bx = (b[0] - lon) * kx;
      const by = (b[1] - lat) * M_PER_DEG;
      const vx = bx - ax;
      const vy = by - ay;
      const len2 = vx * vx + vy * vy;
      if (len2 === 0) return;
      const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / len2));
      const px = ax + vx * t;
      const py = ay + vy * t;
      const d = Math.hypot(px, py);
      if (d > join || (best && d >= best.d)) return;
      const plon = lon + px / kx;
      const plat = lat + py / M_PER_DEG;
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      if (haversineMeters(plon, plat, first[0], first[1]) <= join) return;
      if (haversineMeters(plon, plat, last[0], last[1]) <= join) return;
      best = { road: r, pos: i + t, lon: plon, lat: plat, d };
    });
    return best;
  }

  const splitsByRoad = new Map<number, Split[]>();
  let tJunctions = 0;
  let tRefusedLimited = 0;
  for (let e = 0; e < 2 * n; e++) {
    if (!usable[e >> 1]) continue;
    const hit = nearestInterior(segGrid, segRoad, segIdx, e);
    if (!hit) {
      if (nearestInterior(limGrid, limRoad, limIdx, e)) tRefusedLimited++;
      continue;
    }
    tJunctions++;
    const list = splitsByRoad.get(hit.road) ?? [];
    list.push({ road: hit.road, pos: hit.pos, lon: hit.lon, lat: hit.lat, ends: [e] });
    splitsByRoad.set(hit.road, list);
  }
  // Splits on one road closer than joinMeters are one node.
  const splits: Split[] = [];
  for (const list of splitsByRoad.values()) {
    list.sort((a, b) => a.pos - b.pos);
    let cur: Split | null = null;
    for (const s of list) {
      if (cur && haversineMeters(cur.lon, cur.lat, s.lon, s.lat) <= join) cur.ends.push(...s.ends);
      else {
        cur = s;
        splits.push(s);
      }
    }
  }

  // ── 3. Nodes: endpoint clusters, unioned with the splits they T-join.
  const parent: number[] = [];
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  const C = members.length;
  for (let i = 0; i < C + splits.length; i++) parent.push(i);
  const splitItem = (k: number) => C + k;
  splits.forEach((s, k) => {
    for (const e of s.ends) {
      const a = find(clusterOf[e]!);
      const b = find(splitItem(k));
      if (a !== b) parent[a] = b;
    }
  });
  // Positions: a split's point when the node has one (the road it splits runs
  // there), else the mean of its endpoints.
  const nodeOfItem = new Int32Array(C + splits.length).fill(-1);
  const lons: number[] = [];
  const lats: number[] = [];
  const sum = new Map<number, { lon: number; lat: number; n: number; fixed: boolean }>();
  for (let c = 0; c < C; c++) {
    if (members[c]!.length === 0) continue;
    const root = find(c);
    const acc = sum.get(root) ?? { lon: 0, lat: 0, n: 0, fixed: false };
    for (const e of members[c]!) {
      acc.lon += endLon[e]!;
      acc.lat += endLat[e]!;
      acc.n++;
    }
    sum.set(root, acc);
  }
  splits.forEach((s, k) => {
    const root = find(splitItem(k));
    const acc = sum.get(root);
    if (!acc || !acc.fixed) sum.set(root, { lon: s.lon, lat: s.lat, n: 1, fixed: true });
  });
  const nodeOfRoot = new Map<number, number>();
  for (const [root, acc] of sum) {
    nodeOfRoot.set(root, lons.length);
    lons.push(acc.lon / acc.n);
    lats.push(acc.lat / acc.n);
  }
  for (let i = 0; i < C + splits.length; i++) {
    const node = nodeOfRoot.get(find(i));
    if (node !== undefined) nodeOfItem[i] = node;
  }

  // ── 4. Edges: each road cut at its splits, both directions.
  const edges: Edge[] = [];
  const splitNodesByRoad = new Map<
    number,
    { pos: number; lon: number; lat: number; node: number; idx: number }[]
  >();
  splits.forEach((s, k) => {
    const list = splitNodesByRoad.get(s.road) ?? [];
    list.push({ pos: s.pos, lon: s.lon, lat: s.lat, node: nodeOfItem[splitItem(k)]!, idx: -1 });
    splitNodesByRoad.set(s.road, list);
  });
  const outRoads: NetRoad[] = roads.map((road, r) => {
    const cuts = (splitNodesByRoad.get(r) ?? []).sort((a, b) => a.pos - b.pos);
    if (!usable[r] || cuts.length === 0) return road;
    // Copy the line with each split point inserted as a vertex.
    const pts: [number, number][] = [];
    let c = 0;
    for (let i = 0; i < road.pts.length; i++) {
      pts.push(road.pts[i]!);
      while (c < cuts.length && cuts[c]!.pos < i + 1) {
        const cut = cuts[c++]!;
        const t = cut.pos - i;
        if (t === 0) cut.idx = pts.length - 1;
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
    const pts = outRoads[r]!.pts;
    const stops = [
      { idx: 0, node: nodeOfItem[clusterOf[2 * r]!]! },
      ...(splitNodesByRoad.get(r) ?? []).map((c) => ({ idx: c.idx, node: c.node })),
      { idx: pts.length - 1, node: nodeOfItem[clusterOf[2 * r + 1]!]! },
    ];
    for (let k = 1; k < stops.length; k++) {
      const a = stops[k - 1]!;
      const b = stops[k]!;
      if (a.node === b.node) continue;
      const meters = lineMeters(slice(pts, a.idx, b.idx));
      edges.push({ from: a.node, to: b.node, meters, road: r, seg: [a.idx, b.idx] });
      edges.push({ from: b.node, to: a.node, meters, road: r, seg: [b.idx, a.idx] });
    }
  }

  // ── 5. CSR by from-node.
  const nodeCount = lons.length;
  const out = new Uint32Array(nodeCount + 1);
  for (const e of edges) out[e.from + 1]!++;
  for (let v = 0; v < nodeCount; v++) out[v + 1]! += out[v]!;
  const sorted = edges.slice(); // overwritten in from-node order below
  const fill = out.slice(0, nodeCount);
  for (const e of edges) sorted[fill[e.from]!++] = e;

  const nodes = new Float64Array(nodeCount * 2);
  for (let v = 0; v < nodeCount; v++) {
    nodes[2 * v] = lons[v]!;
    nodes[2 * v + 1] = lats[v]!;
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
      tJunctions,
      tRefusedLimited,
    },
  };
}
