// scripts/build-atlas-data-iso.mjs
// Builds "Atlas Data" — the optional on-demand disc the Atlas app installs via
// ensureDisc("atlas-data") to upgrade from the tiny vendored base map
// (apps/atlas/us.json) to a detailed atlas. Same mechanism as Omnia
// (issue #288): a sharded, gzip-compressed read-only .iso served from R2,
// verified + mounted at /Discs/Atlas Data, read through the VFS.
//
// The disc holds the SAME logical layers the renderer already draws — states,
// lakes, roads, cities — plus optional richer layers (counties, secondary
// roads, more places) at higher resolution, split into per-layer shards so the
// app reads only what it needs off the mounted volume.
//
//   Bootstrap (no external sources — re-shards the in-repo base into the disc
//   layout so the whole install→mount→render path is testable end to end, and
//   produces the committed e2e fixture):
//     bun scripts/build-atlas-data-iso.mjs --from-base
//       → test-fixtures/atlas-data.iso  (+ prints size & sha256)
//
//   Production (richer data from public-domain GeoJSON — Natural Earth 10m +
//   Census TIGER/Line counties/roads/places converted to GeoJSON via ogr2ogr):
//     bun scripts/build-atlas-data-iso.mjs --source <dir> [--out <path>]
//       → data/atlas/_dist/atlas-data.iso  (gitignored; large)
//
//   Upload to R2 so the registry URL resolves (channel package — also overwrite
//   packages/atlas-data/latest.json after a version bump):
//     bunx wrangler r2 object put pc-previews/packages/atlas-data/1.iso \
//       --file test-fixtures/atlas-data.iso \
//       --content-type application/x-iso9660-image --remote
//   Verify: curl -I https://pc-previews.eric-c6b.workers.dev/packages/atlas-data/1.iso

import { buildIso } from "./lib/iso-builder.ts";
import { sha256Hex } from "../sdk/system/packages/internal/verify.ts";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  convertTowns,
  readRoads,
  roadAttributes,
  routingRoads,
  townCollection,
} from "./build-mapdata.mjs";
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
const properties = z.object({
  iso_a2: z.string().nullish(),
  adm0_a3: z.string().nullish(),
  sov_a3: z.string().nullish(),
  postal: z.string().nullish(),
  name: z.string().nullish(),
  ISO_A2: z.string().nullish(),
  ADM0_A3: z.string().nullish(),
  NAME: z.string().nullish(),
  NAMEASCII: z.string().nullish(),
  ADM1NAME: z.string().nullish(),
  POP_MAX: z.number().nullish(),
  POP_MIN: z.number().nullish(),
  ADM0CAP: z.number().nullish(),
  STATEFP: z.string().nullish(),
  state: z.string().nullish(),
  MTFCC: z.string().nullish(),
  pop: z.number().nullish(),
});
const collection = z.object({
  features: z.array(
    z.object({ properties, geometry: z.object({ type: z.string(), coordinates: z.unknown() }) }),
  ),
});
// us.json: the built-in map. Roads, states and towns keep every attribute
// (the disc's roads and the routing states and towns are those records).
const baseSchema = z.object({
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  states: z.array(z.looseObject({ rings: polygon })),
  lakes: z.array(z.object({ rings: polygon })),
  roads: z.array(z.looseObject({ pts: ring })),
  cities: z.array(z.unknown()),
  towns: z.array(z.unknown()).optional(),
});
const routingSchema = z.object({ roads: z.array(z.unknown()) });
/** @typedef {[number, number, ...number[]]} Position */
/** @typedef {{roads: unknown[], states: unknown[], towns?: unknown[]}} RoutingData */
/** @typedef {{bbox: readonly number[], states?: unknown[], lakes?: unknown[], roads?: unknown[], cities?: unknown[], counties?: unknown[], secondaryRoads?: unknown[], routing?: RoutingData, builtFrom?: string}} Dataset */

export const VOLUME_LABEL = "Atlas Data";
export const DISC_VERSION = 1;
/** meta.routing: the version of the routing roads this builder writes
 *  (apps/atlas/layers.ts hasDirectionsData reads it). */
export const ROUTING_VERSION = 1;

// ── Geometry helpers (shared with the production ingest) ────────────────────
/** @param {number} n */
const round = (n, p = 1000) => Math.round(n * p) / p;

// Perpendicular-distance (Douglas-Peucker) simplification on [lon,lat] pairs.
// Identical algorithm to scripts/build-mapdata.mjs; the disc just runs it at a
// finer tolerance so high zooms stay crisp.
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
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push([round(points[i][0]), round(points[i][1])]);
  }
  return out;
}

// ── Disc layout ─────────────────────────────────────────────────────────────
// One gzipped JSON shard per layer. The app's data-source reads meta.json to
// learn which layers exist, then loads the shards it needs. Layers absent from
// a dataset (e.g. counties in the --from-base bootstrap) are simply omitted —
// the renderer guards on presence, so a leaner disc just draws fewer layers.
//
// dataset: {
//   bbox:[minLon,minLat,maxLon,maxLat],
//   states:[{ name?, rings:[[[lon,lat],…],…] }],
//   lakes:[{ rings }],
//   roads:[{ pts:[[lon,lat],…], cls?, name?, type?, lvl?, toll?, xw?, alt? }],
//                                                   // primary highways (drawn)
//   routing?:{ roads:[{ pts, name, type, lvl, toll?, xw?, alt? }],
//              states:[{ name, abbr, rings }], towns:[{ name, state, lon, lat, pop, rank }] },
//                                   // directions: Natural Earth's full road geometry,
//                                   // and the states and towns its wording names
//   cities:[{ lon,lat,name,state?,pop?,cap? }],
//   counties?:[{ name?, state?, rings }],
//   secondaryRoads?:[{ pts, cls? }],
//   builtFrom: string,
// }
/** @param {Dataset} dataset */
export function buildAtlasDiscFiles(dataset) {
  /** @type {Record<string, Uint8Array>} */
  const files = {};
  /** @type {Record<string, number>} */
  const layers = {};
  /** @param {unknown} obj */
  const gz = (obj) =>
    new Uint8Array(gzipSync(Buffer.from(JSON.stringify(obj), "utf8"), { level: 9 }));

  /** @param {string} path
   * @param {string} key
   * @param {unknown} value */
  const put = (path, key, value) => {
    files[path] = gz(value);
    layers[key] = Array.isArray(value) ? value.length : 1;
  };

  put("/geometry/states.json", "states", dataset.states || []);
  if (dataset.counties) put("/geometry/counties.json", "counties", dataset.counties);
  put("/water/lakes.json", "lakes", dataset.lakes || []);
  put("/roads/primary.json", "roads", dataset.roads || []);
  if (dataset.secondaryRoads)
    put("/roads/secondary.json", "secondaryRoads", dataset.secondaryRoads);
  put("/places/cities.json", "cities", dataset.cities || []);
  // The routing roads, in us-routing.json's shape (the route worker reads
  // both the same way). Only a disc that has them says `routing`.
  if (dataset.routing) {
    files["/roads/routing.json"] = gz({ bbox: dataset.bbox, ...dataset.routing });
    layers.routing = dataset.routing.roads.length;
  }

  // meta.json is written LAST so its layer counts reflect everything above. It
  // is the manifest the app reads first (bbox + which layers to fetch).
  files["/meta.json"] = gz({
    version: DISC_VERSION,
    volumeLabel: VOLUME_LABEL,
    tier: "first",
    bbox: dataset.bbox,
    builtFrom: dataset.builtFrom || "unknown",
    ...(dataset.routing ? { routing: ROUTING_VERSION } : {}),
    layers,
  });
  return files;
}

// ── Mode: --from-base (re-shard the vendored base into the disc layout) ─────
function datasetFromBase() {
  const basePath = fileURLToPath(new URL("../apps/atlas/us.json", import.meta.url));
  const base = baseSchema.parse(JSON.parse(readFileSync(basePath, "utf8")));
  const routingPath = fileURLToPath(new URL("../apps/atlas/us-routing.json", import.meta.url));
  /** @type {Dataset} */
  const dataset = {
    bbox: base.bbox,
    states: base.states.map((s) => ({ rings: s.rings })),
    lakes: base.lakes.map((l) => ({ rings: l.rings })),
    roads: base.roads,
    cities: base.cities,
    routing: {
      roads: routingSchema.parse(JSON.parse(readFileSync(routingPath, "utf8"))).roads,
      states: base.states,
      towns: base.towns,
    },
    builtFrom: "us.json (base bootstrap)",
  };
  return dataset;
}

// ── Mode: --source <dir> (production ingest from public-domain GeoJSON) ──────
// Expects these GeoJSON files in <dir> (Natural Earth ships GeoJSON directly;
// TIGER/Line shapefiles convert with `ogr2ogr -f GeoJSON out.json in.shp`):
//   ne_10m_admin_1_states_provinces.json   states + territories (all of US)
//   ne_10m_lakes.json                       lakes
//   ne_10m_roads.json                       primary highways
//   ne_10m_populated_places.json            cities
//   tiger_counties.json        (optional)   county polygons
//   tiger_prisecroads.json     (optional)   primary + secondary roads
//   tiger_places.json          (optional)   incorporated places / CDPs
// Unlike the base map (lower-48 clip), this keeps every US state + territory.
/** @param {string} dir */
export function datasetFromSource(dir) {
  /** @param {string} f
   * @returns {unknown} */
  const json = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  /** @param {string} f */
  const read = (f) => collection.parse(json(f));
  /** @param {string} f */
  const tryRead = (f) => {
    /** @type {unknown} */
    let value;
    try {
      value = JSON.parse(readFileSync(join(dir, f), "utf8"));
    } catch {
      return null;
    }
    return value === null ? null : collection.parse(value);
  };
  // Finer tolerance than the base map (~0.003 there) so detail survives.
  const TOL = 0.0008;
  // State lines for the itinerary's "into Wyoming" rows: ~1 km is plenty.
  const ITINERARY_STATE_TOL = 0.01;
  // Initial framing stays on the lower-48 (the familiar road-atlas view); the
  // data, though, includes every US state + territory, revealed by panning.
  /** @type {[number, number, number, number]} */
  const FRAME_BBOX = [-125, 24, -66.5, 49.5];
  // Wide clip box (continental US + Alaska + Hawaii) to drop Canada/Mexico
  // geometry that shares the Natural Earth North-America layers.
  /** @type {[number, number, number, number]} */
  const CLIP = [-180, 17, -64, 72];
  /** @param {number} lon
   * @param {number} lat */
  const inClip = (lon, lat) => lon >= CLIP[0] && lon <= CLIP[2] && lat >= CLIP[1] && lat <= CLIP[3];
  /** @param {Position[]} pts */
  const ptsTouch = (pts) => pts.some(([lon, lat]) => inClip(lon, lat));

  /** @param {unknown} value */
  const polygonsOf = (value) => {
    const geom = polygonGeometry.parse(value);
    return geom.type === "MultiPolygon" ? geom.coordinates : [geom.coordinates];
  };
  /** @param {unknown} value */
  const ringsOf = (value) => {
    const polys = polygonsOf(value);
    /** @type {Position[][]} */
    const out = [];
    for (const poly of polys) for (const ring of poly) out.push(simplify(ring, TOL));
    return out;
  };
  /** @param {unknown} value */
  const linesOf = (value) => {
    const geom = lineGeometry.parse(value);
    const lines = geom.type === "MultiLineString" ? geom.coordinates : [geom.coordinates];
    return lines.map((l) => simplify(l, TOL));
  };

  // States — keep every US state + territory (the base map drops AK/HI/PR).
  const statesRaw = read("ne_10m_admin_1_states_provinces.json");
  const states = [];
  for (const f of statesRaw.features) {
    const p = f.properties;
    if (p.iso_a2 !== "US" && p.adm0_a3 !== "USA") continue;
    states.push({ name: p.name, rings: ringsOf(f.geometry) });
  }

  // Lakes — Natural Earth's lakes carry no country code, so clip by bbox.
  const lakesRaw = read("ne_10m_lakes.json");
  const lakes = [];
  for (const f of lakesRaw.features) {
    const rings = ringsOf(f.geometry).filter(ptsTouch);
    if (rings.length) lakes.push({ rings });
  }

  // Roads — clipped to the US box, each with the attributes the built-in
  // map's roads carry (name, kind, level, toll, expressway, alternate name),
  // after the reviewed corrections (scripts/atlas/ne-road-fixes.json).
  const roadFeatures = readRoads(json);
  const roads = [];
  for (const f of roadFeatures) {
    for (const pts of linesOf(f.geometry))
      if (pts.length > 1 && ptsTouch(pts)) roads.push({ ...roadAttributes(f.properties), pts });
  }

  // Cities — Natural Earth populated_places uses UPPERCASE property names.
  const citiesJson = json("ne_10m_populated_places.json");
  const citiesRaw = collection.parse(citiesJson);
  const cities = [];
  for (const f of citiesRaw.features) {
    const p = f.properties;
    if (p.ISO_A2 !== "US" && p.ADM0_A3 !== "USA") continue;
    const [lon, lat] = position.parse(f.geometry.coordinates);
    cities.push({
      lon: round(lon),
      lat: round(lat),
      name: p.NAME || p.NAMEASCII,
      state: p.ADM1NAME,
      pop: p.POP_MAX || p.POP_MIN || 0,
      cap: p.ADM0CAP === 1 ? 1 : undefined,
    });
  }

  // Routing roads: Natural Earth's own geometry, as us-routing.json (every
  // vertex at 5 decimals, MultiLineString parts apart), US roads only
  // (`sov_a3`), over the disc's wider box — Alaska and Hawaii included —
  // with the states and towns the itinerary names (the built-in map's stop
  // at the lower 48: an Alaska route would end its day "near Bellingham").
  const routing = {
    roads: routingRoads(roadFeatures, CLIP),
    // The states and the territories in the box (Puerto Rico: sov_a3 US1).
    states: statesRaw.features
      .filter(
        (f) =>
          (f.properties.iso_a2 === "US" ||
            f.properties.adm0_a3 === "USA" ||
            f.properties.sov_a3 === "US1") &&
          ringsOf(f.geometry).some(ptsTouch),
      )
      .map((f) => ({
        name: f.properties.name,
        abbr: f.properties.postal ?? f.properties.iso_a2,
        rings: polygonsOf(f.geometry).flatMap((poly) =>
          poly.map((ring) => simplify(ring, ITINERARY_STATE_TOL)),
        ),
      })),
    towns: convertTowns(townCollection.parse(citiesJson).features, CLIP),
  };

  /** @type {{bbox: readonly number[], states: unknown[], lakes: unknown[], roads: typeof roads, cities: unknown[], routing: typeof routing, builtFrom: string, counties?: unknown[], secondaryRoads?: unknown[]}} */
  const dataset = { bbox: FRAME_BBOX, states, lakes, roads, cities, routing, builtFrom: dir };

  // Optional TIGER layers (only if present in the source dir).
  const counties = tryRead("tiger_counties.json");
  if (counties) {
    dataset.counties = counties.features.map((f) => ({
      name: f.properties.NAME || f.properties.name,
      state: f.properties.STATEFP || f.properties.state,
      rings: ringsOf(f.geometry),
    }));
  }
  const prisec = tryRead("tiger_prisecroads.json");
  if (prisec) {
    const secondary = [];
    for (const f of prisec.features) {
      const cls = f.properties.MTFCC === "S1100" ? "P" : "S"; // primary vs secondary
      for (const pts of linesOf(f.geometry)) if (pts.length > 1) secondary.push({ pts, cls });
    }
    dataset.secondaryRoads = secondary;
  }
  const places = tryRead("tiger_places.json");
  if (places) {
    for (const f of places.features) {
      const c = f.geometry.type === "Point" ? position.parse(f.geometry.coordinates) : null;
      if (!c) continue;
      dataset.cities.push({
        lon: round(c[0]),
        lat: round(c[1]),
        name: f.properties.NAME || f.properties.name,
        pop: f.properties.pop || 0,
      });
    }
  }
  return dataset;
}

// ── CLI ─────────────────────────────────────────────────────────────────────
async function main() {
  const argv = process.argv.slice(2);
  const fromBase = argv.includes("--from-base");
  const srcIdx = argv.indexOf("--source");
  const outIdx = argv.indexOf("--out");

  let dataset;
  let defaultOut;
  if (fromBase) {
    // Offline fallback: re-shards the in-repo base into the disc layout. Lands
    // in the gitignored _dist so it never clobbers the committed detailed
    // fixture (test-fixtures/atlas-data.iso, built by the --source path).
    dataset = datasetFromBase();
    defaultOut = fileURLToPath(new URL("../data/atlas/_dist/atlas-data-base.iso", import.meta.url));
  } else if (srcIdx !== -1 && argv[srcIdx + 1]) {
    dataset = datasetFromSource(argv[srcIdx + 1]);
    defaultOut = fileURLToPath(new URL("../data/atlas/_dist/atlas-data.iso", import.meta.url));
  } else {
    console.error(
      "usage: bun scripts/build-atlas-data-iso.mjs (--from-base | --source <geojson-dir>) [--out <path>]",
    );
    process.exit(2);
  }

  const files = buildAtlasDiscFiles(dataset);
  const image = buildIso({ volumeLabel: VOLUME_LABEL, files, joliet: true, rockRidge: true });

  const out = outIdx !== -1 && argv[outIdx + 1] ? argv[outIdx + 1] : defaultOut;
  mkdirSync(join(out, ".."), { recursive: true });
  writeFileSync(out, image);

  const meta = z
    .object({ layers: z.record(z.string(), z.number()) })
    .parse(JSON.parse(Buffer.from(await gunzip(files["/meta.json"])).toString()));
  const sha256 = await sha256Hex(image);
  // Digest sidecar — the publish workflow reads { bytes, sha256 } to write the
  // channel pointer (packages/atlas-data/latest.json), exactly like Omnia's.
  writeFileSync(
    `${String(out)}.json`,
    JSON.stringify(
      { bytes: image.length, sha256, version: DISC_VERSION, layers: meta.layers },
      null,
      2,
    ) + "\n",
  );

  const layerSummary = Object.entries(meta.layers)
    .map(([k, v]) => `${k}:${String(v)}`)
    .join("  ");
  console.log("wrote", out, image.length, "bytes");
  console.log("layers", layerSummary);
  console.log("sha256", sha256);
}

// Tiny gunzip for the summary print (avoids pulling a browser helper into Node).
/** @param {Uint8Array} u8 */
async function gunzip(u8) {
  const { gunzipSync } = await import("node:zlib");
  return gunzipSync(Buffer.from(u8));
}

if (import.meta.main) await main();
