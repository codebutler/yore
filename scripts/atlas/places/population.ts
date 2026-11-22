// Populations for GNIS populated places from the 2010 Census gazetteer
// (Gaz_places_national.txt: tab-delimited, POP10). Spec ruling 5: the
// gazetteer's ANSICODE points at GNIS's Civil and Census features, never the
// Populated Place, so the join is by name and distance:
//
// - a gazetteer place's name loses its LSAD words ("Middletown city" →
//   "Middletown", "Abanda CDP" → "Abanda") and is case folded;
// - it joins the GNIS Populated Place of that name in the same state whose
//   point is within JOIN_KM of the gazetteer's internal point, the nearest;
// - two candidates at the same distance, or none, join nothing;
// - a GNIS place two gazetteer places reach keeps the nearer one's.
//
// Pure and headless.

import { atIndex } from "../../../apps/atlas/must.ts";
import type { PlaceRow } from "../../../apps/atlas/places/format.ts";

export const JOIN_KM = 15;

export interface GazPlace {
  state: string;
  name: string;
  pop: number;
  lon: number;
  lat: number;
}

const GAZ_HEADER = [
  "USPS",
  "GEOID",
  "ANSICODE",
  "NAME",
  "LSAD",
  "FUNCSTAT",
  "POP10",
  "HU10",
  "ALAND",
  "AWATER",
  "ALAND_SQMI",
  "AWATER_SQMI",
  "INTPTLAT",
  "INTPTLONG",
];

/** The 2010 gazetteer's rows. The header must be the 2010 list. */
export function readGazetteer(text: string): GazPlace[] {
  const lines = text.split(/\r?\n/);
  const head = (lines[0] ?? "").split("\t").map((h) => h.trim());
  if (head.length !== GAZ_HEADER.length || head.some((h, i) => h !== GAZ_HEADER[i]))
    throw new Error(`gazetteer: header is not the 2010 list (${head.join(" ")})`);
  const out: GazPlace[] = [];
  for (let n = 1; n < lines.length; n++) {
    const line = lines[n] ?? "";
    if (line.trim() === "") continue;
    const f = line.split("\t").map((s) => s.trim());
    if (f.length !== GAZ_HEADER.length)
      throw new Error(`gazetteer: line ${String(n + 1)} has ${String(f.length)} fields`);
    const pop = Number(f[6]);
    const lat = Number(f[12]);
    const lon = Number(f[13]);
    if (![pop, lat, lon].every(Number.isFinite))
      throw new Error(`gazetteer: line ${String(n + 1)} has a bad number`);
    out.push({ state: f[0] ?? "", name: f[3] ?? "", pop, lon, lat });
  }
  return out;
}

const LSAD_WORDS =
  /\s+(CDP|city|town|village|borough|municipality|comunidad|zona urbana|urban county|city and borough|unified government|consolidated government|metropolitan government|metro government|corporation|plantation)$/i;

/** A gazetteer name without its LSAD words, case folded. */
export function gazName(name: string): string {
  let s = name.replace(/\s+\(balance\)$/i, "");
  for (let i = 0; i < 3; i++) {
    const next = s.replace(LSAD_WORDS, "");
    if (next === s) break;
    s = next;
  }
  return s.trim().toLowerCase();
}

function km(aLon: number, aLat: number, bLon: number, bLat: number): number {
  const r = Math.PI / 180;
  const x = (bLon - aLon) * r * Math.cos(((aLat + bLat) / 2) * r);
  const y = (bLat - aLat) * r;
  return Math.hypot(x, y) * 6371;
}

export interface JoinStats {
  gazetteer: number;
  joined: number;
  /** Gazetteer places with no GNIS place of their name within JOIN_KM. */
  unmatched: number;
  /** Gazetteer places with two equally near candidates. */
  ambiguous: number;
}

/** Sets `pop` on the GNIS Populated Place rows the gazetteer joins. */
export function joinPopulation(rows: PlaceRow[], gaz: readonly GazPlace[]): JoinStats {
  const towns = new Map<string, number[]>();
  rows.forEach((r, i) => {
    if (r.cls !== "Populated Place") return;
    const key = `${r.state}|${r.name.toLowerCase()}`;
    const list = towns.get(key);
    if (list) list.push(i);
    else towns.set(key, [i]);
  });
  const best = new Map<number, { d: number; pop: number }>();
  const stats: JoinStats = { gazetteer: gaz.length, joined: 0, unmatched: 0, ambiguous: 0 };
  for (const g of gaz) {
    const list = towns.get(`${g.state}|${gazName(g.name)}`) ?? [];
    let pick = -1;
    let d0 = Infinity;
    let tie = false;
    for (const i of list) {
      const r = atIndex(rows, i);
      const d = km(g.lon, g.lat, r.lon, r.lat);
      if (d > JOIN_KM) continue;
      if (Math.abs(d - d0) < 0.001) tie = true;
      else if (d < d0) {
        d0 = d;
        pick = i;
        tie = false;
      }
    }
    if (pick < 0) {
      stats.unmatched++;
      continue;
    }
    if (tie) {
      stats.ambiguous++;
      continue;
    }
    const had = best.get(pick);
    if (!had || d0 < had.d) best.set(pick, { d: d0, pop: g.pop });
  }
  for (const [i, b] of best) atIndex(rows, i).pop = b.pop;
  stats.joined = best.size;
  return stats;
}
