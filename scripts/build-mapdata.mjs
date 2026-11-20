// Builds apps/atlas/us.json — the single self-contained map-data file for
// the Maps app — from Natural Earth public-domain GeoJSON. Run once at build
// time; the live app never touches Natural Earth or any network.
//
//   node scripts/build-mapdata.mjs <dir-with-ne-geojson> [--roads-only]
//
// --roads-only rebuilds just the road layer from ne_10m_roads.json and keeps
// the states, lakes and cities already in apps/atlas/us.json byte-for-byte.
// --routing writes apps/atlas/us-routing.json instead: the same roads with
// Natural Earth's full geometry, for the routing network (see routingRoads).
//
// Expects these Natural Earth GeoJSON files in <dir> (downloaded separately):
//   ne_50m_admin_1_states_provinces_lakes.json  (state borders)
//   ne_50m_populated_places_simple.json         (cities)
//   ne_10m_roads.json                           (highways)
//   ne_50m_lakes.json                           (water)
//   ne_10m_populated_places.json                (towns; only with --towns)
//
// --towns adds the denser `towns` list to the existing us.json, leaving the
// other layers untouched.
//
// Natural Earth is public domain (naturalearthdata.com) — free to vendor.
//
// Pipeline: filter to the continental US, Douglas-Peucker simplify every
// ring/line at ~map-zoom tolerance, quantize coords to 3 decimals (~110m,
// invisible at the app's zoom levels). Cuts ~54MB of raw GeoJSON to us.json
// (~1.1 MB as vendored) and us-routing.json (~2.1 MB with --routing).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const position = z.tuple([z.number(), z.number()]).rest(z.number());
const ring = z.array(position);
const polygon = z.array(ring);
const polygonGeometry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Polygon"), coordinates: polygon }),
  z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(polygon) }),
]);
const lineGeometry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("LineString"), coordinates: ring }),
  z.object({ type: z.literal("MultiLineString"), coordinates: z.array(ring) }),
]);
const pointGeometry = z.object({ type: z.literal("Point"), coordinates: position });
export const stateCollection = z.object({
  features: z.array(
    z.object({
      properties: z.looseObject({
        iso_a2: z.string().nullish(),
        adm0_a3: z.string().nullish(),
        sov_a3: z.string().nullish(),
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
export const cityCollection = z.object({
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
      geometry: pointGeometry,
    }),
  ),
});
// The 10m populated places (towns): upper-case property names.
export const townCollection = z.object({
  features: z.array(
    z.object({
      properties: z.looseObject({
        ADM0_A3: z.string().nullish(),
        SOV_A3: z.string().nullish(),
        NAME: z.string(),
        ADM1NAME: z.string().nullish(),
        ADM0NAME: z.string().nullish(),
        POP_MAX: z.number().nullish(),
        SCALERANK: z.number().nullish(),
      }),
      geometry: pointGeometry,
    }),
  ),
});
// Every property is kept (looseObject): the road fixes match and set any of them.
const roadProperties = z.looseObject({
  uident: z.number().nullish(),
  sov_a3: z.string().nullish(),
  type: z.string(),
  name: z.string().nullish(),
  label: z.string().nullish(),
  level: z.string().nullish(),
  toll: z.number().nullish(),
  expressway: z.number().nullish(),
  namealt: z.string().nullish(),
});
export const roadCollection = z.object({
  features: z.array(z.object({ properties: roadProperties, geometry: lineGeometry })),
});
const roadFixes = z.object({
  fixes: z.array(
    z.object({
      uident: z.number(),
      match: z.record(z.string(), z.unknown()),
      set: z.record(z.string(), z.unknown()),
    }),
  ),
});
const usJson = z.looseObject({
  states: z.array(z.unknown()),
  lakes: z.array(z.unknown()),
  cities: z.array(z.unknown()),
});
/** @typedef {[number, number, ...number[]]} Position */
/** @typedef {z.infer<typeof roadCollection>["features"][number]} RoadSourceFeature */
/** @typedef {z.infer<typeof townCollection>["features"][number]} TownSourceFeature */
/** @typedef {z.infer<typeof roadFixes>["fixes"][number]} RoadFix */
/** @typedef {{name: string, type: string, lvl: string, toll?: number, xw?: number, alt?: string}} RoadAttributes */
/** @typedef {RoadAttributes & {pts: Position[]}} Road */
/** @typedef {{name: string, state: string, lon: number, lat: number, pop: number, rank: number}} Town */
/** Reads one source file as JSON (the caller's directory).
 * @typedef {(file: string) => unknown} SourceReader */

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

// ---- Roads -----------------------------------------------------------------
// Every US road in Natural Earth's 10m set is kept with the attributes routing
// needs: kind (`type`), level (`lvl`: I interstate, US federal, S state,
// F ferry, O other/none/under construction), `toll`, `xw` (expressway) and the
// alternate name. Ferry Routes stay (routing uses them) but never draw as roads.
/** @type {Partial<Record<string, string>>} */
const LEVELS = { Interstate: "I", Federal: "US", State: "S", Ferry: "F" };
/** Attributes routing and drawing share: name, kind, level, toll, expressway, alt.
 * @param {RoadSourceFeature["properties"]} p
 * @returns {RoadAttributes} */
export function roadAttributes(p) {
  /** @type {RoadAttributes} */
  const road = {
    name: p.name || p.label || "",
    type: p.type,
    lvl: (p.level ? LEVELS[p.level] : undefined) ?? "O",
  };
  if (p.toll) road.toll = 1;
  if (p.expressway) road.xw = 1;
  if (p.namealt) road.alt = p.namealt;
  return road;
}

/** @param {readonly RoadSourceFeature[]} features
 * @returns {Road[]} */
export function convertRoads(features) {
  /** @type {Road[]} */
  const roads = [];
  for (const f of features) {
    const p = f.properties;
    if (p.sov_a3 !== "USA") continue;
    const coords =
      f.geometry.type === "MultiLineString"
        ? f.geometry.coordinates.flat()
        : f.geometry.coordinates;
    if (!coords.some(([lon, lat]) => inBox(lon, lat))) continue;
    const pts = simplify(coords, 0.015);
    if (pts.length < 2) continue;
    roads.push({ ...roadAttributes(p), pts });
  }
  return roads;
}

// ---- Towns (apps/atlas/us.json `towns`) -------------------------------------
// A denser place list than `cities` (which drawing uses): every US feature of
// ne_10m_populated_places in the box, for Find and for itinerary wording
// ("near Rawlins", not "near Casper"). Property names are upper-case in the
// 10m set. `box` as routingRoads' (the Detailed disc passes a wider one).
/** @param {readonly TownSourceFeature[]} features
 * @param {readonly number[]} box
 * @returns {Town[]} */
export function convertTowns(features, box = BBOX) {
  /** @type {Town[]} */
  const towns = [];
  for (const f of features) {
    const p = f.properties;
    // US territories (Puerto Rico) are their own ADM0 but US-sovereign.
    if (p.ADM0_A3 !== "USA" && p.SOV_A3 !== "USA") continue;
    const [lon, lat] = f.geometry.coordinates;
    if (!(lon >= box[0] && lon <= box[2] && lat >= box[1] && lat <= box[3])) continue;
    towns.push({
      name: p.NAME,
      state: p.ADM1NAME || (p.ADM0_A3 === "USA" ? "" : p.ADM0NAME || ""),
      lon: round(lon),
      lat: round(lat),
      pop: p.POP_MAX || 0,
      rank: p.SCALERANK ?? 10,
    });
  }
  towns.sort((a, b) => b.pop - a.pop);
  return towns;
}

// ---- Routing roads (apps/atlas/us-routing.json) ----------------------------
// The routing network needs Natural Earth's own geometry: every vertex
// (no simplification — it moves interiors up to ~1.6 km off the ends that
// T-join them), coordinates at 5 decimals (~1 m), and each MultiLineString
// part as its own road (flattening invents segments between the parts).
/** @param {number} n */
const round5 = (n) => Math.round(n * 1e5) / 1e5;
/** `box` ([minLon, minLat, maxLon, maxLat]) keeps a feature with any vertex
 *  inside it: the built-in map's lower 48 by default; the Detailed disc
 *  passes its wider box (Alaska, Hawaii).
 * @param {readonly RoadSourceFeature[]} features
 * @param {readonly number[]} box
 * @returns {Road[]} */
export function routingRoads(features, box = BBOX) {
  /** @param {number} lon
   * @param {number} lat */
  const within = (lon, lat) => lon >= box[0] && lon <= box[2] && lat >= box[1] && lat <= box[3];
  /** @type {Road[]} */
  const roads = [];
  for (const f of features) {
    const p = f.properties;
    if (p.sov_a3 !== "USA") continue;
    const parts =
      f.geometry.type === "MultiLineString" ? f.geometry.coordinates : [f.geometry.coordinates];
    if (!parts.some((part) => part.some(([lon, lat]) => within(lon, lat)))) continue;
    for (const part of parts) {
      /** @type {Position[]} */
      const pts = [];
      for (const [lon, lat] of part) {
        /** @type {Position} */
        const q = [round5(lon), round5(lat)];
        const last = pts.at(-1);
        if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);
      }
      if (pts.length < 2) continue;
      roads.push({ ...roadAttributes(p), pts });
    }
  }
  return roads;
}

// ---- Corrections (scripts/atlas/ne-road-fixes.json) -------------------------
// Natural Earth has a few mislabelled roads; a reviewed table corrects them.
// Each fix must match exactly one feature by `uident` plus its `match`
// properties, or the build fails (so a new Natural Earth release cannot
// silently skip or misapply one).
/** Does `fx` pick out feature `f`?
 * @param {RoadSourceFeature} f
 * @param {RoadFix} fx */
const fixMatches = (f, fx) =>
  f.properties.uident === fx.uident &&
  Object.entries(fx.match).every(([k, v]) => f.properties[k] === v);

/** @param {readonly RoadSourceFeature[]} features
 * @param {readonly RoadFix[]} fixes
 * @returns {RoadSourceFeature[]} */
export function applyRoadFixes(features, fixes) {
  return features.map((f) => {
    const hit = fixes.find((fx) => fixMatches(f, fx));
    if (!hit) return f;
    return { ...f, properties: roadProperties.parse({ ...f.properties, ...hit.set }) };
  });
}

/** @param {readonly RoadSourceFeature[]} features
 * @param {readonly RoadFix[]} fixes */
function checkRoadFixes(features, fixes) {
  for (const fx of fixes) {
    const n = features.filter((f) => fixMatches(f, fx)).length;
    if (n !== 1)
      throw new Error(
        `ne-road-fixes: uident ${String(fx.uident)} matches ${String(n)} features, not 1`,
      );
  }
}

/** Natural Earth's roads from `read("ne_10m_roads.json")`, corrected by the
 *  reviewed table (the Detailed disc builder reads them the same way).
 * @param {SourceReader} read */
export function readRoads(read) {
  const features = roadCollection.parse(read("ne_10m_roads.json")).features;
  const fixesPath = new URL("./atlas/ne-road-fixes.json", import.meta.url);
  const { fixes } = roadFixes.parse(JSON.parse(readFileSync(fixesPath, "utf8")));
  checkRoadFixes(features, fixes);
  return applyRoadFixes(features, fixes);
}

function main() {
  const args = process.argv.slice(2);
  const roadsOnly = args.includes("--roads-only");
  const dir = args.find((a) => !a.startsWith("--")) || "/tmp";
  /** @type {SourceReader} */
  const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  if (args.includes("--routing")) {
    const routingPath = join("apps", "atlas", "us-routing.json");
    const roads = routingRoads(readRoads(read));
    writeFileSync(routingPath, JSON.stringify({ bbox: BBOX, roads }));
    const verts = roads.reduce((n, r) => n + r.pts.length, 0);
    console.log(
      `wrote ${routingPath} — ${String(roads.length)} roads, ${String(verts)} vertices, ${(readFileSync(routingPath).length / 1024).toFixed(0)}KB`,
    );
    return;
  }
  const path = join("apps", "atlas", "us.json");
  if (args.includes("--towns")) {
    // Adds `towns` and leaves every other layer as it is.
    const us = usJson.parse(JSON.parse(readFileSync(path, "utf8")));
    const towns = convertTowns(townCollection.parse(read("ne_10m_populated_places.json")).features);
    writeFileSync(path, JSON.stringify({ ...us, towns }));
    console.log(
      `wrote ${path} — towns ${String(towns.length)}, ${(readFileSync(path).length / 1024).toFixed(0)}KB`,
    );
    return;
  }
  /** @type {unknown[]} */
  let states;
  /** @type {unknown[]} */
  let lakes;
  /** @type {unknown[]} */
  let cities;
  if (roadsOnly) {
    ({ states, lakes, cities } = usJson.parse(JSON.parse(readFileSync(path, "utf8"))));
  } else {
    // ---- States ----------------------------------------------------------------
    const statesRaw = stateCollection.parse(read("ne_50m_admin_1_states_provinces_lakes.json"));
    states = [];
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
    lakes = [];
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
    /** @type {{name: string, state: string, lon: number, lat: number, pop: number, rank: number, cap: number}[]} */
    const placeRows = [];
    for (const f of placesRaw.features) {
      const p = f.properties;
      if (p.adm0_a3 !== "USA") continue;
      const [lon, lat] = f.geometry.coordinates;
      if (!inBox(lon, lat)) continue;
      placeRows.push({
        name: p.name,
        state: p.adm1name || "",
        lon: round(lon),
        lat: round(lat),
        pop: p.pop_max || 0,
        rank: p.labelrank ?? 10,
        cap: p.adm0cap ? 1 : 0,
      });
    }
    placeRows.sort((a, b) => b.pop - a.pop);
    cities = placeRows;
  }
  const roads = convertRoads(readRoads(read));
  const out = { bbox: BBOX, states, lakes, cities, roads };
  writeFileSync(path, JSON.stringify(out));
  /** @param {number} s */
  const kb = (s) => (s / 1024).toFixed(0) + "KB";
  console.log(
    `states ${String(states.length)}, lakes ${String(lakes.length)}, cities ${String(cities.length)}, roads ${String(roads.length)}`,
  );
  console.log(`wrote ${path} — ${kb(readFileSync(path).length)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
