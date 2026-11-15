// Builds apps/atlas/us.json — the single self-contained map-data file for
// the Maps app — from Natural Earth public-domain GeoJSON. Run once at build
// time; the live app never touches Natural Earth or any network.
//
//   node scripts/build-mapdata.mjs <dir-with-ne-geojson>
//
// Expects these Natural Earth GeoJSON files in <dir> (downloaded separately):
//   ne_50m_admin_1_states_provinces_lakes.json  (state borders)
//   ne_50m_populated_places_simple.json         (cities)
//   ne_10m_roads.json                           (highways)
//   ne_50m_lakes.json                           (water)
//
// Natural Earth is public domain (naturalearthdata.com) — free to vendor.
//
// Pipeline: filter to the continental US, Douglas-Peucker simplify every
// ring/line at ~map-zoom tolerance, quantize coords to 3 decimals (~110m,
// invisible at the app's zoom levels). Cuts ~54MB of raw GeoJSON to ~400KB.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const position = z.tuple([z.number(), z.number()]).rest(z.number());
const ring = z.array(position);
const polygon = z.array(ring);
const polygonGeometry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Polygon"), coordinates: polygon }),
  z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(polygon) }),
]);
const stateCollection = z.object({
  features: z.array(
    z.object({
      properties: z.object({
        iso_a2: z.string().nullish(),
        type: z.string().nullish(),
        name: z.string(),
        postal: z.string().nullish(),
        latitude: z.number(),
        longitude: z.number(),
      }),
      geometry: polygonGeometry,
    }),
  ),
});
const lakeCollection = z.object({
  features: z.array(
    z.object({ properties: z.object({ name: z.string().nullish() }), geometry: polygonGeometry }),
  ),
});
const cityCollection = z.object({
  features: z.array(
    z.object({
      properties: z.object({
        adm0_a3: z.string(),
        name: z.string(),
        adm1name: z.string().nullish(),
        pop_max: z.number().nullish(),
        labelrank: z.number().nullish(),
        adm0cap: z.number().nullish(),
      }),
      geometry: z.object({ type: z.literal("Point"), coordinates: position }),
    }),
  ),
});
const roadCollection = z.object({
  features: z.array(
    z.object({
      properties: z.object({
        sov_a3: z.string().nullish(),
        type: z.string(),
        name: z.string().nullish(),
        label: z.string().nullish(),
      }),
      geometry: z.discriminatedUnion("type", [
        z.object({ type: z.literal("LineString"), coordinates: ring }),
        z.object({ type: z.literal("MultiLineString"), coordinates: z.array(ring) }),
      ]),
    }),
  ),
});
/** @typedef {[number, number, ...number[]]} Position */

const dir = process.argv[2] || "/tmp";
/** @param {string} f
 * @returns {unknown} */
const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));

// Continental US bounding box (lon/lat). Drops AK/HI so the map frames the
// lower 48 the way the old road-trip atlases did.
/** @type {[number, number, number, number]} */
const BBOX = [-125, 24, -66.5, 49.5];
/** @param {number} lon
 * @param {number} lat */
const inBox = (lon, lat) => lon >= BBOX[0] && lon <= BBOX[2] && lat >= BBOX[1] && lat <= BBOX[3];

/** @param {number} n */
const round = (n) => Math.round(n * 1000) / 1000;

// Perpendicular distance simplification (Douglas-Peucker) on [lon,lat] pairs.
/** @param {Position[]} points
 * @param {number} tol
 * @returns {Position[]} */
function simplify(points, tol) {
  if (points.length < 3) return points;
  const sqTol = tol * tol;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  /** @type {[number, number][]} */
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const segment = stack.pop();
    if (!segment) throw new Error("Missing simplification segment");
    const [first, last] = segment;
    let maxSq = 0;
    let idx = 0;
    const start = points[first],
      end = points[last];
    if (!start || !end) throw new Error("Missing simplification endpoint");
    const [ax, ay] = start;
    const [bx, by] = end;
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    for (let i = first + 1; i < last; i++) {
      const point = points[i];
      if (!point) throw new Error("Missing simplification point");
      const [px, py] = point;
      let t = len ? ((px - ax) * dx + (py - ay) * dy) / len : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const cx = ax + t * dx;
      const cy = ay + t * dy;
      const sq = (px - cx) ** 2 + (py - cy) ** 2;
      if (sq > maxSq) {
        maxSq = sq;
        idx = i;
      }
    }
    if (maxSq > sqTol) {
      keep[idx] = 1;
      stack.push([first, idx], [idx, last]);
    }
  }
  /** @type {Position[]} */
  const out = [];
  for (let i = 0; i < points.length; i++)
    if (keep[i]) out.push([round(points[i][0]), round(points[i][1])]);
  return out;
}

// Clip a ring's bbox test: keep rings with any vertex in/near the box.
/** @param {Position[]} ring */
const ringTouchesBox = (ring) => ring.some(([lon, lat]) => inBox(lon, lat));

// ---- States ----------------------------------------------------------------
const statesRaw = stateCollection.parse(read("ne_50m_admin_1_states_provinces_lakes.json"));
const states = [];
for (const f of statesRaw.features) {
  const p = f.properties;
  if (p.iso_a2 !== "US") continue;
  if (p.type === "Lease") continue;
  const polys =
    f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [f.geometry.coordinates];
  const rings = [];
  for (const poly of polys) {
    for (const ring of poly) {
      if (!ringTouchesBox(ring)) continue;
      const s = simplify(ring, 0.02);
      if (s.length >= 4) rings.push(s);
    }
  }
  if (!rings.length) continue;
  states.push({
    name: p.name,
    abbr: p.postal,
    lat: round(p.latitude),
    lon: round(p.longitude),
    rings,
  });
}

// ---- Lakes -----------------------------------------------------------------
const lakesRaw = lakeCollection.parse(read("ne_50m_lakes.json"));
const lakes = [];
for (const f of lakesRaw.features) {
  const polys =
    f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [f.geometry.coordinates];
  const rings = [];
  for (const poly of polys) {
    for (const ring of poly) {
      if (!ringTouchesBox(ring)) continue;
      const s = simplify(ring, 0.02);
      if (s.length >= 4) rings.push(s);
    }
  }
  if (rings.length) lakes.push({ name: f.properties.name || "", rings });
}

// ---- Cities ----------------------------------------------------------------
const placesRaw = cityCollection.parse(read("ne_50m_populated_places_simple.json"));
const cities = [];
for (const f of placesRaw.features) {
  const p = f.properties;
  if (p.adm0_a3 !== "USA") continue;
  const [lon, lat] = f.geometry.coordinates;
  if (!inBox(lon, lat)) continue;
  cities.push({
    name: p.name,
    state: p.adm1name || "",
    lon: round(lon),
    lat: round(lat),
    pop: p.pop_max || 0,
    rank: p.labelrank ?? 10,
    cap: p.adm0cap ? 1 : 0,
  });
}
cities.sort((a, b) => b.pop - a.pop);

// ---- Roads -----------------------------------------------------------------
// Keep only the through-route highway network — interstates + major highways —
// the level a road atlas showed. Drop ferries, minor roads, secondary.
const roadsRaw = roadCollection.parse(read("ne_10m_roads.json"));
const KEEP_TYPE = new Set(["Major Highway", "Beltway"]);
const roads = [];
for (const f of roadsRaw.features) {
  const p = f.properties;
  if (p.sov_a3 !== "USA") continue;
  if (!KEEP_TYPE.has(p.type)) continue;
  const coords =
    f.geometry.type === "MultiLineString" ? f.geometry.coordinates.flat() : f.geometry.coordinates;
  if (!coords.some(([lon, lat]) => inBox(lon, lat))) continue;
  const pts = simplify(coords, 0.015);
  if (pts.length < 2) continue;
  roads.push({ name: p.name || p.label || "", type: p.type, pts });
}

const out = { bbox: BBOX, states, lakes, cities, roads };
const path = join("apps", "atlas", "us.json");
writeFileSync(path, JSON.stringify(out));
/** @param {number} s */
const kb = (s) => (s / 1024).toFixed(0) + "KB";
console.log(
  `states ${String(states.length)}, lakes ${String(lakes.length)}, cities ${String(cities.length)}, roads ${String(roads.length)}`,
);
console.log(`wrote ${path} — ${kb(readFileSync(path).length)}`);
