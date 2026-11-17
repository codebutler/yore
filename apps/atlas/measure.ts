import { atIndex } from "./must.ts";
// Measuring on the map: the distance and bearing of a clicked path and the
// points of a circle of a given radius, on the sphere. Pure (no browser, no
// storage), so it loads headless; the engine (map-canvas.ts) owns the state
// and the drawing.

/** Mean Earth radius in statute miles. */
export const EARTH_MILES = 3958.7613;

/** A point, [longitude, latitude] in degrees. */
export type LonLat = readonly [number, number];

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Great-circle distance between two points (haversine), in miles. */
export function distanceMiles(a: LonLat, b: LonLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, whole degrees 0 to 359 (0 north, 90 east). */
export function bearingDegrees(a: LonLat, b: LonLat): number {
  const dLon = rad(b[0] - a[0]);
  const y = Math.sin(dLon) * Math.cos(rad(b[1]));
  const x =
    Math.cos(rad(a[1])) * Math.sin(rad(b[1])) -
    Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(dLon);
  return Math.round((deg(Math.atan2(y, x)) + 360) % 360) % 360;
}

export interface PathStats {
  /** Each segment's distance (miles) and bearing. */
  segments: { miles: number; bearing: number }[];
  /** The whole path's length, miles. */
  total: number;
}

/** Per-segment distance and bearing of a path, and its total. */
export function pathStats(points: readonly LonLat[]): PathStats {
  const segments: PathStats["segments"] = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const miles = distanceMiles(atIndex(points, i - 1), atIndex(points, i));
    total += miles;
    segments.push({ miles, bearing: bearingDegrees(atIndex(points, i - 1), atIndex(points, i)) });
  }
  return { segments, total };
}

/** `points` points at `miles` from `centre` on the sphere, evenly around it,
 *  starting due north and going clockwise. */
export function circlePoints(centre: LonLat, miles: number, points = 128): [number, number][] {
  const d = miles / EARTH_MILES;
  const lat1 = rad(centre[1]);
  const lon1 = rad(centre[0]);
  const out: [number, number][] = [];
  for (let i = 0; i < points; i++) {
    const brg = (2 * Math.PI * i) / points;
    const lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg),
    );
    const lon2 =
      lon1 +
      Math.atan2(
        Math.sin(brg) * Math.sin(d) * Math.cos(lat1),
        Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
      );
    out.push([deg(lon2), deg(lat2)]);
  }
  return out;
}

/** "12.4 mi" under 100 mi (one decimal), "1,234 mi" above (whole, with
 *  thousands separators). */
export function formatMiles(miles: number): string {
  if (miles < 100) return `${miles.toFixed(1)} mi`;
  return `${Math.round(miles).toLocaleString("en-US")} mi`;
}

/** The edit a finished measured path is: "Measure 412 mi". */
export function measurePathLabel(points: readonly LonLat[]): string {
  return `Measure ${formatMiles(pathStats(points).total)}`;
}

/** The edit a drawn radius is: "Radius 50.0 mi". */
export function radiusLabel(miles: number): string {
  return `Radius ${formatMiles(miles)}`;
}

/** "087°": a bearing as three digits. */
export function formatBearing(bearing: number): string {
  return `${String(bearing).padStart(3, "0")}°`;
}

/** The readout at a path's last point: "12.4 mi · 087° · total 31.0 mi";
 *  null before a second point. */
export function readoutText(points: readonly LonLat[]): string | null {
  const { segments, total } = pathStats(points);
  const last = segments.at(-1);
  if (!last) return null;
  return `${formatMiles(last.miles)} · ${formatBearing(last.bearing)} · total ${formatMiles(total)}`;
}

/** The radius a user typed: miles from 0.1 to 3000, else null. */
export function parseRadiusMiles(text: string): number | null {
  const n = Number(text.trim().replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0.1 && n <= 3000 ? n : null;
}
