// Find's search index: places, highways, pins and typed coordinates, built
// once from the edition's data and queried synchronously (the stop fields call
// `candidates` as the user types). Pure and headless (bun-tested).
//
// - **Cities** are the denser `towns` list (state shown as its USPS code and
//   population as "587k" / "1.2M").
// - **Highways** are grouped by reference — "I-80", "US-30", "CO-470", or the
//   name of an unnumbered road — one hit per highway per state, going to it
//   fits that state's part of the road. The state of a road's vertices comes
//   from the state outlines (memoised per 0.02° cell); a sliver of a highway
//   that a coarse outline put across a border is dropped.
// - **Ranking** uses `fuzzyMatch` (sdk/std/fuzzy.ts), but only to say HOW a
//   query matched (a whole name, the start of one, a word start, a run, or
//   scattered letters); inside a class the bigger place comes first, so
//   "spring" offers Colorado Springs before Hot Springs. A TIGER edition has
//   no populations: its towns rank by `weight` (their road chains), so
//   "Boston" offers Boston, MA before the Boston townships of Arkansas.

import { atIndex } from "./must.ts";
import { fuzzyMatch } from "../../sdk/std/fuzzy.ts";
import type { NetRoad } from "./network.ts";
import type { HighwayRow } from "./tiger/format.ts";
import type { FormerPlace } from "./history/format.ts";
import { STATE_ABBR } from "./states.ts";
import type { Candidate } from "./stops.ts";

export interface SearchTown {
  name: string;
  /** Full state name, as us.json has it. */
  state?: string;
  country?: string;
  lon: number;
  lat: number;
  pop?: number;
  /** The town's county as shown ("Middlesex County"), on a TIGER edition: its
   *  detail reads "CT · Middlesex County", and two towns of one name in one
   *  state stay apart. */
  county?: string;
  /**
   * How big the town is where there is no population (a TIGER edition: its
   * road chains, `Locality.roads`). Towns of one population (none) rank by
   * it, largest first.
   */
  weight?: number;
}

export interface SearchPin {
  lon: number;
  lat: number;
  label: string;
}

export interface StreetName {
  extent: [number, number, number, number];
  name: string;
  district: string;
  lon: number;
  lat: number;
}

export interface SearchSource {
  /** Declared coverage for coordinates on an edition with its own extent. */
  bbox?: [number, number, number, number];
  streets?: StreetName[];
  cities: SearchTown[];
  roads: NetRoad[];
  pins: SearchPin[];
  /** State outlines (us.json `states`): give highways their states. */
  states?: { name: string; rings: [number, number][][] }[];
  /** Highway rows built with the disc (a TIGER edition's find/highways.json):
   *  they replace the rows `roads` would give, in their own order. */
  highways?: HighwayRow[];
}

export type HitKind =
  | "cities"
  | "places"
  | "businesses"
  | "streets"
  | "highways"
  | "former"
  | "addresses"
  | "pins"
  | "coordinates";

export interface Hit {
  id: string;
  label: string;
  detail: string;
  /** Indexes into `label` of the matched characters. */
  marks: number[];
  lon: number;
  lat: number;
  /** [west, south, east, north] to fit, for a highway. */
  extent?: [number, number, number, number];
}

export interface SearchResult {
  groups: { kind: HitKind; items: Hit[] }[];
  /** Matches found, before `limit` cut the lists. */
  total: number;
}

/** The map's box: coordinates outside it give no row. */
export const US_BBOX: readonly [number, number, number, number] = [-125, 24, -66.5, 49.5];

interface TownEntry {
  country?: string;
  id: string;
  name: string;
  abbr: string;
  detail: string;
  pop: number;
  weight: number;
  lon: number;
  lat: number;
}
interface HighwayEntry {
  id: string;
  label: string;
  detail: string;
  miles: number;
  lon: number;
  lat: number;
  extent: [number, number, number, number];
}

/** A former place as Find holds it: its row, ready to list. */
export interface FormerEntry {
  id: string;
  label: string;
  detail: string;
  lon: number;
  lat: number;
}

export interface SearchIndex {
  /** A regional index searched inside the worker. */
  regionalEdition?: string;
  streets?: StreetName[];
  towns: TownEntry[];
  highways: HighwayEntry[];
  pins: SearchPin[];
  /** Where typed coordinates are offered: the built-in map's box, grown to
   *  the edition's roads (Detailed reaches Alaska, Hawaii, Puerto Rico). */
  bbox: [number, number, number, number];
}

/** "587k", "1.2M", "8533" → "9k"; 0 → "". */
export function formatPopulation(pop: number): string {
  if (!(pop > 0)) return "";
  if (pop >= 1_000_000) return `${(pop / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (pop >= 1000) return `${String(Math.round(pop / 1000))}k`;
  return String(pop);
}

// ---------------------------------------------------------------- states

interface Boxed {
  abbr: string;
  rings: { pts: [number, number][]; box: [number, number, number, number] }[];
  box: [number, number, number, number];
}

function boxOf(ring: [number, number][]): [number, number, number, number] {
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }
  return box;
}

function boxStates(states: NonNullable<SearchSource["states"]>): Boxed[] {
  return states.map((s) => {
    const rings = s.rings.map((pts) => ({ pts, box: boxOf(pts) }));
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of rings) {
      box[0] = Math.min(box[0], r.box[0]);
      box[1] = Math.min(box[1], r.box[1]);
      box[2] = Math.max(box[2], r.box[2]);
      box[3] = Math.max(box[3], r.box[3]);
    }
    return { abbr: STATE_ABBR[s.name] ?? s.name, rings, box };
  });
}

function inRing(ring: [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = atIndex(ring, i);
    const [xj, yj] = atIndex(ring, j);
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const CELL = 50; // cells per degree

function stateLookup(states: Boxed[]): (lon: number, lat: number) => string {
  const memo = new Map<number, string>();
  let last: Boxed | undefined;
  return (lon, lat) => {
    const cx = Math.floor(lon * CELL);
    const cy = Math.floor(lat * CELL);
    const key = cx * 100_000 + cy;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const x = (cx + 0.5) / CELL;
    const y = (cy + 0.5) / CELL;
    const holds = (s: Boxed) =>
      x >= s.box[0] &&
      x <= s.box[2] &&
      y >= s.box[1] &&
      y <= s.box[3] &&
      s.rings.some(
        (r) =>
          x >= r.box[0] && x <= r.box[2] && y >= r.box[1] && y <= r.box[3] && inRing(r.pts, x, y),
      );
    // Neighbouring cells usually share a state: try the last one first.
    let found = last && holds(last) ? last : undefined;
    if (!found) found = states.find(holds);
    if (found) last = found;
    const abbr = found?.abbr ?? "";
    memo.set(key, abbr);
    return abbr;
  };
}

// ---------------------------------------------------------------- highways

const MI = 1609.344;
/** A part of a highway shorter than this in a state is a border artefact of
 *  the coarse outlines, unless it is all there is. */
const SLIVER_MILES = 2;

function numberOf(r: NetRoad): string | undefined {
  const n = (s: string | undefined) => (s && /^\d+$/.test(s) ? s : undefined);
  return n(r.name) ?? n(r.alt);
}

function buildHighways(roads: NetRoad[], stateAt: (lon: number, lat: number) => string) {
  interface Part {
    label: string;
    abbr: string;
    miles: number;
    box: [number, number, number, number];
  }
  const parts = new Map<string, Part>();
  for (const r of roads) {
    if (r.lvl === "F") continue;
    const num = numberOf(r);
    // Cheapest first: an unnumbered road with no name has nothing to find by.
    if (!num && !r.name) continue;
    const pts = r.pts;
    let curAbbr: string | undefined;
    let p!: Part;
    for (let i = 0; i < pts.length; i++) {
      const [lon, lat] = atIndex(pts, i);
      const abbr = stateAt(lon, lat);
      // One map lookup per change of state, not per vertex.
      if (abbr !== curAbbr) {
        curAbbr = abbr;
        let label: string;
        if (num)
          label =
            r.lvl === "I" ? `I-${num}` : r.lvl === "US" ? `US-${num}` : `${abbr || "?"}-${num}`;
        else label = r.name;
        const key = `${label}|${abbr}`;
        let found = parts.get(key);
        if (!found) {
          found = { label, abbr, miles: 0, box: [lon, lat, lon, lat] };
          parts.set(key, found);
        }
        p = found;
      }
      if (lon < p.box[0]) p.box[0] = lon;
      if (lat < p.box[1]) p.box[1] = lat;
      if (lon > p.box[2]) p.box[2] = lon;
      if (lat > p.box[3]) p.box[3] = lat;
      if (i > 0) {
        const [plon, plat] = atIndex(pts, i - 1);
        const dx = (lon - plon) * Math.cos(((lat + plat) / 2) * (Math.PI / 180));
        p.miles += (Math.hypot(dx, lat - plat) * 111_195) / MI;
      }
    }
  }
  // Per label, drop slivers, keep the rest.
  const byLabel = new Map<string, Part[]>();
  for (const p of parts.values()) {
    const list = byLabel.get(p.label);
    if (list) list.push(p);
    else byLabel.set(p.label, [p]);
  }
  const out: HighwayEntry[] = [];
  for (const list of byLabel.values()) {
    const big = Math.max(...list.map((p) => p.miles));
    const placed = list.some((p) => p.abbr);
    for (const p of list) {
      if (p.miles < SLIVER_MILES && p.miles < big) continue;
      // Road outside every outline (a coast, a coarse border): only when nothing else places it.
      if (!p.abbr && placed) continue;
      const lon = (p.box[0] + p.box[2]) / 2;
      const lat = (p.box[1] + p.box[3]) / 2;
      const miles = Math.round(p.miles);
      out.push({
        id: `hwy:${p.label}|${p.abbr}`,
        label: p.label,
        detail: p.abbr ? `${p.abbr} · ${String(miles)} mi` : `${String(miles)} mi`,
        miles: p.miles,
        lon,
        lat,
        extent: p.box,
      });
    }
  }
  out.sort((a, b) => b.miles - a.miles);
  return out;
}

/** A disc's highway row as an index entry: its miles read off its detail ("CT · 47 mi"). */
function prebuiltHighway(r: HighwayRow): HighwayEntry {
  const miles = Number(/(\d+(?:\.\d+)?) mi$/.exec(r.detail)?.[1] ?? 0);
  return {
    id: `hwy:${r.id}`,
    label: r.label,
    detail: r.detail,
    miles,
    lon: r.lon,
    lat: r.lat,
    extent: [...r.extent],
  };
}

// ---------------------------------------------------------------- former places

/** The longest description a former place's detail carries. */
const FORMER_DESC_MAX = 80;

/** A GNIS former place as a Find entry: "School · CT · Middlesex County — what it was". */
export function formerEntry(p: FormerPlace): FormerEntry {
  const base = `${p.cls} · ${p.state} · ${p.county} County`;
  const d = p.desc?.replace(/\s+/g, " ").trim();
  const desc = d
    ? d.length > FORMER_DESC_MAX
      ? `${d.slice(0, FORMER_DESC_MAX - 1).trimEnd()}…`
      : d
    : "";
  return {
    id: `former:${String(p.id)}`,
    label: p.name,
    detail: desc ? `${base} — ${desc}` : base,
    lon: p.lon,
    lat: p.lat,
  };
}

/**
 * The history disc's former places as the routing worker searches them: the
 * national disc has 129,648, too many to send to the page or to rank on every
 * keystroke, so the worker answers each query with `searchFormer`.
 */
export interface FormerIndex {
  entries: FormerEntry[];
  /** Each entry's label lowercased, as `fuzzyMatch` compares it. */
  lower: string[];
}

export function buildFormerIndex(places: readonly FormerPlace[]): FormerIndex {
  const entries = places.map(formerEntry);
  return { entries, lower: entries.map((e) => e.label.toLowerCase()) };
}

/** A query's former places: the first `limit` hits as `search` lists them, and how many match. */
export interface FormerAnswer {
  hits: Hit[];
  total: number;
}

/**
 * The former places `query` matches, ranked as every Find group is (`rank`:
 * closest class, then the disc's order), cut to the first `limit`, and the
 * count of all matches. The same answer as ranking every place, without
 * matching most of them: a whole name, a name's start and a name holding the
 * query are told apart by string search alone, and the full fuzzy match runs
 * only on the places that can still make the cut (and on those listed, for
 * their marks).
 */
export function searchFormer(fi: FormerIndex, query: string, limit = FIND_LIMIT): FormerAnswer {
  const q = query.trim();
  const { picked, total } = rankedNameRows(fi.lower, (i) => atIndex(fi.entries, i).label, q, limit);
  const hits = picked.map((i): Hit => {
    const e = atIndex(fi.entries, i);
    return {
      id: e.id,
      label: e.label,
      detail: e.detail,
      marks: [...(fuzzyMatch(q, e.label)?.marks ?? [])],
      lon: e.lon,
      lat: e.lat,
    };
  });
  return { hits, total };
}

/** The best matching row numbers, with ties in source order. */
export function rankedNameRows(
  lower: readonly string[],
  label: (i: number) => string,
  query: string,
  limit: number,
  include?: (i: number) => boolean,
) {
  const q = query.trim();
  if (!q) return { picked: [], total: 0 };
  // fuzzyMatch ignores whitespace and case.
  const lq = q.replace(/\s+/g, "").toLowerCase();
  const whole: number[] = [];
  const starts: number[] = [];
  const inside: number[] = [];
  const scattered: number[] = [];
  const m = lq.length;
  lower.forEach((lt, i) => {
    if (lt.length < m || (include && !include(i))) return;
    if (lt === lq) whole.push(i);
    else if (lt.startsWith(lq)) starts.push(i);
    else if (lt.includes(lq)) inside.push(i);
    else {
      for (let k = 0, j = 0; k < m; k++, j++) {
        j = lt.indexOf(atIndex(lq, k), j);
        if (j < 0) return;
      }
      scattered.push(i);
    }
  });
  const total = whole.length + starts.length + inside.length + scattered.length;
  const picked: number[] = [...whole, ...starts].slice(0, limit);
  // The places holding the query rank in two classes (at a word start or
  // not), and the scattered ones in two more: each pair is split in the
  // disc's order until its better class alone fills what is left.
  for (const pool of [inside, scattered]) {
    const room = limit - picked.length;
    if (room <= 0) break;
    const better: number[] = [];
    const worse: number[] = [];
    for (const i of pool) {
      const name = label(i);
      const hit = fuzzyMatch(q, name);
      if (!hit) continue;
      const cls = matchClass(q, name, hit.marks);
      (cls === 3 || cls === 1 ? better : worse).push(i);
      if (better.length >= room) break;
    }
    picked.push(...[...better, ...worse].slice(0, room));
  }
  return { picked, total };
}

// ---------------------------------------------------------------- build

export function buildSearchIndex(src: SearchSource): SearchIndex {
  const towns: TownEntry[] = src.cities.map((c) => {
    const abbr = c.country ?? (c.state && (STATE_ABBR[c.state] ?? c.state)) ?? "";
    const pop = c.pop ?? 0;
    const p = formatPopulation(pop);
    const location = abbr || c.lat.toFixed(2) + ", " + c.lon.toFixed(2);
    return {
      ...(c.country ? { country: c.country } : {}),
      id: c.county ? `city:${c.name}|${abbr}|${c.county}` : `city:${c.name}|${location}`,
      name: c.name,
      abbr,
      detail: [location, c.county, p].filter(Boolean).join(" · "),
      pop,
      weight: c.weight ?? 0,
      lon: c.lon,
      lat: c.lat,
    };
  });
  // Largest first; then by weight; then in the source's order (a stable sort).
  towns.sort((a, b) => b.pop - a.pop || b.weight - a.weight);
  const stateAt = stateLookup(boxStates(src.states ?? []));
  const bbox: [number, number, number, number] = [...US_BBOX];
  for (const r of src.roads)
    for (const [lon, lat] of r.pts) {
      if (lon < bbox[0]) bbox[0] = lon;
      if (lat < bbox[1]) bbox[1] = lat;
      if (lon > bbox[2]) bbox[2] = lon;
      if (lat > bbox[3]) bbox[3] = lat;
    }
  const highways = src.highways
    ? src.highways.map(prebuiltHighway)
    : buildHighways(src.roads, stateAt);
  return {
    ...(src.streets ? { streets: src.streets } : {}),
    towns,
    highways,
    pins: src.pins.slice(),
    bbox: src.bbox ?? bbox,
  };
}

// ---------------------------------------------------------------- query

/** How a query matched a label: higher is a closer match. */
function matchClass(query: string, label: string, marks: readonly number[]): number {
  const q = query.replace(/\s+/g, "");
  if (label.toLowerCase() === q.toLowerCase()) return 5;
  const run = marks.every((m, i) => i === 0 || m === atIndex(marks, i - 1) + 1);
  const first = marks[0] ?? 0;
  if (run && first === 0) return 4;
  const atWord = first === 0 || /[\s\-/]/.test(atIndex(label, first - 1));
  if (run && atWord) return 3;
  if (run) return 2;
  return atWord ? 1 : 0;
}

interface Ranked<T> {
  item: T;
  marks: number[];
  cls: number;
  order: number;
}

/** `items` matching `query` by `text`, closest class first, then in input order. */
function rank<T>(query: string, items: readonly T[], text: (t: T) => string): Ranked<T>[] {
  const out: Ranked<T>[] = [];
  items.forEach((item, order) => {
    const label = text(item);
    const m = fuzzyMatch(query, label);
    if (m) out.push({ item, marks: [...m.marks], cls: matchClass(query, label, m.marks), order });
  });
  return out.sort((a, b) => b.cls - a.cls || a.order - b.order);
}

const COORDS = /^\s*(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)\s*$/;

/** "lat, lon" (or "lon, lat" when only that reading falls in the map's box). */
function coordinateHit(query: string, box: readonly [number, number, number, number]): Hit | null {
  const inBox = (lon: number, lat: number): boolean =>
    lon >= box[0] && lon <= box[2] && lat >= box[1] && lat <= box[3];
  const m = COORDS.exec(query);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[3]);
  const [lat, lon] = inBox(b, a) ? [a, b] : inBox(a, b) ? [b, a] : [NaN, NaN];
  if (Number.isNaN(lat)) return null;
  const label = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  return { id: `coord:${label}`, label, detail: "Coordinates", marks: [], lon, lat };
}

/** A postal code or a state's name (any case) → its postal code. */
const STATE_CODE: ReadonlyMap<string, string> = new Map(
  Object.entries(STATE_ABBR).flatMap(([name, abbr]) => [
    [name.toLowerCase(), abbr],
    [abbr.toLowerCase(), abbr],
  ]),
);

/**
 * A query qualified by a state after a comma ("Hartford, CT", "Boston,
 * Massachusetts"): the name before it and the state's postal code. A query
 * with no comma, or whose last part is no state, gives null and is matched
 * whole. This is how a place is written everywhere else (a Directions stop
 * keeps "Middletown, CT", an address ends "…, Hartford, CT"), so Find
 * accepts it too.
 */
export function stateQualified(query: string): { name: string; abbr: string } | null {
  const at = query.lastIndexOf(",");
  if (at < 0) return null;
  const name = query.slice(0, at).trim();
  const abbr = STATE_CODE.get(
    query
      .slice(at + 1)
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase(),
  );
  return name && abbr ? { name, abbr } : null;
}

/** The rows Find lists (and a script's `find` returns), shared out across its groups. */
export const FIND_LIMIT = 50;

/**
 * Find's groups for `query`, `limit` rows shared out in group order. Former
 * places come from the routing worker (`searchFormer`, asked with the same
 * `limit`): `former` is its answer for this query, or null while there is
 * none (no history disc, or the answer has not come). `places` is the
 * Places disc's answer (places-worker.ts), listed after the cities, or null;
 * `businesses` the Businesses disc's (businesses-worker.ts), after the places.
 */
export function search(
  index: SearchIndex,
  query: string,
  limit = FIND_LIMIT,
  former: FormerAnswer | null = null,
  places: FormerAnswer | null = null,
  businesses: FormerAnswer | null = null,
  regional: FormerAnswer | null = null,
): SearchResult {
  const q = query.trim();
  if (!q) return { groups: [], total: 0 };
  // "Hartford, CT": the towns and highways named "Hartford" in that state.
  // Pins are matched on the whole text (a pin may be labelled "…, CT").
  const qualified = stateQualified(q);
  const placeQuery = qualified?.name ?? q;
  const towns = qualified ? index.towns.filter((t) => t.abbr === qualified.abbr) : index.towns;
  const highways = qualified
    ? index.highways.filter((h) => h.detail.split(" · ")[0] === qualified.abbr)
    : index.highways;
  const groups: SearchResult["groups"] = [];
  let total = 0;
  let room = limit;
  const add = (kind: HitKind, hits: Hit[], count = hits.length) => {
    if (hits.length === 0) return;
    total += count;
    const take = hits.slice(0, Math.max(0, room));
    room -= take.length;
    if (take.length) groups.push({ kind, items: take });
  };
  const coord = coordinateHit(
    q,
    index.towns.some((town) => town.country) ? [-180, -90, 180, 90] : index.bbox,
  );
  if (coord) add("coordinates", [coord]);
  const cities = rank(placeQuery, towns, (t) => t.name).map(({ item: t, marks }) => ({
    id: t.id,
    label: t.name,
    detail: t.detail,
    marks,
    lon: t.lon,
    lat: t.lat,
  }));
  const streets =
    regional?.hits ??
    (index.streets
      ? rank(q, index.streets, (st) => st.name).map(({ item, marks }) => ({
          id: `street:${item.district}|${item.name}`,
          label: item.name,
          detail: item.district,
          extent: item.extent,
          lon: item.lon,
          lat: item.lat,
          marks,
        }))
      : []);
  // Enter chooses the first row. An exact surveyed street should win over
  // scattered letters in a distant place name (Damrak / Bischwind am Raueneck).
  const exact = q.toLowerCase();
  const streetFirst =
    streets[0]?.label.toLowerCase() === exact && cities[0]?.label.toLowerCase() !== exact;
  if (streetFirst) add("streets", streets, regional?.total);
  add("cities", cities);
  if (!streetFirst) add("streets", streets, regional?.total);
  if (places) add("places", places.hits, places.total);
  if (businesses) add("businesses", businesses.hits, businesses.total);
  add(
    "highways",
    rank(placeQuery, highways, (h) => h.label).map(({ item: h, marks }) => ({
      id: h.id,
      label: h.label,
      detail: h.detail,
      marks,
      lon: h.lon,
      lat: h.lat,
      extent: h.extent,
    })),
  );
  if (former) add("former", former.hits, former.total);
  add(
    "pins",
    rank(q, index.pins, (p) => p.label).map(({ item: p, marks }, i) => ({
      id: `pin:${p.label}|${String(i)}`,
      label: p.label,
      detail: "Pushpin",
      marks,
      lon: p.lon,
      lat: p.lat,
    })),
  );
  return { groups, total };
}

/** What the Directions stop fields offer for a typed query: places, pins and
 *  coordinates only (a highway or a former place is not somewhere to stop). */
export function candidates(index: SearchIndex, query: string, limit = 8): Candidate[] {
  // Former places are never offered (search() is not given them).
  // The built-in road network has no streets serving the world gazetteer.
  const { groups } = search(
    { ...index, towns: index.towns.filter((t) => !t.country) },
    query,
    1000,
  );
  const out: Candidate[] = [];
  for (const g of groups) {
    if (g.kind === "highways") continue;
    for (const h of g.items) {
      const label =
        g.kind === "cities" ? `${h.label}, ${String(h.detail.split(" · ")[0])}` : h.label;
      out.push({ id: h.id, label, detail: h.detail, lon: h.lon, lat: h.lat });
    }
  }
  return out.slice(0, limit);
}
