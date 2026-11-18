// simplify.ts — Douglas–Peucker over integer-µdeg points, in local metres.
// Shared by the street build (quantize.ts, 4 m) and lines.bin's two levels.
// The street worker's on-the-fly simplification (street-draw.ts) is a
// different routine on purpose: radial + DP in projected µdeg with reused
// scratch buffers, for speed per frame. Do not merge the two. Pure and
// headless.

import { cosPoly } from "./street-length.ts";

const R = 6_371_008.8;
const RAD = Math.PI / 180e6;

/** Distance from p to the segment a–b, in the plane's units. */
function segDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Douglas–Peucker over a chain's points, `meters` tolerance in local metres
 * (equirectangular at the chain's mean latitude). Keeps index 0 and the last
 * index, so a loop (start = end) and a two-point chain survive unchanged.
 */
export function douglasPeucker(pts: [number, number][], meters: number): [number, number][] {
  const n = pts.length;
  if (n <= 2) return pts.map((p) => [p[0], p[1]]);
  let latSum = 0;
  for (const p of pts) latSum += p[1];
  const c = cosPoly((latSum / n) * RAD);
  const xs = pts.map((p) => p[0] * RAD * R * c);
  const ys = pts.map((p) => p[1] * RAD * R);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const [lo, hi] = top;
    let worst = -1;
    let at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = segDistance(
        xs[i] ?? 0,
        ys[i] ?? 0,
        xs[lo] ?? 0,
        ys[lo] ?? 0,
        xs[hi] ?? 0,
        ys[hi] ?? 0,
      );
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0 && worst > meters) {
      keep[at] = 1;
      stack.push([lo, at], [at, hi]);
    }
  }
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) if (keep[i] === 1) out.push([pts[i]?.[0] ?? 0, pts[i]?.[1] ?? 0]);
  return out;
}
