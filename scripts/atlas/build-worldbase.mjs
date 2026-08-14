// scripts/atlas/build-worldbase.mjs
// Builds js/apps/atlas/world.json — the simple GLOBAL boundaries layer bundled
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
//     bun scripts/atlas/build-worldbase.mjs        → js/apps/atlas/world.json
//     bun scripts/atlas/build-worldbase.mjs --src <dir>   (reuse downloads)
//
// Natural Earth is public domain (naturalearthdata.com) — free to vendor.

// @ts-nocheck — build-time Node script (fs/fetch; not part of the browser SDK).
import { writeFileSync, readFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "../../js/apps/atlas/world.json");
const BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson";

const round = (n) => Math.round(n * 1000) / 1000; // ~110m — invisible at 110m scale

// Perpendicular-distance (Douglas-Peucker) line simplification on [lon,lat].
// Same algorithm as build-mapdata.mjs; light tolerance (110m is already coarse).
function simplify(points, tol) {
  if (points.length < 3) return points;
  const sqTol = tol * tol;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxSq = 0;
    let idx = 0;
    const [ax, ay] = points[first];
    const [bx, by] = points[last];
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    for (let i = first + 1; i < last; i++) {
      const [px, py] = points[i];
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
  const out = [];
  for (let i = 0; i < points.length; i++)
    if (keep[i]) out.push([round(points[i][0]), round(points[i][1])]);
  return out;
}

async function fetchSource(dir, name) {
  const dest = join(dir, `${name}.geojson`);
  if (existsSync(dest)) return dest;
  process.stdout.write(`  fetching ${name}… `);
  const resp = await fetch(`${BASE}/${name}.geojson`);
  if (!resp.ok) throw new Error(`${name}: HTTP ${resp.status}`);
  writeFileSync(dest, Buffer.from(await resp.arrayBuffer()));
  console.log("ok");
  return dest;
}

// Extract every polygon ring from a feature collection, simplified. Returns
// [{ rings:[[[lon,lat]…]…] }] — one entry per feature (Multi-polygons keep
// their rings grouped so evenodd fill punches holes correctly).
function polygons(gj, tol) {
  const out = [];
  for (const f of gj.features || []) {
    if (!f.geometry) continue;
    const polys =
      f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [f.geometry.coordinates];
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
function lines(gj, tol) {
  const out = [];
  for (const f of gj.features || []) {
    if (!f.geometry) continue;
    const segs =
      f.geometry.type === "MultiLineString" ? f.geometry.coordinates : [f.geometry.coordinates];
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
  mkdirSync(srcDir, { recursive: true });
  const read = async (n) => JSON.parse(readFileSync(await fetchSource(srcDir, n), "utf8"));

  const land = polygons(await read("ne_110m_land"), 0.05);
  const countries = polygons(await read("ne_110m_admin_0_countries"), 0.05);
  const lakes = polygons(await read("ne_110m_lakes"), 0.03);
  const rivers = lines(await read("ne_110m_rivers_lake_centerlines"), 0.03);

  const out = { land, countries, lakes, rivers };
  writeFileSync(OUT, JSON.stringify(out));
  const kb = (readFileSync(OUT).length / 1024).toFixed(0);
  console.log(
    `\n${OUT}\n  land ${land.length}, countries ${countries.length}, lakes ${lakes.length}, rivers ${rivers.length} — ${kb}KB`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
