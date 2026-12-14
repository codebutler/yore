/**
 * Ellipsoidal Transverse Mercator inverse (Snyder, USGS PP 1395, eqs. 8-17 to
 * 8-24 and 3-21/3-24/3-26) plus geocentric 3-parameter datum conversion to
 * WGS84 for Arc 1960 (Kenya, EPSG:1122: dx=-157, dy=-2, dz=-299 m).
 */
import type { TransverseMercatorCrs } from "./prj.ts";

const RAD = Math.PI / 180;
const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = 2 * WGS84_F - WGS84_F * WGS84_F;

/** EPSG:1122 (Arc 1960 → WGS 84, Kenya). */
const ARC1960_KENYA_SHIFT = { dx: -157, dy: -2, dz: -299 };

function meridianArc(a: number, e2: number, phi: number): number {
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  return (
    a *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * phi -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * phi) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * phi) -
      ((35 * e6) / 3072) * Math.sin(6 * phi))
  );
}

function datumShiftToWgs84(
  lonDeg: number,
  latDeg: number,
  a: number,
  e2: number,
  shift: { dx: number; dy: number; dz: number },
): [number, number] {
  const lat = latDeg * RAD;
  const lon = lonDeg * RAD;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  const nu = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const x = nu * cosLat * cosLon + shift.dx;
  const y = nu * cosLat * sinLon + shift.dy;
  const z = nu * (1 - e2) * sinLat + shift.dz;
  const p = Math.hypot(x, y);
  const outLon = Math.atan2(y, x);
  let outLat = Math.atan2(z, p * (1 - WGS84_E2));
  for (let i = 0; i < 6; i++) {
    const s = Math.sin(outLat);
    const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * s * s);
    outLat = Math.atan2(z + WGS84_E2 * n * s, p);
  }
  return [outLon / RAD, outLat / RAD];
}

export function tmercInverse(
  crs: TransverseMercatorCrs,
): (x: number, y: number) => [number, number] {
  const f = 1 / crs.invF;
  const e2 = 2 * f - f * f;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const ep2 = e2 / (1 - e2);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const e1_2 = e1 * e1;
  const e1_3 = e1_2 * e1;
  const e1_4 = e1_2 * e1_2;
  const m0 = meridianArc(crs.a, e2, crs.lat0 * RAD);
  const muScale = crs.a * (1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256);

  return (x: number, y: number): [number, number] => {
    const m = m0 + (y - crs.y0) / crs.k0;
    const mu = m / muScale;
    const phi1 =
      mu +
      ((3 * e1) / 2 - (27 * e1_3) / 32) * Math.sin(2 * mu) +
      ((21 * e1_2) / 16 - (55 * e1_4) / 32) * Math.sin(4 * mu) +
      ((151 * e1_3) / 96) * Math.sin(6 * mu) +
      ((1097 * e1_4) / 512) * Math.sin(8 * mu);
    const sin1 = Math.sin(phi1);
    const cos1 = Math.cos(phi1);
    const tan1 = sin1 / cos1;
    const c1 = ep2 * cos1 * cos1;
    const t1 = tan1 * tan1;
    const n1 = crs.a / Math.sqrt(1 - e2 * sin1 * sin1);
    const r1 = (crs.a * (1 - e2)) / Math.pow(1 - e2 * sin1 * sin1, 1.5);
    const d = (x - crs.x0) / (n1 * crs.k0);
    const d2 = d * d;
    const d3 = d2 * d;
    const d4 = d2 * d2;
    const d5 = d4 * d;
    const d6 = d3 * d3;

    const lat =
      phi1 -
      ((n1 * tan1) / r1) *
        (d2 / 2 -
          ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * d4) / 24 +
          ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 - 3 * c1 * c1) * d6) / 720);
    const lon =
      crs.lon0 * RAD +
      (d -
        ((1 + 2 * t1 + c1) * d3) / 6 +
        ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) * d5) / 120) /
        cos1;
    const lonDeg = lon / RAD;
    const latDeg = lat / RAD;
    if (crs.datum === "Arc1960") {
      return datumShiftToWgs84(lonDeg, latDeg, crs.a, e2, ARC1960_KENYA_SHIFT);
    }
    return [lonDeg, latDeg];
  };
}
