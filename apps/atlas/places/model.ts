// What the places worker answers, as pure functions over the decoded disc
// (format.ts): Find's Places group (by name, or a whole category), points of
// interest in a box, the feature a card describes, and the route's
// elevation profile. Headless and bun-tested; places-worker.ts only loads
// the files and answers messages.

import { atIndex } from "../must.ts";
import { fuzzyMatch } from "../../../sdk/std/fuzzy.ts";
import { routeDetail, segMiles, type AlongRoute } from "./along-route.ts";
import {
  FLAG_NHL,
  MODERN_YEAR,
  NO_ELEV,
  PARKS_PUBLISHED_YEAR,
  POI_KINDS,
  classOf,
  type ParksTable,
  type PlacesTable,
  type PoiKind,
} from "./format.ts";

const FT = 3.28084;
/** Grid cells per degree of the spatial index. */
const CELL = 4;

export interface PlacesIndex {
  table: PlacesTable;
  /** Rows by 1/CELL° cell. */
  grid: Map<number, number[]>;
  /** Rows by class index. */
  byClass: number[][];
}

const cellKey = (cx: number, cy: number) => cx * 100_000 + cy;

export function buildPlacesIndex(table: PlacesTable): PlacesIndex {
  const grid = new Map<number, number[]>();
  const byClass: number[][] = table.classes.map(() => []);
  for (let i = 0; i < table.count; i++) {
    const k = cellKey(
      Math.floor(atIndex(table.lon, i) * CELL),
      Math.floor(atIndex(table.lat, i) * CELL),
    );
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
    atIndex(byClass, atIndex(table.cls, i)).push(i);
  }
  return { table, grid, byClass };
}

/**
 * Whether row `i` shows on a map of `year` (null: a modern map — built-in,
 * Detailed). Spec ruling 10: a modern POI (GNIS 2021) only from 2021; a
 * historic site once listed (one with no year only from 2021); natural
 * features always.
 */
export function shownIn(t: PlacesTable, i: number, year: number | null): boolean {
  if (year === null || year >= MODERN_YEAR) return true;
  const c = classOf(t, i);
  if (c.poi === "historic") {
    const listed = atIndex(t.year, i);
    return listed > 0 && listed <= year;
  }
  return !c.modern;
}

/** "Middlesex County", "Orleans Parish"; Alaska's and Puerto Rico's names stand alone. */
export function countyLabel(state: string, county: string): string {
  if (!county) return "";
  if (
    state === "AK" ||
    state === "PR" ||
    /\b(County|Parish|Borough|city|City|Municipio)$/.test(county)
  )
    return county;
  return state === "LA" ? `${county} Parish` : `${county} County`;
}

const thousands = (n: number) => Math.round(n).toLocaleString("en-US");

/** "14,115 ft". */
export function feet(metres: number): string {
  return `${thousands(metres * FT)} ft`;
}

// ── search ─────────────────────────────────────────────────────────────

/** A Find row, the shape search-index.ts's `Hit` has. */
export interface PlaceHit {
  id: string;
  label: string;
  detail: string;
  marks: number[];
  lon: number;
  lat: number;
}

export interface PlaceSearch {
  query: string;
  limit: number;
  /** The map's centre: nearer places first. */
  center: [number, number];
  /** The shown map's year, or null for a modern map. */
  year: number | null;
  /** With a route: only places within `alongMiles` of it, in route order. */
  along?: AlongRoute | null;
  alongMiles?: number | null;
}

export interface PlaceAnswer {
  hits: PlaceHit[];
  total: number;
  /** The category a query named ("Rest area"), or null for a name search. */
  category: string | null;
}

/** The classes a query names as a whole ("rest areas", "airport"), or null. */
export function categoryOf(t: PlacesTable, query: string): number[] | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return null;
  const out: number[] = [];
  t.classes.forEach((c, k) => {
    if (c.searchable && c.words.includes(q)) out.push(k);
  });
  return out.length ? out : null;
}

/** A row's id in Find ("place:<row>"); `rowOf` reads it back. */
export const placeId = (i: number) => `place:${String(i)}`;
export function rowOf(t: PlacesTable, id: string): number | null {
  const m = /^place:(\d+)$/.exec(id);
  if (!m) return null;
  const i = Number(m[1]);
  return i < t.count ? i : null;
}

function placeDetail(t: PlacesTable, i: number): string {
  const c = classOf(t, i);
  const st = atIndex(t.states, atIndex(t.st, i));
  const parts = [c.label, st];
  const e = atIndex(t.elev, i);
  if (c.name === "Summit" || c.name === "Gap") {
    if (e !== NO_ELEV) parts.push(feet(e));
  } else if (c.poi === "historic") {
    const y = atIndex(t.year, i);
    if (y) parts.push(`listed ${String(y)}`);
  } else {
    const co = countyLabel(st, atIndex(t.counties, atIndex(t.co, i)));
    if (co) parts.push(co);
  }
  return parts.join(" · ");
}

function km(aLon: number, aLat: number, bLon: number, bLat: number): number {
  return segMiles(aLon, aLat, bLon, bLat) * 1.609344;
}

/**
 * Find's Places group. A query that names a category lists that category;
 * any other matches names, in classes (the whole name, its start, a word's
 * start, inside it, then — for three letters or more — scattered letters).
 * Within each class, places in route order with a route filter, else nearer
 * the map's centre first. Only searchable classes shown on the map's year.
 */
export function searchPlaces(ix: PlacesIndex, s: PlaceSearch): PlaceAnswer {
  const t = ix.table;
  const q = s.query.trim();
  if (!q) return { hits: [], total: 0, category: null };
  const along = s.along && s.alongMiles ? s.along : null;
  const alongMiles = s.alongMiles ?? 0;
  const where = new Map<number, { key: number; mile: number | null; off: number }>();
  /** Keeps `i` when it passes the filters, scoring it. */
  const take = (i: number): boolean => {
    if (!classOf(t, i).searchable || !shownIn(t, i, s.year)) return false;
    const lon = atIndex(t.lon, i);
    const lat = atIndex(t.lat, i);
    if (along) {
      const at = along.locate(lon, lat, alongMiles);
      if (!at) return false;
      where.set(i, { key: at.miles, mile: at.miles, off: at.off });
    } else where.set(i, { key: km(s.center[0], s.center[1], lon, lat), mile: null, off: 0 });
    return true;
  };
  const byKey = (a: number, b: number) =>
    (where.get(a)?.key ?? 0) - (where.get(b)?.key ?? 0) || a - b;

  const cats = categoryOf(t, q);
  let buckets: number[][];
  if (cats) {
    const all: number[] = [];
    for (const k of cats) for (const i of atIndex(ix.byClass, k)) if (take(i)) all.push(i);
    buckets = [all];
  } else {
    const lq = q.replace(/\s+/g, " ").toLowerCase();
    const flat = lq.replace(/\s+/g, "");
    const whole: number[] = [];
    const starts: number[] = [];
    const word: number[] = [];
    const inside: number[] = [];
    const scattered: number[] = [];
    for (let i = 0; i < t.count; i++) {
      const lt = atIndex(t.lower, i);
      let bucket: number[] | null = null;
      if (lt === lq) bucket = whole;
      else if (lt.startsWith(lq)) bucket = starts;
      else {
        const at = lt.indexOf(lq);
        if (at > 0) bucket = /[\s\-/(]/.test(lt.charAt(at - 1)) ? word : inside;
        else if (flat.length >= 3 && subsequence(lt, flat)) bucket = scattered;
      }
      if (bucket && take(i)) bucket.push(i);
    }
    buckets = [whole, starts, word, inside, scattered];
  }
  let total = 0;
  const picked: number[] = [];
  for (const b of buckets) {
    total += b.length;
    if (picked.length >= s.limit) continue;
    b.sort(byKey);
    picked.push(...b.slice(0, s.limit - picked.length));
  }
  const hits = picked.map((i): PlaceHit => {
    const label = atIndex(t.name, i);
    const w = where.get(i);
    const base = placeDetail(t, i);
    const detail = w && w.mile !== null ? routeDetail({ miles: w.mile, off: w.off }, base) : base;
    return {
      id: placeId(i),
      label,
      detail,
      marks: cats ? [] : [...(fuzzyMatch(q, label)?.marks ?? [])],
      lon: atIndex(t.lon, i),
      lat: atIndex(t.lat, i),
    };
  });
  return { hits, total, category: cats ? atIndex(t.classes, cats[0] ?? 0).label : null };
}

function subsequence(text: string, q: string): boolean {
  for (let k = 0, j = 0; k < q.length; k++, j++) {
    j = text.indexOf(q.charAt(k), j);
    if (j < 0) return false;
  }
  return true;
}

// ── points of interest ─────────────────────────────────────────────────

/** One POI the map draws: lon, lat, its POI_KINDS index, its name. */
export type Poi = [number, number, number, string];

/** The most POIs one view draws: a denser view keeps an even sample of them
 *  (every k-th in the grid's order), so the whole view thins alike. */
export const POI_LIMIT = 2000;

/** The POIs of `kinds` inside box [west, south, east, north] shown on `year`'s map. */
export function poisInBox(
  ix: PlacesIndex,
  box: readonly [number, number, number, number],
  kinds: ReadonlySet<PoiKind>,
  year: number | null,
  limit = POI_LIMIT,
): Poi[] {
  const t = ix.table;
  const out: Poi[] = [];
  if (kinds.size === 0) return out;
  const [w, s, e, n] = box;
  for (let cx = Math.floor(w * CELL); cx <= Math.floor(e * CELL); cx++)
    for (let cy = Math.floor(s * CELL); cy <= Math.floor(n * CELL); cy++)
      for (const i of ix.grid.get(cellKey(cx, cy)) ?? []) {
        const poi = classOf(t, i).poi;
        if (!poi || !kinds.has(poi) || !shownIn(t, i, year)) continue;
        const lon = atIndex(t.lon, i);
        const lat = atIndex(t.lat, i);
        if (lon < w || lon > e || lat < s || lat > n) continue;
        out.push([lon, lat, POI_KINDS.indexOf(poi), atIndex(t.name, i)]);
      }
  if (out.length <= limit) return out;
  const k = Math.ceil(out.length / limit);
  return out.filter((_, i) => i % k === 0);
}

// ── cards ──────────────────────────────────────────────────────────────

/** What a place card says about a feature. */
export interface PlaceCard {
  name: string;
  /** The class's word ("Summit"). */
  kind: string;
  /** "Lake County, CO". */
  where: string;
  /** Feet, the feature's own (GNIS); null when unknown. */
  elevationFt: number | null;
  population: number | null;
  /** A historic site's certification year. */
  listed: number | null;
  landmark: boolean;
  lon: number;
  lat: number;
}

export function cardOf(t: PlacesTable, i: number): PlaceCard {
  const c = classOf(t, i);
  const st = atIndex(t.states, atIndex(t.st, i));
  const co = countyLabel(st, atIndex(t.counties, atIndex(t.co, i)));
  const e = atIndex(t.elev, i);
  const pop = atIndex(t.pop, i);
  const year = atIndex(t.year, i);
  return {
    name: atIndex(t.name, i),
    kind: c.label,
    where: co ? `${co}, ${st}` : st,
    elevationFt: e === NO_ELEV ? null : Math.round(e * FT),
    population: pop > 0 ? pop : null,
    listed: year > 0 ? year : null,
    landmark: (atIndex(t.flag, i) & FLAG_NHL) !== 0,
    lon: atIndex(t.lon, i),
    lat: atIndex(t.lat, i),
  };
}

/** Rows within `maxKm` of a point, nearest first (at most `limit`). */
function near(
  ix: PlacesIndex,
  lon: number,
  lat: number,
  maxKm: number,
  ok: (i: number) => boolean,
  limit: number,
): number[] {
  const t = ix.table;
  const dLat = maxKm / 111.195;
  const dLon = dLat / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  const found: [number, number][] = [];
  for (let cx = Math.floor((lon - dLon) * CELL); cx <= Math.floor((lon + dLon) * CELL); cx++)
    for (let cy = Math.floor((lat - dLat) * CELL); cy <= Math.floor((lat + dLat) * CELL); cy++)
      for (const i of ix.grid.get(cellKey(cx, cy)) ?? []) {
        if (!ok(i)) continue;
        const d = km(lon, lat, atIndex(t.lon, i), atIndex(t.lat, i));
        if (d <= maxKm) found.push([d, i]);
      }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return found.slice(0, limit).map(([, i]) => i);
}

/** How near (km) What's Here? looks for a feature to describe. */
export const HERE_KM = 1.5;
/** How far (km) a named place (a Find hit) may be from the feature it names. */
export const NAMED_KM = 25;

/**
 * The feature a card describes: a Places hit's own row; a named place (a
 * city from the edition) the nearest feature of that name within NAMED_KM,
 * a populated place first; else (What's Here?) the nearest feature shown on
 * the map's year within HERE_KM. Null when there is none.
 */
export function cardRow(
  ix: PlacesIndex,
  q: { lon: number; lat: number; id?: string; name?: string; year: number | null },
): number | null {
  const t = ix.table;
  if (q.id) {
    const i = rowOf(t, q.id);
    if (i !== null) return i;
  }
  if (q.name) {
    const want = q.name.toLowerCase();
    const named = near(ix, q.lon, q.lat, NAMED_KM, (i) => atIndex(t.lower, i) === want, 8);
    const town = named.find((i) => classOf(t, i).name === "Populated Place");
    if (town !== undefined) return town;
    if (named[0] !== undefined) return named[0];
    return null;
  }
  return near(ix, q.lon, q.lat, HERE_KM, (i) => shownIn(t, i, q.year), 1)[0] ?? null;
}

// ── elevation profile ─────────────────────────────────────────────────

/** Samples a route's profile at most this many times. */
export const PROFILE_MAX = 2000;
/** And no closer than this, miles. */
export const PROFILE_STEP = 0.5;
/** Gaps this close to the route are labelled. */
export const PASS_MILES = 1;
/** Summits this close to the route may be labelled… */
export const SUMMIT_MILES = 2;
/** …the highest one per this many route miles. */
export const SUMMIT_WINDOW = 10;

export interface ProfileLabel {
  miles: number;
  name: string;
  /** Feet. */
  ft: number;
  kind: "pass" | "summit";
}

export interface Profile {
  /** [route miles, metres or null] in route order. */
  samples: [number, number | null][];
  labels: ProfileLabel[];
  /** The lowest and highest sample, metres (null with no samples). */
  low: number | null;
  high: number | null;
}

/** The sample points along a route: every PROFILE_STEP mi, at most PROFILE_MAX, both ends. */
export function profilePoints(route: AlongRoute): { miles: number; lon: number; lat: number }[] {
  const step = Math.max(PROFILE_STEP, route.miles / (PROFILE_MAX - 1));
  const out: { miles: number; lon: number; lat: number }[] = [];
  for (let m = 0; ; m += step) {
    const at = Math.min(m, route.miles);
    const [lon, lat] = route.pointAt(at);
    out.push({ miles: at, lon, lat });
    if (at >= route.miles) break;
  }
  return out;
}

/**
 * The route's profile: `sample` gives metres at a point (the grid); gaps
 * within PASS_MILES and the highest summit within SUMMIT_MILES of each
 * SUMMIT_WINDOW-mile stretch are labelled, from their own GNIS elevations
 * (one with none is skipped). `line` is the route's points, to find them.
 */
export function profileOf(
  ix: PlacesIndex,
  route: AlongRoute,
  line: readonly (readonly [number, number])[],
  sample: (lon: number, lat: number) => number | null,
): Profile {
  const t = ix.table;
  const samples: [number, number | null][] = profilePoints(route).map((p) => {
    const v = sample(p.lon, p.lat);
    return [p.miles, v === null ? null : Math.round(v)];
  });
  let low: number | null = null;
  let high: number | null = null;
  for (const [, v] of samples) {
    if (v === null) continue;
    if (low === null || v < low) low = v;
    if (high === null || v > high) high = v;
  }
  // The cells the route passes through, and their neighbours.
  const cells = new Set<number>();
  for (const [lon, lat] of line) {
    const cx = Math.floor(lon * CELL);
    const cy = Math.floor(lat * CELL);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) cells.add(cellKey(cx + dx, cy + dy));
  }
  const passes: ProfileLabel[] = [];
  const summits = new Map<number, ProfileLabel>();
  for (const k of cells)
    for (const i of ix.grid.get(k) ?? []) {
      const c = classOf(t, i).name;
      if (c !== "Gap" && c !== "Summit") continue;
      const e = atIndex(t.elev, i);
      if (e === NO_ELEV) continue;
      const at = route.locate(
        atIndex(t.lon, i),
        atIndex(t.lat, i),
        c === "Gap" ? PASS_MILES : SUMMIT_MILES,
      );
      if (!at) continue;
      const label: ProfileLabel = {
        miles: at.miles,
        name: atIndex(t.name, i),
        ft: Math.round(e * FT),
        kind: c === "Gap" ? "pass" : "summit",
      };
      if (c === "Gap") passes.push(label);
      else {
        const w = Math.floor(at.miles / SUMMIT_WINDOW);
        const had = summits.get(w);
        if (!had || label.ft > had.ft || (label.ft === had.ft && label.name < had.name))
          summits.set(w, label);
      }
    }
  const labels = [...passes, ...summits.values()].sort(
    (a, b) => a.miles - b.miles || (a.name < b.name ? -1 : 1),
  );
  return { samples, labels, low, high };
}

// --- Park polygons (ATP1) ---------------------------------------------------

/** Maximum vertices returned in one `parksInBox` query so pan stays bounded. */
export const PARKS_POINT_LIMIT = 40_000;

/** Projected-ready park polygon outlines for one viewport query. */
export interface ParkOutlines {
  readonly xy: number[];
  readonly starts: number[];
  readonly polyStarts: number[];
  readonly parks: number;
  readonly truncated: boolean;
}

/** Whether 1996 Streets park boundaries apply on `year`. */
export function parksShownIn(year: number | null): boolean {
  return year === null || year >= PARKS_PUBLISHED_YEAR;
}

/** Collects park polygons intersecting `box`, prioritizing national parks over local parks. */
export function parksInBox(
  t: ParksTable,
  box: readonly [number, number, number, number],
  year: number | null,
  includeLocal: boolean,
  pointLimit = PARKS_POINT_LIMIT,
): ParkOutlines {
  if (!parksShownIn(year) || t.count === 0)
    return { xy: [], starts: [], polyStarts: [], parks: 0, truncated: false };

  const [west, south, east, north] = box;
  const tier0: number[] = [];
  const tier1: number[] = [];
  for (let i = 0; i < t.count; i++) {
    const tier = atIndex(t.tier, i);
    if (!includeLocal && tier !== 0) continue;
    if (
      atIndex(t.east, i) < west ||
      atIndex(t.west, i) > east ||
      atIndex(t.north, i) < south ||
      atIndex(t.south, i) > north
    )
      continue;
    if (tier === 0) tier0.push(i);
    else tier1.push(i);
  }

  const xy: number[] = [];
  const starts: number[] = [];
  const polyStarts: number[] = [];
  let pts = 0;
  let parks = 0;
  let truncated = false;

  for (const list of [tier0, tier1]) {
    for (const i of list) {
      const r0 = atIndex(t.ringStart, i);
      const r1 = atIndex(t.ringStart, i + 1);
      if (r0 >= r1) continue;
      const parkPts = atIndex(t.ptStart, r1) - atIndex(t.ptStart, r0);
      if (parkPts === 0) continue;
      if (pts > 0 && pts + parkPts > pointLimit) {
        truncated = true;
        break;
      }
      for (let r = r0; r < r1; r++) {
        const p0 = atIndex(t.ptStart, r);
        const p1 = atIndex(t.ptStart, r + 1);
        if (r === r0 || atIndex(t.ringHole, r) === 0) {
          polyStarts.push(starts.length);
        }
        starts.push(pts);
        for (let p = p0; p < p1; p++) {
          xy.push(atIndex(t.xy, 2 * p), atIndex(t.xy, 2 * p + 1));
        }
        pts += p1 - p0;
      }
      parks++;
    }
    if (truncated) break;
  }

  if (starts.length > 0) {
    starts.push(pts);
    polyStarts.push(starts.length - 1);
  }
  return { xy, starts, polyStarts, parks, truncated };
}

function pointInParkGroup(
  t: ParksTable,
  g0: number,
  g1: number,
  lon: number,
  lat: number,
): boolean {
  let inside = false;
  for (let r = g0; r < g1; r++) {
    const p0 = atIndex(t.ptStart, r);
    const p1 = atIndex(t.ptStart, r + 1);
    if (p1 - p0 < 3) continue;
    let ax = atIndex(t.xy, 2 * (p1 - 1));
    let ay = atIndex(t.xy, 2 * (p1 - 1) + 1);
    for (let p = p0; p < p1; p++) {
      const bx = atIndex(t.xy, 2 * p);
      const by = atIndex(t.xy, 2 * p + 1);
      if (ay > lat !== by > lat && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) {
        inside = !inside;
      }
      ax = bx;
      ay = by;
    }
  }
  return inside;
}

function pointInPark(t: ParksTable, i: number, lon: number, lat: number): boolean {
  const r0 = atIndex(t.ringStart, i);
  const r1 = atIndex(t.ringStart, i + 1);
  let g0 = r0;
  for (let r = r0 + 1; r <= r1; r++) {
    if (r === r1 || atIndex(t.ringHole, r) === 0) {
      if (pointInParkGroup(t, g0, r, lon, lat)) return true;
      g0 = r;
    }
  }
  return false;
}

/** Finds the park polygon covering `(lon, lat)`, preferring named parks and smallest bbox area. */
export function parkAt(
  t: ParksTable,
  lon: number,
  lat: number,
  includeLocal = true,
): number | null {
  let best: number | null = null;
  let bestNamed = false;
  let bestArea = Infinity;
  for (let i = 0; i < t.count; i++) {
    if (!includeLocal && atIndex(t.tier, i) !== 0) continue;
    const w = atIndex(t.west, i);
    const e = atIndex(t.east, i);
    const s = atIndex(t.south, i);
    const n = atIndex(t.north, i);
    if (lon < w || lon > e || lat < s || lat > n) continue;
    if (!pointInPark(t, i, lon, lat)) continue;
    const named = atIndex(t.name, i).trim().length > 0;
    const area = (e - w) * (n - s);
    if (best === null || (named && !bestNamed) || (named === bestNamed && area < bestArea)) {
      best = i;
      bestNamed = named;
      bestArea = area;
    }
  }
  return best;
}

/** Formats a park polygon hit as a PlaceCard. */
export function parkCardOf(t: ParksTable, i: number): PlaceCard {
  const west = atIndex(t.west, i);
  const east = atIndex(t.east, i);
  const south = atIndex(t.south, i);
  const north = atIndex(t.north, i);
  return {
    name: atIndex(t.name, i).trim() || "Park",
    kind: "Park",
    where: atIndex(t.state, i),
    elevationFt: null,
    population: null,
    listed: null,
    landmark: false,
    lon: (west + east) / 2,
    lat: (south + north) / 2,
  };
}
