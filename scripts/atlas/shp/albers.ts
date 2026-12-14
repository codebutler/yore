/**
 * Albers equal-area conic, ellipsoidal: Snyder, Map Projections - A Working
 * Manual (USGS PP 1395), equations 14-3 to 14-21, 3-12 and the iteration 3-16.
 */
import type { AlbersCrs, Crs } from "./prj.ts";
import { tmercInverse } from "./tmerc.ts";

export interface AlbersParams {
  a: number;
  e2: number;
  lon0: number;
  lat0: number;
  lat1: number;
  lat2: number;
  x0: number;
  y0: number;
}

const RAD = Math.PI / 180;
const MAX_ITER = 15;
const TOL = 1e-12;

export function albersParams(c: AlbersCrs): AlbersParams {
  const f = 1 / c.invF;
  return {
    a: c.a,
    e2: 2 * f - f * f,
    lon0: c.lon0,
    lat0: c.lat0,
    lat1: c.lat1,
    lat2: c.lat2,
    x0: c.x0,
    y0: c.y0,
  };
}

interface Cone {
  n: number;
  C: number;
  rho0: number;
}

const m = (e2: number, phi: number): number => {
  const s = Math.sin(phi);
  return Math.cos(phi) / Math.sqrt(1 - e2 * s * s);
};
// Snyder 3-12
const q = (e2: number, phi: number): number => {
  const e = Math.sqrt(e2);
  const s = Math.sin(phi);
  return (1 - e2) * (s / (1 - e2 * s * s) - (1 / (2 * e)) * Math.log((1 - e * s) / (1 + e * s)));
};

function cone(p: AlbersParams): Cone {
  if (!(p.e2 > 0 && p.e2 < 1)) throw new Error(`albers: eccentricity squared ${String(p.e2)}`);
  const phi1 = p.lat1 * RAD;
  const phi2 = p.lat2 * RAD;
  const q1 = q(p.e2, phi1);
  const q2 = q(p.e2, phi2);
  const q0 = q(p.e2, p.lat0 * RAD);
  const m1 = m(p.e2, phi1);
  const m2 = m(p.e2, phi2);
  const n = Math.abs(q1 - q2) < 1e-12 ? Math.sin(phi1) : (m1 * m1 - m2 * m2) / (q2 - q1); // 14-6
  const C = m1 * m1 + n * q1; // 14-7
  return { n, C, rho0: (p.a * Math.sqrt(C - n * q0)) / n }; // 14-10
}

export function albersForward(p: AlbersParams, lon: number, lat: number): [number, number] {
  const { n, C, rho0 } = cone(p);
  const rho = (p.a * Math.sqrt(C - n * q(p.e2, lat * RAD))) / n; // 14-9
  const theta = n * (lon - p.lon0) * RAD; // 14-4
  return [p.x0 + rho * Math.sin(theta), p.y0 + rho0 - rho * Math.cos(theta)];
}

export function albersInverse(p: AlbersParams, x: number, y: number): [number, number] {
  const { n, C, rho0 } = cone(p);
  const dx = x - p.x0;
  const dy = rho0 - (y - p.y0);
  const rho = Math.sign(n) * Math.hypot(dx, dy); // 14-10
  const theta = Math.atan2(Math.sign(n) * dx, Math.sign(n) * dy); // 14-11
  const qq = (C - ((rho * n) / p.a) ** 2) / n; // 14-19
  const e = Math.sqrt(p.e2);
  let phi = Math.asin(qq / 2); // 3-16 start
  for (let i = 0; i < MAX_ITER; i++) {
    const s = Math.sin(phi);
    const w = 1 - p.e2 * s * s;
    const d =
      ((w * w) / (2 * Math.cos(phi))) *
      (qq / (1 - p.e2) - s / w + (1 / (2 * e)) * Math.log((1 - e * s) / (1 + e * s)));
    phi += d;
    if (Math.abs(d) < TOL) return [p.lon0 + theta / n / RAD, phi / RAD];
  }
  throw new Error(
    `albers: inverse did not converge in ${String(MAX_ITER)} iterations at ${String(x)},${String(y)}`,
  );
}

/** Degrees lon/lat from file units: identity for geographic. */
export function toLonLat(crs: Crs): (x: number, y: number) => [number, number] {
  if (crs.kind === "geographic") return (x, y) => [x, y];
  if (crs.kind === "tmerc") return tmercInverse(crs);
  const p = albersParams(crs);
  return (x, y) => albersInverse(p, x, y);
}
