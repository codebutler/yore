// Offline fetch: country flag SVGs for the World Nations section (#291).
//
// Source: flagcdn.com (public-domain flag SVGs, keyed by ISO 3166-1 alpha-2).
// We map each Factbook country (keyed by its FIPS code = the factbook.json
// filename) to an ISO code via its ccTLD ("Internet country code"), with a few
// documented exceptions, and write the SVG to data/omnia/nations-flags/
// <fips>.svg. This is a BUILD-TIME script (the app never reaches the network);
// the output is gitignored and packed onto the MAIN Omnia disc by
// build-omnia-iso-package.mjs — derived content kept out of the repo, like the
// EB1911 plates and the Wayback maps.
//
//   bun scripts/omnia/fetch-nation-flags.mjs

import { parseFactbookProfile, internetCountryCode } from "./factbook-profile.js";
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";

const SRC = "data/omnia/_sources/factbook";
const OUT = "data/omnia/nations-flags";
mkdirSync(OUT, { recursive: true });

// ccTLD → ISO alpha-2 exceptions (where the country-code TLD differs from the
// ISO 3166-1 alpha-2 that flagcdn keys on).
/** @type {Record<string,string | undefined>} */
const TLD_TO_ISO = { uk: "gb" };
// FIPS → ISO for inhabited entities whose Factbook record has no usable ccTLD
// but do have a distinct flag on flagcdn.
/** @type {Record<string,string | undefined>} */
const FIPS_TO_ISO = {
  ks: "xk", // Kosovo (.xk informal)
};

/** @param {string} fipsCode @param {unknown} d */
function isoFor(fipsCode, d) {
  if (FIPS_TO_ISO[fipsCode]) return FIPS_TO_ISO[fipsCode];
  const raw = internetCountryCode(d);
  const m = raw.match(/\.([a-z]{2})\b/i); // first ".xx" token (France lists many)
  if (!m) return null;
  const tld = m[1].toLowerCase();
  return TLD_TO_ISO[tld] || tld;
}

const regions = readdirSync(SRC).filter((r) => {
  try {
    return readdirSync(`${SRC}/${r}`).some(/** @param {string} f */ (f) => f.endsWith(".json"));
  } catch {
    return false;
  }
});

let ok = 0;
let skip = 0;
const missing = [];
for (const region of regions) {
  for (const file of readdirSync(`${SRC}/${region}`).filter(
    /** @param {string} f */ (f) => f.endsWith(".json"),
  )) {
    const fips = file.replace(/\.json$/, "");
    const dest = `${OUT}/${fips}.svg`;
    if (existsSync(dest)) {
      ok++;
      continue;
    }
    let d;
    try {
      d = parseFactbookProfile(readFileSync(`${SRC}/${region}/${file}`, "utf8"));
    } catch {
      continue;
    }
    const iso = isoFor(fips, d);
    if (!iso) {
      skip++;
      continue;
    }
    const url = `https://flagcdn.com/${iso}.svg`;
    let res;
    try {
      res = await fetch(url);
    } catch (err) {
      missing.push(`${fips}/${iso} (${String(err)})`);
      continue;
    }
    if (!res.ok) {
      missing.push(`${fips}/${iso} (HTTP ${String(res.status)})`);
      continue;
    }
    const svg = await res.text();
    writeFileSync(dest, svg);
    ok++;
  }
}
console.log(`flags: ${String(ok)} written/present, ${String(skip)} skipped (no ccTLD)`);
if (missing.length) console.log(`missing (${String(missing.length)}):`, missing.join(", "));
