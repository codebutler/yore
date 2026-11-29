// National Register of Historic Places points (spec ruling 4): the NPS
// `cultural_resources/nrhp_locations` MapServer layer 0, fetched in pages
// (fetch.mjs) and stored as one JSON file of the pages' features. This turns
// them into Places rows of class "Historic site":
//
// - `STATUS` "Removed" is dropped (no longer listed);
// - the id is the NRIS reference number's digits (a letter prefix such as
//   "SG" dropped); a second row with an id already read is dropped;
// - the year is `CertDate`'s (the certification, "1984-04-"), 0 when blank;
// - the state is its full name, upper case, mapped to the USPS code; a state
//   outside the 50, DC and Puerto Rico is dropped;
// - a point with no geometry never plots and is counted; a polygon (layer 1,
//   a district or a large site) is placed at its box's centre. Points come
//   first, so a property mapped both ways keeps its point.
//
// Pure and headless.

import type { PlaceRow } from "../../../apps/atlas/places/format.ts";
import { STATE_ABBR } from "../../../apps/atlas/states.ts";

/** The attributes fetch.mjs asks for. */
export const NRHP_FIELDS = [
  "NRIS_Refnum",
  "RESNAME",
  "County",
  "State",
  "CertDate",
  "Is_NHL",
  "STATUS",
] as const;

export interface NrhpFeature {
  attributes: Record<string, string | number | null>;
  /** A point, or (layer 1) a polygon's rings. */
  geometry?: { x?: number; y?: number; rings?: number[][][] } | null;
}

/** A feature's point: the point itself, or the centre of a polygon's box. */
export function nrhpPoint(g: NrhpFeature["geometry"]): [number, number] | null {
  if (!g) return null;
  if (typeof g.x === "number" && typeof g.y === "number") {
    return Number.isFinite(g.x) && Number.isFinite(g.y) ? [g.x, g.y] : null;
  }
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const ring of g.rings ?? [])
    for (const [x, y] of ring as [number, number][]) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      w = Math.min(w, x);
      s = Math.min(s, y);
      e = Math.max(e, x);
      n = Math.max(n, y);
    }
  return w <= e ? [(w + e) / 2, (s + n) / 2] : null;
}

export interface NrhpRead {
  rows: PlaceRow[];
  read: number;
  removed: number;
  duplicate: number;
  noCoords: number;
  otherState: number;
  noYear: number;
}

const UPPER_ABBR = new Map(Object.entries(STATE_ABBR).map(([k, v]) => [k.toUpperCase(), v]));

const text = (v: string | number | null | undefined): string =>
  v === null || v === undefined ? "" : String(v).trim();

/** The features as rows; `states` keeps only those USPS codes when given. */
export function readNrhp(features: readonly NrhpFeature[], states?: ReadonlySet<string>): NrhpRead {
  const out: NrhpRead = {
    rows: [],
    read: 0,
    removed: 0,
    duplicate: 0,
    noCoords: 0,
    otherState: 0,
    noYear: 0,
  };
  const seen = new Set<number>();
  for (const f of features) {
    out.read++;
    const a = f.attributes;
    for (const k of NRHP_FIELDS)
      if (!(k in a)) throw new Error(`nrhp: a feature lacks ${k}: ${JSON.stringify(a)}`);
    if (text(a["STATUS"]) === "Removed") {
      out.removed++;
      continue;
    }
    const st = UPPER_ABBR.get(text(a["State"]).toUpperCase());
    if (!st) {
      out.otherState++;
      continue;
    }
    if (states && !states.has(st)) continue;
    const digits = text(a["NRIS_Refnum"]).replace(/\D/g, "");
    const id = Number(digits);
    if (!digits || !Number.isSafeInteger(id))
      throw new Error(`nrhp: refnum ${text(a["NRIS_Refnum"])} has no number`);
    if (seen.has(id)) {
      out.duplicate++;
      continue;
    }
    const at = nrhpPoint(f.geometry);
    if (!at) {
      out.noCoords++;
      continue;
    }
    const [x, y] = at;
    seen.add(id);
    const m = /^(\d{4})/.exec(text(a["CertDate"]));
    const year = m ? Number(m[1]) : 0;
    if (!year) out.noYear++;
    out.rows.push({
      id,
      name: text(a["RESNAME"]),
      cls: "Historic site",
      state: st,
      county: text(a["County"]),
      lon: x,
      lat: y,
      elev: null,
      pop: 0,
      year,
      // "X" marks a National Historic Landmark (the only value besides null).
      nhl: text(a["Is_NHL"]).toUpperCase() === "X",
    });
  }
  return out;
}
