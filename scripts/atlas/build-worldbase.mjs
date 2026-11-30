// scripts/atlas/build-worldbase.mjs
// Builds apps/atlas/world.json — the simple GLOBAL boundaries layer bundled
// into the Atlas base map. Whole-world land / country borders / lakes / rivers
// from Natural Earth 1:110m public-domain GeoJSON (the standard "simple" scale),
// simplified + quantized. ~300KB, always loaded, no disc.
//
// This is the cheap always-there land/water backdrop. The DETAILED, sharpen-on-
// zoom coastline/lakes/rivers is a separate on-demand streaming disc addon
// (scripts/atlas/build-terrain-disc.mjs) — this file is only the simple base.
//
// The US states / roads / cities detail still lives in us.json and draws on top;
// world.json just replaces the crude coastline-from-state-polygons + adds global
// context and rivers (which the base map never had).
//
//   Fetch + build:
//     bun scripts/atlas/build-worldbase.mjs        → apps/atlas/world.json
//     bun scripts/atlas/build-worldbase.mjs --src <dir>   (reuse downloads)
//
// Natural Earth is public domain (naturalearthdata.com) — free to vendor.

import { writeFileSync, readFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
const position = z.tuple([z.number(), z.number()]).rest(z.number());
const polygon = z.array(z.array(position));
const polygonGeometry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Polygon"), coordinates: polygon }),
  z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(polygon) }),
]);
const lineGeometry = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("LineString"), coordinates: z.array(position) }),
  z.looseObject({ type: z.literal("MultiLineString"), coordinates: z.array(z.array(position)) }),
]);
const collection = z.object({ features: z.array(z.object({ geometry: z.unknown() })).optional() });
/** @typedef {[number,number,...number[]]} Position */

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "../../apps/atlas/world.json");
const BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson";

/** @param {number} n */
const round = (n) => Math.round(n * 1000) / 1000; // ~110m — invisible at 110m scale

// Perpendicular-distance (Douglas-Peucker) line simplification on [lon,lat].
// Same algorithm as build-mapdata.mjs; light tolerance (110m is already coarse).
/** @param {Position[]} points
 * @param {number} tol
 * @returns {Position[]} */
function simplify(points, tol) {
  if (points.length < 3) return points;
  const sqTol = tol * tol;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  /** @type {[number,number][]} */
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const segment = stack.pop();
    if (!segment) throw new Error("Missing world-map simplification segment");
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

/** @param {string} dir
 * @param {string} name */
async function fetchSource(dir, name) {
  const dest = join(dir, `${name}.geojson`);
  if (existsSync(dest)) return dest;
  process.stdout.write(`  fetching ${name}… `);
  const resp = await fetch(`${BASE}/${name}.geojson`);
  if (!resp.ok) throw new Error(`${name}: HTTP ${String(resp.status)}`);
  writeFileSync(dest, Buffer.from(await resp.arrayBuffer()));
  console.log("ok");
  return dest;
}

// Extract every polygon ring from a feature collection, simplified. Returns
// [{ rings:[[[lon,lat]…]…] }] — one entry per feature (Multi-polygons keep
// their rings grouped so evenodd fill punches holes correctly).
/** @param {unknown} input
 * @param {number} tol */
function polygons(input, tol) {
  const out = [];
  for (const f of collection.parse(input).features || []) {
    if (!f.geometry) continue;
    const geometry = polygonGeometry.parse(f.geometry);
    const polys = geometry.type === "MultiPolygon" ? geometry.coordinates : [geometry.coordinates];
    const rings = [];
    for (const poly of polys)
      for (const ring of poly) {
        const s = simplify(ring, tol);
        if (s.length >= 4) rings.push(s);
      }
    if (rings.length) out.push({ rings });
  }
  return out;
}

// Extract line features (rivers), simplified → [{ pts:[[lon,lat]…] }].
/** @param {unknown} input
 * @param {number} tol */
function lines(input, tol) {
  const out = [];
  for (const f of collection.parse(input).features || []) {
    if (!f.geometry) continue;
    const geometry = lineGeometry.parse(f.geometry);
    const segs =
      geometry.type === "MultiLineString" ? geometry.coordinates : [geometry.coordinates];
    for (const seg of segs) {
      const pts = simplify(seg, tol);
      if (pts.length >= 2) out.push({ pts });
    }
  }
  return out;
}

async function main() {
  const srcArg = process.argv.indexOf("--src");
  const srcDir =
    srcArg >= 0 ? process.argv[srcArg + 1] : mkdtempSync(join(tmpdir(), "atlas-world-"));
  if (!srcDir) throw new Error("--src requires a directory");
  mkdirSync(srcDir, { recursive: true });
  /** @param {string} n
   * @returns {Promise<unknown>} */
  const read = async (n) => JSON.parse(readFileSync(await fetchSource(srcDir, n), "utf8"));

  const land = polygons(await read("ne_110m_land"), 0.05);
  const countries = polygons(await read("ne_110m_admin_0_countries"), 0.05);
  // At 110m the five inhabited US territories have one island: Puerto Rico
  // proper. Replace its coarse ring in both layers and bring in the outlying
  // islands at a scale where the roads have a visible land backdrop.
  const territories = new Set(["ASM", "GUM", "MNP", "PRI", "VIR"]);
  const detailed = z
    .object({
      features: z.array(
        z.object({ properties: z.object({ ADM0_A3: z.string() }), geometry: z.unknown() }),
      ),
    })
    .parse(await read("ne_10m_admin_0_countries"));
  const islands = polygons(
    { features: detailed.features.filter((f) => territories.has(f.properties.ADM0_A3)) },
    0.0005,
  );
  if (islands.length !== territories.size)
    throw new Error("Missing Natural Earth territory geometry");
  for (const layer of [land, countries]) {
    const coarse = layer.findIndex(
      (f) =>
        f.rings.length === 1 &&
        f.rings[0]?.every(([lon, lat]) => lon > -67.4 && lon < -65.5 && lat > 17.8 && lat < 18.6),
    );
    if (coarse < 0) throw new Error("Expected Puerto Rico in the 110m layer");
    layer.splice(coarse, 1, ...islands);
  }
  const lakes = polygons(await read("ne_110m_lakes"), 0.03);
  const rivers = lines(await read("ne_110m_rivers_lake_centerlines"), 0.03);

  const out = { land, countries, lakes, rivers };
  writeFileSync(OUT, JSON.stringify(out));
  const kb = (readFileSync(OUT).length / 1024).toFixed(0);
  console.log(
    `\n${OUT}\n  land ${String(land.length)}, countries ${String(countries.length)}, lakes ${String(lakes.length)}, rivers ${String(rivers.length)} — ${kb}KB`,
  );
}

main().catch(
  /** @param {unknown} e */ (e) => {
    console.error(e);
    process.exit(1);
  },
);
