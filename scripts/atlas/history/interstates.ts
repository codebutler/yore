// Interstates by year: PR-511's segments (a state, a route, a start milepost
// and a length; pr511.ts) placed on NHPN v1995's lines (nhpn.ts) by milepost.
//
// For each state and route: the NHPN links signed `I<route>` are chained by
// shared endpoints (rounded to 1e-6°); each connected piece becomes its
// longest simple path; the pieces are oriented and ordered south→north (odd
// route numbers) or west→east (even), the way the mileposts run (checked on CT
// I-95, I-84 and I-91). The path's miles are the pieces' ellipsoidal lengths
// plus the straight gaps between them. When those miles and routelog's
// differ by more than MILEAGE_TOLERANCE, or a piece closes on itself (a ring,
// with no verifiable milepost origin), the route is not placed at all (it is
// listed, never stretched). Otherwise each segment's miles, scaled by
// pathMiles / logMiles, cut a sub-line from the path. A cut that spans a gap
// between pieces gives one feature per piece it touches: nothing is drawn
// where NHPN has no line. Pure and headless.

import { NEVER, type HistoryFeature } from "../../../apps/atlas/history/format.ts";
import type { NhpnLink } from "./nhpn.ts";
import type { Pr511Segment, RouteLog } from "./pr511.ts";

export type Unplaced = {
  segment: Pr511Segment;
  reason: "route code" | "no geometry" | "ring" | "mileage" | "past end";
};
export interface InterstateResult {
  features: HistoryFeature[];
  unplaced: Unplaced[];
  routes: { state: number; route: string; pathMiles: number; logMiles: number; placed: boolean }[];
}
export const MILEAGE_TOLERANCE = 0.05;
/** How far a scaled segment end may run past the path's end (rounding of hundredths). */
export const END_SLACK_MILES = 0.05;
/**
 * A piece whose two ends lie within this many miles of each other (and within
 * RING_SHARE of its length) is a ring: a beltway has no verifiable milepost
 * origin, so its route is left unplaced rather than drawn at the wrong place.
 */
export const RING_MILES = 1;
export const RING_SHARE = 0.05;

/**
 * True when one of the path's pieces closes on itself (a beltway): its ends
 * are joined by a link the path left out, or lie within the tolerance.
 */
export function isRing(path: RoutePath): boolean {
  return path.pieces.some(({ line, at, closed }) => {
    if (closed) return true;
    const len = (at[at.length - 1] as number) - (at[0] as number);
    const gap = ellipsoidMiles(line[0] as Pt, line[line.length - 1] as Pt);
    return len > 0 && gap <= RING_MILES && gap <= RING_SHARE * len;
  });
}
/** A longest-path search that would take more steps than this throws (it never guesses). */
const SEARCH_BUDGET = 5_000_000;

type Pt = [number, number];

// GRS 1980 (NAD83).
const A = 6378137;
const F = 1 / 298.257222101;
const E2 = F * (2 - F);
const METRES_PER_MILE = 1609.344;
const RAD = Math.PI / 180;

/** Miles between two lon/lat points on the ellipsoid (local radii; exact to ~1e-4 over tens of km). */
export function ellipsoidMiles(a: Pt, b: Pt): number {
  const phi = ((a[1] + b[1]) / 2) * RAD;
  const s = Math.sin(phi);
  const w = 1 - E2 * s * s;
  const m = (A * (1 - E2)) / (w * Math.sqrt(w));
  const n = A / Math.sqrt(w);
  const dy = (b[1] - a[1]) * RAD * m;
  const dx = (b[0] - a[0]) * RAD * n * Math.cos(phi);
  return Math.hypot(dx, dy) / METRES_PER_MILE;
}

function lineMiles(line: readonly Pt[]): number {
  let d = 0;
  for (let i = 1; i < line.length; i++) d += ellipsoidMiles(line[i - 1] as Pt, line[i] as Pt);
  return d;
}

const key = (p: Pt): string =>
  `${String(Math.round(p[0] * 1e6))},${String(Math.round(p[1] * 1e6))}`;

interface Edge {
  a: string;
  b: string;
  line: Pt[];
  miles: number;
}

/** The longest simple path (by miles) through one connected piece, as one line. */
function longestPath(edges: readonly Edge[], what: string): { line: Pt[]; closed: boolean } {
  const adj = new Map<string, number[]>();
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i] as Edge;
    for (const n of [e.a, e.b]) {
      const l = adj.get(n);
      if (l) l.push(i);
      else adj.set(n, [i]);
    }
  }
  // A tree's longest path runs leaf to leaf; with a cycle any node may end it.
  const cyclic = edges.length >= adj.size;
  const starts = [...adj.keys()].filter((n) => cyclic || (adj.get(n) as number[]).length === 1);
  let best: { miles: number; start: string; path: number[] } = {
    miles: -1,
    start: "",
    path: [],
  };
  let steps = 0;
  const onPath = new Set<string>();
  const path: number[] = [];
  const walk = (node: string, miles: number, start: string): void => {
    if (++steps > SEARCH_BUDGET)
      throw new Error(`interstates: ${what} is too tangled for the longest-path search`);
    if (miles > best.miles) best = { miles, start, path: [...path] };
    onPath.add(node);
    for (const ei of adj.get(node) as number[]) {
      const e = edges[ei] as Edge;
      const next = e.a === node ? e.b : e.a;
      if (onPath.has(next)) continue;
      path.push(ei);
      walk(next, miles + e.miles, start);
      path.pop();
    }
    onPath.delete(node);
  };
  for (const s of starts) walk(s, 0, s);

  const out: Pt[] = [];
  let at = best.start;
  for (const ei of best.path) {
    const e = edges[ei] as Edge;
    const pts = e.a === at ? e.line : [...e.line].reverse();
    for (const p of pts) {
      const q = out[out.length - 1];
      if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(p);
    }
    at = e.a === at ? e.b : e.a;
  }
  // Closed: a link the path left out joins its two ends (a ring minus one link).
  const used = new Set(best.path);
  const closed = edges.some(
    (e, i) =>
      !used.has(i) && ((e.a === best.start && e.b === at) || (e.b === best.start && e.a === at)),
  );
  return { line: out, closed };
}

interface Piece {
  line: Pt[];
  /** Cumulative miles at each point, from the path's start (gaps included). */
  at: number[];
  /** A link left off the longest path joins its two ends. */
  closed: boolean;
}
interface RoutePath {
  pieces: Piece[];
  miles: number;
}

/** The route's path: pieces chained, oriented and ordered the way its mileposts run. */
export function routePath(links: readonly NhpnLink[], route: string, what: string): RoutePath {
  const edges: Edge[] = [];
  for (const l of links) {
    if (l.line.length < 2) continue;
    const line = l.line;
    edges.push({
      a: key(line[0] as Pt),
      b: key(line[line.length - 1] as Pt),
      line,
      miles: lineMiles(line),
    });
  }
  // Connected pieces (union-find over endpoint keys).
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r) as string;
    let y = x;
    while (y !== r) {
      const n = parent.get(y) as string;
      parent.set(y, r);
      y = n;
    }
    return r;
  };
  for (const e of edges) {
    if (!parent.has(e.a)) parent.set(e.a, e.a);
    if (!parent.has(e.b)) parent.set(e.b, e.b);
    const ra = find(e.a);
    const rb = find(e.b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map<string, Edge[]>();
  for (const e of edges) {
    const r = find(e.a);
    const g = groups.get(r);
    if (g) g.push(e);
    else groups.set(r, [e]);
  }

  const even = Number(/^\d+/.exec(route)?.[0] ?? "1") % 2 === 0;
  const axis = even ? 0 : 1; // west→east by longitude, south→north by latitude
  const lines = [...groups.values()].map((g, i) => {
    const { line, closed } = longestPath(g, `${what} piece ${String(i + 1)}`);
    const first = line[0] as Pt;
    const last = line[line.length - 1] as Pt;
    return { line: first[axis] <= last[axis] ? line : [...line].reverse(), closed };
  });
  lines.sort((p, q) => (p.line[0] as Pt)[axis] - (q.line[0] as Pt)[axis]);

  const pieces: Piece[] = [];
  let miles = 0;
  let prev: Pt | null = null;
  for (const { line, closed } of lines) {
    if (prev) miles += ellipsoidMiles(prev, line[0] as Pt);
    const at = [miles];
    for (let i = 1; i < line.length; i++) {
      miles += ellipsoidMiles(line[i - 1] as Pt, line[i] as Pt);
      at.push(miles);
    }
    pieces.push({ line, at, closed });
    prev = line[line.length - 1] as Pt;
  }
  return { pieces, miles };
}

function lerp(p: Pt, q: Pt, t: number): Pt {
  return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
}

/** The sub-lines of the path between miles `from` and `to`, one per piece touched, in µdeg. */
export function cutPath(path: RoutePath, from: number, to: number): [number, number][][] {
  const out: [number, number][][] = [];
  for (const { line, at } of path.pieces) {
    const lo = Math.max(from, at[0] as number);
    const hi = Math.min(to, at[at.length - 1] as number);
    if (!(hi > lo)) continue;
    const pts: Pt[] = [];
    for (let i = 1; i < line.length; i++) {
      const a0 = at[i - 1] as number;
      const a1 = at[i] as number;
      if (a1 < lo || a0 > hi) continue;
      const p = line[i - 1] as Pt;
      const q = line[i] as Pt;
      const span = a1 - a0;
      const t0 = span > 0 ? Math.max(0, (lo - a0) / span) : 0;
      const t1 = span > 0 ? Math.min(1, (hi - a0) / span) : 1;
      if (!pts.length) pts.push(lerp(p, q, t0));
      pts.push(lerp(p, q, t1));
    }
    const micro: [number, number][] = [];
    for (const p of pts) {
      const m: [number, number] = [Math.round(p[0] * 1e6), Math.round(p[1] * 1e6)];
      const last = micro[micro.length - 1];
      if (!last || last[0] !== m[0] || last[1] !== m[1]) micro.push(m);
    }
    if (micro.length >= 2) out.push(micro);
  }
  return out;
}

const routeKey = (state: number, route: string): string => `${String(state)}/${route}`;

export function matchInterstates(
  links: readonly NhpnLink[],
  segments: readonly Pr511Segment[],
  log: readonly RouteLog[],
): InterstateResult {
  const logMiles = new Map<string, number>();
  for (const r of log) logMiles.set(routeKey(r.state, r.route), r.miles);

  const linksBy = new Map<string, NhpnLink[]>();
  for (const l of links)
    for (const s of new Set(l.signs)) {
      if (!/^I\d+[EW]?$/.test(s)) continue;
      const k = routeKey(l.state, s.slice(1));
      const g = linksBy.get(k);
      if (g) g.push(l);
      else linksBy.set(k, [l]);
    }

  const features: HistoryFeature[] = [];
  const unplaced: Unplaced[] = [];
  const routes: InterstateResult["routes"] = [];

  // Segments grouped by route, in first-seen order; a route code PR-511 could
  // not read is unplaced on its own.
  const segsBy = new Map<string, { state: number; route: string; segs: Pr511Segment[] }>();
  for (const s of segments) {
    if (!/^\d+[EW]?$/.test(s.route) || s.state <= 0) {
      unplaced.push({ segment: s, reason: "route code" });
      continue;
    }
    const k = routeKey(s.state, s.route);
    const g = segsBy.get(k);
    if (g) g.segs.push(s);
    else segsBy.set(k, { state: s.state, route: s.route, segs: [s] });
  }

  for (const [k, { state, route, segs }] of segsBy) {
    const lm = logMiles.get(k) ?? 0;
    const ls = linksBy.get(k);
    if (!ls) {
      routes.push({ state, route, pathMiles: 0, logMiles: lm, placed: false });
      for (const s of segs) unplaced.push({ segment: s, reason: "no geometry" });
      continue;
    }
    const path = routePath(ls, route, `state ${String(state)} I-${route}`);
    if (isRing(path)) {
      routes.push({ state, route, pathMiles: path.miles, logMiles: lm, placed: false });
      for (const s of segs) unplaced.push({ segment: s, reason: "ring" });
      continue;
    }
    const ok = lm > 0 && Math.abs(path.miles / lm - 1) <= MILEAGE_TOLERANCE;
    routes.push({ state, route, pathMiles: path.miles, logMiles: lm, placed: ok });
    if (!ok) {
      for (const s of segs) unplaced.push({ segment: s, reason: "mileage" });
      continue;
    }
    const scale = path.miles / lm;
    for (const s of segs) {
      const from = (s.startHundredths / 100) * scale;
      const to = ((s.startHundredths + s.lengthHundredths) / 100) * scale;
      if (from < 0 || to > path.miles + END_SLACK_MILES || from >= path.miles) {
        unplaced.push({ segment: s, reason: "past end" });
        continue;
      }
      const lines = cutPath(path, from, Math.min(to, path.miles));
      // Zero length, or wholly inside a gap between NHPN pieces: no line to draw.
      if (!lines.length) unplaced.push({ segment: s, reason: "no geometry" });
      for (const line of lines)
        features.push({
          layer: "interstate",
          from: s.open ?? NEVER,
          until: null,
          building: s.building,
          line,
        });
    }
  }
  return { features, unplaced, routes };
}
