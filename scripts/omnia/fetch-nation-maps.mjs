// Offline fetch: country locator/reference maps for the World Nations section
// (#291). The CIA retired the live World Factbook in Feb 2026, so the maps come
// from the Internet Archive's Wayback Machine — keyed by FIPS code (the same
// code as the factbook.json filename). Output goes to data/omnia/nations-maps/
// <fips>.gif, which is gitignored and packed onto the MAIN Omnia disc by
// build-omnia-iso-package.mjs.
//
// This is a BUILD-TIME script (the app never reaches the network) and runs in
// the "Rebuild Omnia disc" workflow, which has open egress. Misses are
// tolerated — a country with no archived map simply ships without one.
//
//   bun scripts/omnia/fetch-nation-maps.mjs
//
// NOTE: web.archive.org binary fetches are blocked by some sandbox egress
// policies; if every fetch 403s, you're in such a sandbox — run this in CI.

import { z } from "zod";
import { parseFactbookProfile, countryName } from "./factbook-profile.js";
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";

const SRC = "data/omnia/_sources/factbook";
const OUT = "data/omnia/nations-maps";
mkdirSync(OUT, { recursive: true });

const UA =
  "yore-omnia-ingest/1.0 (offline reference corpus build; +https://github.com/codebutler/yore)";

// Region-free reference-map path on the old cia.gov site; reliably archived.
/** @param {string} fips */
function originalUrl(fips) {
  return `https://www.cia.gov/library/publications/resources/the-world-factbook/graphics/maps/${fips}-map.gif`;
}

// Ask the Wayback availability API for the closest archived snapshot, then pull
// the raw bytes via the `id_` (identity) modifier so we get the GIF, not a
// rewritten HTML wrapper.
/** @param {string} fips */
async function fetchMap(fips) {
  const orig = originalUrl(fips);
  const api = `https://archive.org/wayback/available?url=${encodeURIComponent(orig)}`;
  const meta = z
    .object({
      archived_snapshots: z
        .object({
          closest: z
            .object({ available: z.boolean(), status: z.string(), url: z.string() })
            .nullish(),
        })
        .nullish(),
    })
    .parse(await (await fetch(api, { headers: { "User-Agent": UA } })).json());
  const snap = meta.archived_snapshots?.closest;
  if (!snap?.available || snap.status !== "200") return "none";
  const raw = snap.url.replace(/\/web\/(\d+)\//, "/web/$1id_/");
  const res = await fetch(raw, { headers: { "User-Agent": UA } });
  if (!res.ok) return `http ${String(res.status)}`;
  const buf = new Uint8Array(await res.arrayBuffer());
  // Validate the GIF magic ("GIF8") so we never persist a Wayback error page.
  if (buf.length < 6 || buf[0] !== 0x47 || buf[1] !== 0x49 || buf[2] !== 0x46) return "not-gif";
  writeFileSync(`${OUT}/${fips}.gif`, buf);
  return "ok";
}

const codes = [];
for (const region of readdirSync(SRC)) {
  let files;
  try {
    files = readdirSync(`${SRC}/${region}`);
  } catch {
    continue;
  }
  for (const f of files) {
    if (!f.endsWith(".json")) continue;
    const fips = f.replace(/\.json$/, "");
    // Only countries with a real profile (named) — mirror the ingest's filter.
    try {
      const d = parseFactbookProfile(readFileSync(`${SRC}/${region}/${f}`, "utf8"));
      if (!countryName(d)) continue;
    } catch {
      continue;
    }
    codes.push(fips);
  }
}

let ok = 0;
let cached = 0;
const missing = [];
for (const fips of codes) {
  if (existsSync(`${OUT}/${fips}.gif`)) {
    cached++;
    continue;
  }
  try {
    const r = await fetchMap(fips);
    if (r === "ok") ok++;
    else missing.push(`${fips}:${r}`);
  } catch (err) {
    missing.push(`${fips}:${String(err)}`);
  }
}
console.log(
  `maps: ${String(ok)} fetched, ${String(cached)} cached, ${String(missing.length)} missing of ${String(codes.length)}`,
);
if (missing.length) console.log("missing:", missing.join(", "));
