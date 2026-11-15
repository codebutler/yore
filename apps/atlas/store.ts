// store.ts — Atlas's pure, headless-testable logic plus the reactive
// UI-facing state the toolbar/search/statusbar chrome (view.ts) binds to.
//
// The map ENGINE — canvas drawing, pan/zoom pointer handling, tiled-data
// streaming, pushpin persistence — is DOM-owning machinery that lives in
// map-canvas.ts (the one DOM-owning module the no-DOM toolkit gate can't
// reach — canvas + third-party tile decoding aren't expressible through the
// toolkit). This file holds everything that IS portable: the pure
// projection/distance math and the highway-routing graph search (Dijkstra)
// map-canvas.ts's renderer uses (bun-tested below), and the plain signals
// map-canvas.ts writes into so view.ts's widgets can react to mode/message/
// coords/edition/search-suggestion changes without reaching into the
// engine's internals.

import { signal, type Signal } from "../../sdk/gui/toolkit.ts";

// Equirectangular projection: scale longitude by cos(midlat) so the lower-48
// keeps roughly true proportions. World units are degrees; y points down.
const PROJECTION_K = Math.cos((38 * Math.PI) / 180);
export function worldX(lon: number): number {
  return lon * PROJECTION_K;
}
export function worldY(lat: number): number {
  return -lat;
}

const EARTH_MI = 3958.8;
/** Great-circle distance in miles between two lon/lat points. */
export function haversine(aLon: number, aLat: number, bLon: number, bLat: number): number {
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLon = (bLon - aLon) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLon / 2) ** 2;
  return EARTH_MI * 2 * Math.asin(Math.min(1, Math.sqrt(s)));
}

// ── Highway routing graph (Dijkstra) ──────────────────────────────────────
// Pure graph-search logic the map engine's "route" mode drives: build a
// junction graph from the loaded road network, snap a click to the nearest
// node, and shortest-path between two nodes. No DOM, no canvas — the engine
// (map-canvas.ts) only supplies the road list and reads the result back.

export interface RoadFeature {
  pts: [number, number, ...number[]][];
  cls?: unknown;
}

export interface GraphNode {
  lon: number;
  lat: number;
  edges: { to: string; w: number }[];
}

export interface RoadGraph {
  nodes: Map<string, GraphNode>;
}

export interface RouteResult {
  coords: [number, number][];
  miles: number;
}

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${index} is out of range`);
  return value;
}

function coordinate(point: readonly [number, number, ...number[]], index: 0 | 1): number {
  const value = point[index];
  if (value === undefined) throw new RangeError(`Road coordinate ${index} is missing`);
  return value;
}

function priorityDistance(entry: readonly [number, string]): number {
  const distance = entry[0];
  if (distance === undefined) throw new RangeError("Priority queue entry has no distance");
  return distance;
}

/** Merge road vertices that round to the same ~1km cell into shared nodes so
 *  separate road features that meet at a junction connect in the graph. */
export function buildRoadGraph(roads: ReadonlyArray<RoadFeature>): RoadGraph {
  const key = (lon: number, lat: number) => `${lon.toFixed(2)},${lat.toFixed(2)}`;
  const nodes = new Map<string, GraphNode>();
  const nodeOf = (lon: number, lat: number) => {
    const k = key(lon, lat);
    let n = nodes.get(k);
    if (!n) {
      n = { lon, lat, edges: [] };
      nodes.set(k, n);
    }
    return k;
  };
  for (const r of roads) {
    const pts = r.pts;
    for (let i = 1; i < pts.length; i++) {
      const previous = requiredAt(pts, i - 1, "Previous road point");
      const current = requiredAt(pts, i, "Current road point");
      const ak = nodeOf(coordinate(previous, 0), coordinate(previous, 1));
      const bk = nodeOf(coordinate(current, 0), coordinate(current, 1));
      if (ak === bk) continue;
      const a = nodes.get(ak);
      const b = nodes.get(bk);
      if (!a || !b) throw new Error("Road graph node disappeared during construction");
      const w = haversine(a.lon, a.lat, b.lon, b.lat);
      a.edges.push({ to: bk, w });
      b.edges.push({ to: ak, w });
    }
  }
  return { nodes };
}

/** Closest graph node (by squared lon/lat distance) to a lon/lat point. */
export function nearestGraphNode(graph: RoadGraph, lon: number, lat: number): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  for (const [k, n] of graph.nodes) {
    const d = (n.lon - lon) ** 2 + (n.lat - lat) ** 2;
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  return best;
}

/** Shortest path between two graph nodes (simple lazy-deletion Dijkstra). */
export function findRoute(graph: RoadGraph, startKey: string, goalKey: string): RouteResult | null {
  const dist = new Map<string, number>();
  const prev = new Map<string, string>();
  dist.set(startKey, 0);
  const pq: [number, string][] = [[0, startKey]];
  const visited = new Set<string>();
  while (pq.length) {
    let mi = 0;
    for (let i = 1; i < pq.length; i++) {
      const candidate = requiredAt(pq, i, "Priority queue candidate");
      const minimum = requiredAt(pq, mi, "Priority queue minimum");
      if (priorityDistance(candidate) < priorityDistance(minimum)) mi = i;
    }
    const [d, k] = requiredAt(pq.splice(mi, 1), 0, "Priority queue result");
    if (visited.has(k)) continue;
    visited.add(k);
    if (k === goalKey) break;
    const node = graph.nodes.get(k);
    if (!node) continue;
    for (const e of node.edges) {
      if (visited.has(e.to)) continue;
      const nd = d + e.w;
      if (nd < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nd);
        prev.set(e.to, k);
        pq.push([nd, e.to]);
      }
    }
  }
  const miles = dist.get(goalKey);
  if (miles === undefined) return null;
  const coords: [number, number][] = [];
  let cur: string | undefined = goalKey;
  while (cur) {
    const n = graph.nodes.get(cur);
    if (!n) break;
    coords.push([n.lon, n.lat]);
    cur = prev.get(cur);
  }
  coords.reverse();
  return { coords, miles };
}

export type AtlasMode = "pan" | "pin" | "route";

export interface CitySuggestion {
  name: string;
  state?: string;
  lon: number;
  lat: number;
  pop: number;
}

/** Rank city-search matches: substring match on name, biggest population
 *  first, capped to a short list — the toolbar suggestion dropdown's shape. */
export function matchCities(
  cities: ReadonlyArray<CitySuggestion>,
  query: string,
  limit = 8,
): CitySuggestion[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return cities
    .filter((c) => c.name.toLowerCase().includes(q))
    .sort((a, b) => b.pop - a.pop)
    .slice(0, limit);
}

/** Best single match for Enter-to-jump (same ranking as matchCities, top-1). */
export function bestCityMatch(
  cities: ReadonlyArray<CitySuggestion>,
  query: string,
): CitySuggestion | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const hits = cities.filter((c) => c.name.toLowerCase().includes(q)).sort((a, b) => b.pop - a.pop);
  return hits[0] || null;
}

// ── Reactive UI-facing state ──────────────────────────────────────────────
// map-canvas.ts (the canvas engine) writes into these; view.ts (the chrome)
// reads/binds them. Kept as plain data here so the shape is independent of
// any widget.
export interface AtlasState {
  mode: Signal<AtlasMode>;
  message: Signal<string>;
  coords: Signal<string>;
  editionActive: Signal<boolean>;
  query: Signal<string>;
  suggestions: Signal<CitySuggestion[]>;
}

export function createAtlasState(): AtlasState {
  return {
    mode: signal<AtlasMode>("pan"),
    message: signal(""),
    coords: signal(""),
    editionActive: signal(false),
    query: signal(""),
    suggestions: signal<CitySuggestion[]>([]),
  };
}
