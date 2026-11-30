// The Businesses disc's queries over decoded tiles (businesses-worker.ts runs
// them; pure and headless, bun-tested): which entries a map year shows, the
// marks for the view, Find's search near the map's centre, What's Here?'s
// nearest business, and the card. No node: imports.

import { haversineMeters } from "../network.ts";
import type { Hit } from "../search-index.ts";
import {
  BUSINESS_CATEGORIES,
  BUSINESS_YEARS,
  OTHER_CATEGORY,
  PRECISIONS,
  SOURCES,
  categoryOfSic,
  headingOf,
  shownYear,
  tileBox,
  yearBit,
  yearsLabel,
  yearsOf,
  type BusinessRow,
  type BusinessesMeta,
  type TileEntry,
} from "./format.ts";

/** A mark on the map: lon, lat (degrees), category index, name. */
export type BizMark = [number, number, number, string];

/** Marks drawn at most per view. */
export const MARK_LIMIT = 4000;

/** The tiles whose bounds meet a box [w, s, e, n] (degrees). */
export function tilesInBox(dir: readonly TileEntry[], box: readonly number[]): number[] {
  const [w = 0, s = 0, e = 0, n = 0] = box;
  const out: number[] = [];
  for (const [i, t] of dir.entries()) {
    const [tw, ts, te, tn] = tileBox(t);
    if (te >= w && tw <= e && tn >= s && ts <= n) out.push(i);
  }
  return out;
}

/** Whether a map of `year` shows the entry (its state's shown listing year is among its years). */
export function shownAt(
  r: BusinessRow,
  year: number | null,
  meta: Pick<BusinessesMeta, "coverage">,
): boolean {
  const y = shownYear(year, r.st, meta.coverage);
  return y !== null && (r.years & yearBit(y)) !== 0;
}

export const bizId = (tile: number, row: number) => `biz:${String(tile)}:${String(row)}`;
export function parseBizId(id: string): { tile: number; row: number } | null {
  const m = /^biz:(\d+):(\d+)$/.exec(id);
  return m ? { tile: Number(m[1]), row: Number(m[2]) } : null;
}

/** A loaded tile's rows, by directory index. */
export type LoadedTiles = ReadonlyMap<number, readonly BusinessRow[]>;

/** The marks a map of `year` shows in a box, thinned evenly over it when over the limit. */
export function marksInBox(
  tiles: LoadedTiles,
  box: readonly number[],
  year: number | null,
  meta: Pick<BusinessesMeta, "coverage">,
  limit = MARK_LIMIT,
): BizMark[] {
  const [w = 0, s = 0, e = 0, n = 0] = box;
  const out: BizMark[] = [];
  for (const rows of tiles.values())
    for (const r of rows) {
      const lon = r.lon / 1e5;
      const lat = r.lat / 1e5;
      if (lon < w || lon > e || lat < s || lat > n || !shownAt(r, year, meta)) continue;
      out.push([lon, lat, categoryOfSic(r.sic), r.name]);
    }
  if (out.length <= limit) return out;
  // Too many to draw (a downtown): thin them evenly over the box — a grid
  // of THIN_CELLS a side, one mark from each cell in turn — so the whole
  // screen keeps its texture rather than one dense patch.
  const cells = new Map<number, BizMark[]>();
  const cw = (e - w) / THIN_CELLS || 1;
  const ch = (n - s) / THIN_CELLS || 1;
  for (const m of out) {
    const k =
      Math.min(THIN_CELLS - 1, Math.floor((m[1] - s) / ch)) * THIN_CELLS +
      Math.min(THIN_CELLS - 1, Math.floor((m[0] - w) / cw));
    const c = cells.get(k);
    if (c) c.push(m);
    else cells.set(k, [m]);
  }
  const lists = [...cells.entries()].sort((x, y) => x[0] - y[0]).map(([, c]) => c);
  const kept: BizMark[] = [];
  for (let round = 0; kept.length < limit; round++) {
    let any = false;
    for (const c of lists) {
      const m = c[round];
      if (!m) continue;
      any = true;
      kept.push(m);
      if (kept.length >= limit) break;
    }
    if (!any) break;
  }
  // Nearest the middle first: the label placer names the first it can fit.
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  const d = (m: BizMark) => (m[0] - cx) ** 2 + (m[1] - cy) ** 2;
  return kept.sort((x, y) => d(x) - d(y));
}

/** The thinning grid's cells a side. */
const THIN_CELLS = 64;

/** A query's words, folded. */
function words(q: string): string[] {
  return q
    .toUpperCase()
    .replace(/[^A-Z0-9& ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** The category a whole query names ("restaurants", "gas station"), or null. */
export function categoryOfQuery(query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  for (const [i, c] of BUSINESS_CATEGORIES.entries()) if (c.words.includes(q)) return i;
  return null;
}

/** Half the side of the box Go To fits around a business, degrees (a few blocks). */
const HIT_EXTENT_DEG = 0.003;

export interface BusinessSearch {
  query: string;
  center: [number, number];
  /** The map's year (null: a modern map, where every listing year is searched). */
  year: number | null;
  limit: number;
}

export interface BusinessAnswer {
  hits: (Hit & { years: number[] })[];
  total: number;
  category: string | null;
}

/**
 * Find's Businesses group (spec ruling 9): businesses near the map's centre
 * whose name has every query word as a word prefix, or whose SIC heading
 * holds the query, or — a query naming a category — every business of that
 * category; on a year's map only those listed in the year it shows. Nearest
 * first. `tiles` are the loaded tiles around the centre.
 */
export function searchBusinesses(
  tiles: LoadedTiles,
  meta: BusinessesMeta,
  s: BusinessSearch,
): BusinessAnswer {
  const qw = words(s.query);
  if (!qw.length) return { hits: [], total: 0, category: null };
  const cat = categoryOfQuery(s.query);
  const phrase = s.query.trim().toUpperCase();
  const found: { hit: Hit; years: number; d: number }[] = [];
  for (const [ti, rows] of tiles)
    for (const [ri, r] of rows.entries()) {
      if (s.year !== null && !shownAt(r, s.year, meta)) continue;
      let ok: boolean;
      if (cat !== null) ok = categoryOfSic(r.sic) === cat;
      else {
        const nw = words(r.name);
        ok = qw.every((w) => nw.some((x) => x.startsWith(w)));
        if (!ok && phrase.length >= 4) ok = headingOf(r.sic, meta).toUpperCase().includes(phrase);
      }
      if (!ok) continue;
      const lon = r.lon / 1e5;
      const lat = r.lat / 1e5;
      const heading = headingOf(r.sic, meta);
      found.push({
        years: r.years,
        d: haversineMeters(lon, lat, s.center[0], s.center[1]),
        hit: {
          id: bizId(ti, ri),
          label: r.name,
          detail: [heading, `${r.city}, ${r.st}`, s.year === null ? yearsLabel(r.years) : ""]
            .filter(Boolean)
            .join(" · "),
          marks: [],
          lon,
          lat,
          extent: [
            lon - HIT_EXTENT_DEG,
            lat - HIT_EXTENT_DEG,
            lon + HIT_EXTENT_DEG,
            lat + HIT_EXTENT_DEG,
          ],
        },
      });
    }
  found.sort((a, b) => a.d - b.d || (a.hit.label < b.hit.label ? -1 : 1));
  return {
    hits: found.slice(0, s.limit).map(({ hit, years }) => ({ ...hit, years: yearsOf(years) })),
    total: found.length,
    category: cat === null ? null : (BUSINESS_CATEGORIES[cat]?.label ?? null),
  };
}

/** What's Here? finds a business at most this far from the point, metres. */
export const HERE_METERS = 60;

/** The business nearest a point a map of `year` shows, within HERE_METERS. */
export function nearestBusiness(
  tiles: LoadedTiles,
  meta: BusinessesMeta,
  lon: number,
  lat: number,
  year: number | null,
): { tile: number; row: number } | null {
  let best: { tile: number; row: number } | null = null;
  let bestD = HERE_METERS;
  for (const [ti, rows] of tiles)
    for (const [ri, r] of rows.entries()) {
      if (!shownAt(r, year, meta)) continue;
      const d = haversineMeters(r.lon / 1e5, r.lat / 1e5, lon, lat);
      if (d <= bestD) {
        bestD = d;
        best = { tile: ti, row: ri };
      }
    }
  return best;
}

/** A business card's facts (panels/place-card.ts shows them). */
export interface BusinessCard {
  name: string;
  /** The SIC heading, else the category ("Restaurants"). */
  heading: string;
  category: string;
  address: string;
  /** "Middletown, CT 06457". */
  where: string;
  /** "(860) 347-1234", or "". */
  phone: string;
  fax?: string;
  /** "Listed 1995, 1997–2000". */
  listed: string;
  /** Years whose discs do not cover the state ("1998 has no listings for CT"), or "". */
  gap: string;
  /** "Placed by address on the 1992 street map", … */
  placed: string;
  /** "Listed since 03/1988", or "". */
  since: string;
}

export function formatPhone(p: string): string {
  return p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : "";
}

const PLACED: Readonly<Record<string, string>> = {
  interpolated: "Placed by address",
  street: "Placed at the street's middle",
  zip: "Placed at the ZIP code's centre",
  zip4: "Placed by its ZIP+4",
};

const OWN_PLACED: Readonly<Record<string, string>> = {
  interpolated: "at the address",
  street: "at its ZIP+4 block",
  zip: "at the ZIP code's centre",
};

export function cardOfBusiness(r: BusinessRow, meta: BusinessesMeta): BusinessCard {
  const cat = categoryOfSic(r.sic);
  const heading = headingOf(r.sic, meta);
  const prec = PRECISIONS[r.prec] ?? "zip";
  const source = SOURCES[r.src] ?? 1992;
  const missing = (meta.coverage[r.st] ? BUSINESS_YEARS : []).filter(
    (y) => !(meta.coverage[r.st] ?? []).some((c) => c === y),
  );
  return {
    name: r.name,
    heading: heading || (cat === OTHER_CATEGORY ? "" : (BUSINESS_CATEGORIES[cat]?.label ?? "")),
    category: BUSINESS_CATEGORIES[cat]?.label ?? "Other",
    address: r.street,
    where: `${r.city}, ${r.st} ${r.zip}`.trim(),
    phone: formatPhone(r.phone),
    ...(r.fax ? { fax: formatPhone(r.fax) } : {}),
    listed: `Listed ${yearsLabel(r.years)}`,
    gap: missing.length
      ? `${missing.map(String).join(", ")} ${missing.length === 1 ? "has" : "have"} no listings for ${r.st}`
      : "",
    placed:
      typeof source === "number"
        ? `${PLACED[prec] ?? ""} on the ${String(source)} street map`
        : `Placed by ${source}, ${OWN_PLACED[prec] ?? ""}`,
    since: r.since ? `Listed since ${r.since}` : "",
  };
}
