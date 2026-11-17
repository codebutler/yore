// Where the map meets the itinerary: which step's stretch of the route is
// under the pointer (hovering the route selects that row), and where Enter on
// a row takes the map. Pure and headless (route-hit.test.ts).
//
// Only driving rows (a path of two or more points) can be hit; point rows
// (state lines, stops, overnights, the arrival) sit on a driving row's line.
// Each step's lon/lat box is kept per plan, so a pointer move projects only
// the steps whose box is near it. The projection is monotone in lon and lat,
// so a box's two corners project to its screen box.

import { atIndex } from "./must.ts";
import type { Step } from "./itinerary.ts";

export interface StepBox {
  step: number;
  path: [number, number][];
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

/**
 * The route's line for the map: the driving rows' paths in order. A point
 * row adds nothing: it lies on a driving row's line but is listed after the
 * whole row (a state line the row crossed), so joining it in would stroke
 * back to it and on again (two straight lines across the Great Salt Lake).
 */
export function routeLine(steps: readonly Step[]): [number, number][] {
  return steps.flatMap((s) => (s.path.length > 1 ? s.path : []));
}

/** The driving steps' boxes, once per plan. */
export function stepBoxes(steps: readonly Step[]): StepBox[] {
  const out: StepBox[] = [];
  steps.forEach((s, step) => {
    if (s.path.length < 2) return;
    let [minLon, minLat] = atIndex(s.path, 0);
    let [maxLon, maxLat] = atIndex(s.path, 0);
    for (const [lon, lat] of s.path) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    out.push({ step, path: s.path, minLon, minLat, maxLon, maxLat });
  });
  return out;
}

function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** The step whose line passes nearest the screen point (x, y), within `tol`
 *  pixels; null when none does. */
export function hitStep(
  boxes: readonly StepBox[],
  project: (lon: number, lat: number) => [number, number],
  x: number,
  y: number,
  tol: number,
): number | null {
  let best: number | null = null;
  let bestD = tol;
  for (const b of boxes) {
    const [x0, y0] = project(b.minLon, b.maxLat);
    const [x1, y1] = project(b.maxLon, b.minLat);
    if (
      x < Math.min(x0, x1) - tol ||
      x > Math.max(x0, x1) + tol ||
      y < Math.min(y0, y1) - tol ||
      y > Math.max(y0, y1) + tol
    )
      continue;
    let [ax, ay] = project(atIndex(b.path, 0)[0], atIndex(b.path, 0)[1]);
    for (let k = 1; k < b.path.length; k++) {
      const [bx, by] = project(atIndex(b.path, k)[0], atIndex(b.path, k)[1]);
      const d = segmentDistance(x, y, ax, ay, bx, by);
      if (d <= bestD) {
        bestD = d;
        best = b.step;
      }
      ax = bx;
      ay = by;
    }
  }
  return best;
}

/** The least lon/lat span a zoom target's extent is given, degrees a side. */
const MIN_SPAN = 0.1;

/** Where Enter on a row takes the map: a driving row's line, its box padded
 *  to at least MIN_SPAN a side; a point row's point. Null for no path. */
export function stepTarget(
  s: Step,
): { lon: number; lat: number; extent?: [number, number, number, number] } | null {
  if (!s.path.length) return null;
  const [box] = stepBoxes([s]);
  if (!box) return { lon: atIndex(s.path, 0)[0], lat: atIndex(s.path, 0)[1] };
  const lon = (box.minLon + box.maxLon) / 2;
  const lat = (box.minLat + box.maxLat) / 2;
  const w = Math.max(MIN_SPAN, box.maxLon - box.minLon) / 2;
  const h = Math.max(MIN_SPAN, box.maxLat - box.minLat) / 2;
  return { lon, lat, extent: [lon - w, lat - h, lon + w, lat + h] };
}
