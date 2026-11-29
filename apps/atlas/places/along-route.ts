// Where a point lies along a route (spec ruling 11): the route's line in a
// grid of its segments, so "within N miles of the route" and "at mile M" are
// answered without walking every segment. Distances are on a local flat
// projection per segment (cos of its latitude), good to well under 1% at the
// few-mile offsets Find asks about. Pure and headless: Find's page half and
// the places worker both use it.

import { atIndex } from "../must.ts";

export const MI = 1609.344;
const KM_PER_DEG = 111.195;
/** Grid cells per degree. */
const CELL = 4;

export interface RouteLocation {
  /** Route miles from the start to the point's nearest place on the line. */
  miles: number;
  /** Miles from the point to the line. */
  off: number;
}

export interface AlongRoute {
  /** The route's length, miles. */
  miles: number;
  locate(lon: number, lat: number, maxMiles: number): RouteLocation | null;
  /** The point `miles` along the route (clamped to its ends). */
  pointAt(miles: number): [number, number];
}

const key = (cx: number, cy: number) => cx * 100_000 + cy;

/** The route's line (lon, lat) as an AlongRoute; null for fewer than two points. */
export function alongRoute(line: readonly (readonly [number, number])[]): AlongRoute | null {
  if (line.length < 2) return null;
  const startMiles = new Float64Array(line.length);
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = atIndex(line, i - 1);
    const [bx, by] = atIndex(line, i);
    startMiles[i] = atIndex(startMiles, i - 1) + segMiles(ax, ay, bx, by);
  }
  const total = atIndex(startMiles, line.length - 1);
  // Each segment in every cell its box touches.
  const grid = new Map<number, number[]>();
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = atIndex(line, i - 1);
    const [bx, by] = atIndex(line, i);
    const x0 = Math.floor(Math.min(ax, bx) * CELL);
    const x1 = Math.floor(Math.max(ax, bx) * CELL);
    const y0 = Math.floor(Math.min(ay, by) * CELL);
    const y1 = Math.floor(Math.max(ay, by) * CELL);
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++) {
        const k = key(cx, cy);
        const list = grid.get(k);
        if (list) list.push(i);
        else grid.set(k, [i]);
      }
  }
  return {
    miles: total,
    locate(lon, lat, maxMiles) {
      const degLat = (maxMiles * MI) / 1000 / KM_PER_DEG;
      const degLon = degLat / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
      const x0 = Math.floor((lon - degLon) * CELL);
      const x1 = Math.floor((lon + degLon) * CELL);
      const y0 = Math.floor((lat - degLat) * CELL);
      const y1 = Math.floor((lat + degLat) * CELL);
      let best: RouteLocation | null = null;
      const seen = new Set<number>();
      for (let cx = x0; cx <= x1; cx++)
        for (let cy = y0; cy <= y1; cy++)
          for (const i of grid.get(key(cx, cy)) ?? []) {
            if (seen.has(i)) continue;
            seen.add(i);
            const [ax, ay] = atIndex(line, i - 1);
            const [bx, by] = atIndex(line, i);
            const { t, off } = project(ax, ay, bx, by, lon, lat);
            if (off > maxMiles || (best && off >= best.off)) continue;
            best = {
              off,
              miles: atIndex(startMiles, i - 1) + t * segMiles(ax, ay, bx, by),
            };
          }
      return best;
    },
    pointAt(miles) {
      const m = Math.max(0, Math.min(total, miles));
      let lo = 1;
      let hi = line.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (atIndex(startMiles, mid) < m) lo = mid + 1;
        else hi = mid;
      }
      const s0 = atIndex(startMiles, lo - 1);
      const len = atIndex(startMiles, lo) - s0;
      const t = len > 0 ? (m - s0) / len : 0;
      const [ax, ay] = atIndex(line, lo - 1);
      const [bx, by] = atIndex(line, lo);
      return [ax + (bx - ax) * t, ay + (by - ay) * t];
    },
  };
}

/** Miles between two points (flat at their mean latitude). */
export function segMiles(ax: number, ay: number, bx: number, by: number): number {
  const c = Math.cos((((ay + by) / 2) * Math.PI) / 180);
  return (Math.hypot((bx - ax) * c, by - ay) * KM_PER_DEG * 1000) / MI;
}

/** Where (lon, lat) falls on segment a→b: its fraction along and its offset, miles. */
function project(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): { t: number; off: number } {
  const c = Math.cos((py * Math.PI) / 180);
  const dx = (bx - ax) * c;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * c * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const ex = (ax + (bx - ax) * t - px) * c;
  const ey = ay + (by - ay) * t - py;
  return { t, off: (Math.hypot(ex, ey) * KM_PER_DEG * 1000) / MI };
}
