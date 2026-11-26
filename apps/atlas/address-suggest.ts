// apps/atlas/address-suggest.ts
// Street suggestions as an address is typed (Find and the Directions place
// fields), run in the routing worker like the address search
// (address-search.ts): never on the page. Headless: the worker hands it its
// opened disc, the bun tests the fixture ISO's.
//
// A query is `[number] street-prefix [, town [, ST] [ZIP]]`
// (`parseSuggestQuery`); the street's last word may be partly typed, and may
// be the start of a core word, a street type ("cow hill r") or a
// directional. Every match is one street in one town — its chains collapsed
// — shown "199 Cow Hill Rd" · "Clinton, CT 06413".
//
// Ranking (`suggestStreets`): streets in the town, state or ZIP typed after
// the comma first; then, with a house number, streets whose ranges can hold
// it (matchEntries's range-and-parity rule) before those that cannot; then
// by distance from the map's centre. A street that cannot hold the number,
// or lies outside the place typed, is kept but dimmed. The states
// searched are, in order, the typed state, the states of the typed town,
// and the states around the map's centre: each through a street index
// (`StateStreets`) built from one pass over its address shard the first
// time it is needed (California, the largest, ~280,000 streets in towns).
// A typed town's states, and (when those give fewer than the limit) the rest
// of the country, are searched without an index: matching street cores
// looked up directly, nearest states first, within bounds; an answer that
// stops at them says `more`, and the page asks again (the nearest few
// states' shards are opened ahead, `warmStreets`).
//
// What the page shows is decided only by what it asked: an answer carries
// its query, and the client supersedes an older request in the same lane.

import { atIndex } from "./must.ts";
import { haversineMeters } from "./network.ts";
import type { Hit } from "./search-index.ts";
import { STATE_ABBR, STATE_FIPS } from "./states.ts";
import { interpolate, routeAliases } from "./tiger/address.ts";
import { cmp, TILE_DEG, type AddressEntry, type AddressShard } from "./tiger/format.ts";
import type { TigerSource } from "./tiger/plan.ts";
import { directionalKey, foldWord, ordinalKey, streetTypeKey } from "./tiger/vocab.ts";
import { streetLabel } from "./address-search.ts";
import type { StreetIndexRows, StreetRow } from "./tiger/street-index.ts";

/** Suggestions per answer at most (Find and each stop field show 8). */
export const SUGGEST_LIMIT = 8;
/** The fewest letters and digits of street typed before anything is suggested. */
export const SUGGEST_MIN_CHARS = 3;
/** States whose towns lie this close to the map's centre are "near" it, metres. */
export const NEAR_METERS = 60_000;
/** Near states indexed at most (the centre's own first). */
const NEAR_STATES = 3;
/** States a typed town's name sends the search to at most (nearest first). */
const TOWN_NAMED_STATES = 3;
/** Street cores looked up directly for the rest of the country, per answer. */
export const REST_LOOKUPS = 6;
/** Time the rest of the country may take in one answer, ms (after the first state). */
export const REST_MS = 10;
/** States beyond the centre's whose shards are opened ahead (`warmStreets`). */
const WARM_SHARDS = 8;
/** Candidates ranked by the index before the exact pass (lookups) settles them. */
const SHORTLIST = SUGGEST_LIMIT * 2;

export interface SuggestQuery {
  /** The house number typed first, or null. */
  number: number | null;
  /** The street as typed, folded ("COW HILL R"). */
  street: string;
  /** A town after the comma, folded, possibly partly typed. */
  town?: string;
  /** A state's postal code after the comma. */
  state?: string;
  zip?: string;
}

/** One suggestion: a Find hit, `dim` when it is not what was typed (its
 *  ranges cannot hold the number, or it lies outside the town, state or ZIP
 *  named). */
export interface StreetSuggestion extends Hit {
  dim: boolean;
  /** The house number the label carries (the typed one, when the street holds it), or null. */
  house: number | null;
  /** The town shown, "" for a stretch in no town (then the detail is state and ZIP). */
  town: string;
}

export type SuggestAnswer =
  /** `query` is the text asked about, so a late answer is told apart;
   *  `more`: the search stopped at its bounds with states left to read, and
   *  asking again goes on from there. */
  | { kind: "suggestions"; query: string; items: StreetSuggestion[]; more?: true }
  /** The edition has no addresses, or the text is not a street being typed. */
  | { kind: "none"; query: string };

const POSTAL: ReadonlySet<string> = new Set(Object.values(STATE_ABBR));
const STATE_BY_NAME: ReadonlyMap<string, string> = new Map(
  Object.entries(STATE_ABBR).map(([name, abbr]) => [foldWord(name), abbr]),
);
const FIPS_BY_ABBR: ReadonlyMap<string, string> = new Map(
  Object.entries(STATE_FIPS).flatMap(([fips, name]) => {
    const abbr = STATE_ABBR[name];
    return abbr ? [[abbr, fips] as const] : [];
  }),
);
const ABBR_BY_FIPS: ReadonlyMap<string, string> = new Map(
  [...FIPS_BY_ABBR].map(([abbr, fips]) => [fips, abbr]),
);

/** Folded text keeping letters, digits, blanks and the characters cores hold. */
function fold(text: string): string {
  return foldWord(text.replace(/[^\p{L}\p{N}\s\-'&/#()]/gu, " "));
}

/**
 * A typed text as a street being typed, or null: no street of at least
 * `SUGGEST_MIN_CHARS`, or a number with nothing after it.
 */
export function parseSuggestQuery(text: string): SuggestQuery | null {
  const segments = text.split(",").map((s) => s.replace(/\s+/g, " ").trim());
  const words = atIndex(segments, 0).split(" ").filter(Boolean);
  let number: number | null = null;
  if (words.length > 1 && /^\d+$/.test(atIndex(words, 0))) {
    number = Number(words.shift());
    // "12 1/2 Main": the half is no street word.
    if (words.length > 1 && /^\d+\/\d+$/.test(atIndex(words, 0))) words.shift();
  }
  const street = fold(words.join(" "));
  if (street.replace(/[^\p{L}\p{N}]/gu, "").length < SUGGEST_MIN_CHARS) return null;
  // No letter, no street: a house number or a coordinate being typed.
  if (!/\p{L}/u.test(street)) return null;
  const q: SuggestQuery = { number, street };
  const rest = segments.slice(1).filter(Boolean);
  if (rest.length) {
    const last = fold(rest.pop() ?? "")
      .split(" ")
      .filter(Boolean);
    const zip = last.length ? /^(\d{5})(?:-\d{4})?$/.exec(atIndex(last, last.length - 1)) : null;
    if (zip) {
      q.zip = zip[1];
      last.pop();
    }
    const whole = last.join(" ");
    const named = STATE_BY_NAME.get(whole);
    if (POSTAL.has(whole) || (named && (rest.length > 0 || q.zip))) {
      q.state = POSTAL.has(whole) ? whole : named;
    } else if (last.length > 1 && POSTAL.has(atIndex(last, last.length - 1))) {
      q.state = last.pop();
      rest.push(last.join(" "));
    } else if (whole) rest.push(whole);
    const town = fold(rest.join(" "));
    if (town) q.town = town;
  }
  return q;
}

/** What a street core and its variant must be, for one reading of the typed street. */
interface Matcher {
  /** The core, or its start when `prefix`. */
  core: string;
  prefix: boolean;
  dirp?: string;
  /** The type, or its start when `typePrefix`. */
  type?: string;
  typePrefix?: boolean;
  dirs?: string;
}

/**
 * The readings of a typed street: its words as the start of a core; with a
 * leading directional, the rest as the start of a core; with a trailing
 * type or directional (whole, or a type's start), the words before it as a
 * whole core; and each core a numbered route may be filed under.
 */
export function streetMatchers(street: string): Matcher[] {
  const words = street
    .split(" ")
    .filter(Boolean)
    .map((w, i, all) =>
      // Whole words only: the last may be half an ordinal ("FIRS").
      i < all.length - 1 ? (ordinalKey(w) ?? w) : w,
    );
  const lastOrdinal = ordinalKey(atIndex(words, words.length - 1));
  const out: Matcher[] = [{ core: words.join(" "), prefix: true }];
  if (lastOrdinal) out.push({ core: [...words.slice(0, -1), lastOrdinal].join(" "), prefix: true });
  if (words.length > 1) {
    const d = directionalKey(atIndex(words, 0));
    if (d) out.push({ dirp: d, core: words.slice(1).join(" "), prefix: true });
    const head = words.slice(0, -1);
    const last = atIndex(words, words.length - 1);
    const lead = head.length > 1 ? directionalKey(atIndex(head, 0)) : null;
    const forms: { dirp?: string; core: string }[] = [{ core: head.join(" ") }];
    if (lead) forms.push({ dirp: lead, core: head.slice(1).join(" ") });
    const type = streetTypeKey(last);
    const dirs = directionalKey(last);
    for (const f of forms) {
      // "R" is a type of its own and the start of "RD": both.
      if (type) out.push({ ...f, core: f.core, prefix: false, type });
      out.push({ ...f, core: f.core, prefix: false, type: last, typePrefix: true });
      if (dirs) out.push({ ...f, core: f.core, prefix: false, dirs });
    }
  }
  for (const alias of routeAliases(words.join(" "))) out.push({ core: alias, prefix: false });
  return out.filter((m) => m.core.length > 0);
}

function variantFits(m: Matcher, v: readonly [string, string, string]): boolean {
  if (m.dirp !== undefined && v[0] !== m.dirp) return false;
  if (m.type !== undefined && (m.typePrefix ? !v[1].startsWith(m.type) : v[1] !== m.type))
    return false;
  if (m.dirs !== undefined && v[2] !== m.dirs) return false;
  return true;
}

/** The first index of a sorted list whose item is not before `key`. */
function lowerBound(list: readonly string[], key: string): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cmp(atIndex(list, mid), key) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The cores a matcher reads, as [first, end) of the sorted core list. */
function coreSpan(cores: readonly string[], m: Matcher): [number, number] {
  const a = lowerBound(cores, m.core);
  if (!m.prefix) return [a, a < cores.length && cores[a] === m.core ? a + 1 : a];
  return [a, lowerBound(cores, `${m.core}￿`)];
}

/** Grows a typed array (rows are added one at a time while a shard is read). */
function grow<T extends Uint32Array | Float64Array>(a: T, n: number, make: (n: number) => T): T {
  if (n < a.length) return a;
  const next = make(a.length * 2);
  next.set(a);
  return next;
}

/**
 * One state's streets in towns, built from one pass over its shard: a row
 * per (core, variant, town), in core order (`coreStart[c]` is core c's first
 * row), with the first ZIP seen, the centre of its chains' home tiles and
 * the lowest and highest house number filed.
 */
export interface StateStreets {
  state: string;
  cores: readonly string[];
  variants: readonly (readonly [string, string, string])[];
  zips: readonly string[];
  /** Town names as shown, and folded. */
  towns: readonly string[];
  townsFolded: readonly string[];
  /** Each place-dictionary id's town. */
  placeTown: Uint32Array;
  coreStart: Uint32Array;
  rows: number;
  core: Uint32Array;
  variant: Uint32Array;
  town: Uint32Array;
  zip: Uint32Array;
  lon: Float32Array;
  lat: Float32Array;
  lo: Uint32Array;
  hi: Uint32Array;
  /** Bytes the typed arrays hold. */
  bytes: number;
  buildMs: number;
}

/** Each disc's town names by state, then `kind:code`. */
const townNames = new WeakMap<TigerSource, Map<string, Map<string, string>>>();

/** A state's town names by `place:<code>` and `cousub:<code>`. */
function townsByCode(src: TigerSource, state: string): Map<string, string> {
  let byState = townNames.get(src);
  if (!byState) {
    byState = new Map();
    for (const l of src.places.localities) {
      let m = byState.get(l.state);
      if (!m) byState.set(l.state, (m = new Map<string, string>()));
      m.set(`${l.kind}:${l.code}`, l.name);
    }
    townNames.set(src, byState);
  }
  return byState.get(state) ?? new Map<string, string>();
}

/**
 * A county subdivision drawn only for counting (a census county division,
 * a precinct, a magisterial district, unorganized territory): no town anyone
 * writes on an envelope. Its streets are shown by state and ZIP.
 */
const STATISTICAL = / (division|precinct|district|unorg\.)$/i;

/**
 * The New England states, where the town is the county subdivision: a
 * village there (Woodbury Center, West Mystic) is a place inside its town,
 * and an address is written with the town (Woodbury, Groton).
 */
const NEW_ENGLAND = new Set(["09", "23", "25", "33", "44", "50"]);

/** The town a place id is shown in: its place's name, else its county
 *  subdivision's (the other way round in New England). */
function townNamer(src: TigerSource, state: string): (place: string, cousub: string) => string {
  const byCode = townsByCode(src, state);
  const townFirst = NEW_ENGLAND.has(state);
  return (place, cousub) => {
    const p = place ? byCode.get(`place:${place}`) : undefined;
    const raw = cousub ? byCode.get(`cousub:${cousub}`) : undefined;
    const c = raw !== undefined && !STATISTICAL.test(raw) ? raw : undefined;
    return (townFirst ? (c ?? p) : (p ?? c)) ?? "";
  };
}

/** Builds a state's street index (see `StateStreets`); the shard must have `walk`. */
export async function buildStateStreets(
  src: TigerSource,
  shard: AddressShard,
  state: string,
): Promise<StateStreets> {
  const t0 = performance.now();
  if (!shard.walk || !shard.dictionaries)
    throw new Error(`address shard ${state}: no walk (not a v3 shard)`);
  const d = shard.dictionaries();
  const name = townNamer(src, state);
  const towns: string[] = [];
  const townIds = new Map<string, number>();
  const placeTown = new Uint32Array(d.places.length);
  d.places.forEach(([place, cousub], i) => {
    const t = name(place, cousub);
    let id = townIds.get(t);
    if (id === undefined) {
      id = towns.length;
      towns.push(t);
      townIds.set(t, id);
    }
    placeTown[i] = id;
  });
  const coreStart = new Uint32Array(d.cores.length + 1);
  let core = new Uint32Array(4096);
  let variant = new Uint32Array(4096);
  let town = new Uint32Array(4096);
  let zip = new Uint32Array(4096);
  let lo = new Uint32Array(4096);
  let hi = new Uint32Array(4096);
  let sx = new Float64Array(4096);
  let sy = new Float64Array(4096);
  let n = new Uint32Array(4096);
  let rows = 0;
  let current = -1;
  /** This core's rows by variant and town. */
  let byKey = new Map<number, number>();
  const townCount = towns.length + 1;
  await shard.walk((c, chain, v, from, to, z, p) => {
    if (c !== current) {
      for (let k = current + 1; k <= c; k++) coreStart[k] = rows;
      current = c;
      byKey = new Map();
    }
    const t = atIndex(placeTown, p);
    const key = v * townCount + t;
    let r = byKey.get(key);
    if (r === undefined) {
      r = rows++;
      byKey.set(key, r);
      core = grow(core, r, (k) => new Uint32Array(k));
      variant = grow(variant, r, (k) => new Uint32Array(k));
      town = grow(town, r, (k) => new Uint32Array(k));
      zip = grow(zip, r, (k) => new Uint32Array(k));
      lo = grow(lo, r, (k) => new Uint32Array(k));
      hi = grow(hi, r, (k) => new Uint32Array(k));
      sx = grow(sx, r, (k) => new Float64Array(k));
      sy = grow(sy, r, (k) => new Float64Array(k));
      n = grow(n, r, (k) => new Uint32Array(k));
      core[r] = c;
      variant[r] = v;
      town[r] = t;
      zip[r] = z;
      lo[r] = 0xffffffff;
      hi[r] = 0;
    }
    const a = Math.min(from, to);
    const b = Math.max(from, to);
    if (a < atIndex(lo, r)) lo[r] = a;
    if (b > atIndex(hi, r)) hi[r] = b;
    const [tx, ty] = src.homeTile(chain);
    sx[r] = atIndex(sx, r) + tx;
    sy[r] = atIndex(sy, r) + ty;
    n[r] = atIndex(n, r) + 1;
  });
  for (let k = current + 1; k <= d.cores.length; k++) coreStart[k] = rows;
  const lon = new Float32Array(rows);
  const lat = new Float32Array(rows);
  for (let r = 0; r < rows; r++) {
    const count = atIndex(n, r);
    lon[r] = (atIndex(sx, r) / count + 0.5) * TILE_DEG;
    lat[r] = (atIndex(sy, r) / count + 0.5) * TILE_DEG;
  }
  const out = {
    state,
    cores: d.cores,
    variants: d.variants,
    zips: d.zips,
    towns,
    townsFolded: towns.map((t) => foldWord(t)),
    placeTown,
    coreStart,
    rows,
    core: core.slice(0, rows),
    variant: variant.slice(0, rows),
    town: town.slice(0, rows),
    zip: zip.slice(0, rows),
    lon,
    lat,
    lo: lo.slice(0, rows),
    hi: hi.slice(0, rows),
    bytes: 0,
    buildMs: 0,
  };
  out.bytes = placeTown.byteLength + coreStart.byteLength + rows * (4 * 6 + 4 * 2); // core, variant, town, zip, lo, hi; lon, lat
  out.buildMs = performance.now() - t0;
  return out;
}

/**
 * Street cores looked up recently, across every shard, kept to at most
 * `LOOKUP_ENTRIES` entries in all (answers that go on where the last stopped
 * read them again; a Main St is thousands of entries).
 */
export const LOOKUP_ENTRIES = 50_000;
const shardIds = new WeakMap<AddressShard, number>();
let nextShardId = 0;
const lookups = new Map<string, { p: Promise<AddressEntry[]>; n: number }>();
let lookupEntries = 0;

/** A core's entries from a shard, from the cache when looked up lately; `fresh` is told when not. */
function lookupCached(
  shard: AddressShard,
  core: string,
  fresh?: () => void,
): Promise<AddressEntry[]> {
  let sid = shardIds.get(shard);
  if (sid === undefined) shardIds.set(shard, (sid = nextShardId++));
  const key = `${String(sid)}:${core}`;
  const had = lookups.get(key);
  if (had) {
    lookups.delete(key);
    lookups.set(key, had);
    return had.p;
  }
  fresh?.();
  const p = shard.lookup(core);
  const slot = { p, n: 0 };
  lookups.set(key, slot);
  p.then(
    (list) => {
      if (lookups.get(key) !== slot) return;
      slot.n = list.length;
      lookupEntries += list.length;
      for (const [k, e] of lookups) {
        if (lookupEntries <= LOOKUP_ENTRIES || k === key) break;
        lookups.delete(k);
        lookupEntries -= e.n;
      }
    },
    () => {
      if (lookups.get(key) === slot) lookups.delete(key);
    },
  );
  return p;
}

/** Matched core lists kept (answers that go on where the last stopped do not walk a list again). */
const CORE_MATCHES = 2_000;
/** Cores one walk collects at most (a list shorter than this is whole). */
const CORE_MATCH_CAP = 256;
const coreMatches = new Map<string, string[]>();

/** A shard's cores a matcher reads, at most `limit`; without holding the shard's core strings when it can. */
function coresMatching(shard: AddressShard, m: Matcher, limit: number): string[] {
  if (shard.coresStarting) {
    let sid = shardIds.get(shard);
    if (sid === undefined) shardIds.set(shard, (sid = nextShardId++));
    const key = `${String(sid)}:${m.prefix ? "^" : "="}${m.core}`;
    let found = coreMatches.get(key);
    if (found) {
      coreMatches.delete(key);
    } else {
      // Typing on narrows a prefix: a shorter prefix's whole list (fewer
      // than CORE_MATCH_CAP) holds every core of the longer one, and of a
      // core equal to it, so the shard's list is not walked again.
      for (let n = m.core.length - (m.prefix ? 1 : 0); n >= SUGGEST_MIN_CHARS && !found; n--) {
        const shorter = coreMatches.get(`${String(sid)}:^${m.core.slice(0, n)}`);
        if (shorter && shorter.length < CORE_MATCH_CAP)
          found = shorter.filter((c) => (m.prefix ? c.startsWith(m.core) : c === m.core));
      }
      found ??= shard.coresStarting(m.core, !m.prefix, CORE_MATCH_CAP);
      while (coreMatches.size >= CORE_MATCHES) {
        const oldest = coreMatches.keys().next().value;
        if (oldest === undefined) break;
        coreMatches.delete(oldest);
      }
    }
    coreMatches.set(key, found);
    return found.slice(0, limit);
  }
  const cores = shard.dictionaries ? shard.dictionaries().cores : shard.cores();
  const [a, b] = coreSpan(cores, m);
  return cores.slice(a, Math.min(b, a + limit));
}

/** A state's street index as the suggester reads it: a file (street-index.ts) or memory. */
export interface StreetIndex {
  readonly state: string;
  /** Bytes it keeps in memory. */
  readonly residentBytes: number;
  scan(core: string, prefix: boolean, fn: (row: StreetRow) => void): Promise<void>;
}

/** A built index's rows as street-index.ts encodes them. */
export function streetIndexRows(idx: StateStreets): StreetIndexRows {
  return {
    state: idx.state,
    towns: idx.towns,
    zips: idx.zips,
    variants: idx.variants,
    rows: idx.rows,
    core: (r) => atIndex(idx.cores, atIndex(idx.core, r)),
    variant: (r) => atIndex(idx.variant, r),
    town: (r) => atIndex(idx.town, r),
    zip: (r) => atIndex(idx.zip, r),
    lon: (r) => Math.round(atIndex(idx.lon, r) * 1e6),
    lat: (r) => Math.round(atIndex(idx.lat, r) * 1e6),
    lo: (r) => atIndex(idx.lo, r),
    hi: (r) => atIndex(idx.hi, r),
  };
}

/** A built index read straight from memory (no file to keep it in). */
export function memoryStreetIndex(idx: StateStreets): StreetIndex {
  return {
    state: idx.state,
    residentBytes: idx.bytes,
    scan(core, prefix, fn) {
      const [a, b] = coreSpan(idx.cores, { core, prefix });
      for (let r = atIndex(idx.coreStart, a); r < atIndex(idx.coreStart, b); r++)
        fn({
          core: atIndex(idx.cores, atIndex(idx.core, r)),
          variant: atIndex(idx.variants, atIndex(idx.variant, r)),
          town: atIndex(idx.towns, atIndex(idx.town, r)),
          zip: atIndex(idx.zips, atIndex(idx.zip, r)),
          lon: atIndex(idx.lon, r),
          lat: atIndex(idx.lat, r),
          lo: atIndex(idx.lo, r),
          hi: atIndex(idx.hi, r),
        });
      return Promise.resolve();
    },
  };
}

/** What the suggester reads: the disc, its shards, and indexes built on demand. */
export interface SuggestSource {
  src: TigerSource;
  /** The state FIPS codes with an address shard. */
  states: readonly string[];
  shard(state: string): Promise<AddressShard>;
  /** Whether a state's shard is open already (absent: every one is). */
  isOpen?(state: string): boolean;
  /** A state's street index (cached by the caller; built on first use). */
  streets(state: string): Promise<StreetIndex>;
}

/** One street in one town, before its exact place is settled. */
interface Candidate {
  state: string;
  core: string;
  variant: readonly [string, string, string];
  town: string;
  zip: string;
  lon: number;
  lat: number;
  /** 0 fits the number (or none was typed), 1 may not: settled by the exact pass. */
  fit: number;
  /** 0 in the town or state typed, 1 elsewhere. */
  tier: number;
  dist: number;
  /** The rest of the country: listed after every indexed state's. */
  rest: boolean;
}

/** The order shown: the typed town or state's streets, then those that
 *  hold the typed number, then the indexed states' before the rest, then
 *  nearest. */
function better(a: Candidate, b: Candidate): number {
  return a.tier - b.tier || a.fit - b.fit || Number(a.rest) - Number(b.rest) || a.dist - b.dist;
}

/** Keeps the best `size` (a short sorted list: shortlists are 16). */
function keep(list: Candidate[], c: Candidate, size: number): void {
  if (list.length >= size && better(c, atIndex(list, list.length - 1)) >= 0) return;
  let i = list.length;
  while (i > 0 && better(c, atIndex(list, i - 1)) < 0) i--;
  list.splice(i, 0, c);
  if (list.length > size) list.pop();
}

/** Each disc's last `stateDistances` (typing asks again from the same centre). */
const lastDistances = new WeakMap<TigerSource, { key: string; out: Map<string, number> }>();

/** The nearest town of each state to a point, metres. */
function stateDistances(src: TigerSource, lon: number, lat: number): Map<string, number> {
  const key = `${lon.toFixed(3)},${lat.toFixed(3)}`;
  const had = lastDistances.get(src);
  if (had?.key === key) return had.out;
  const out = new Map<string, number>();
  lastDistances.set(src, { key, out });
  for (const l of src.places.localities) {
    const m = haversineMeters(lon, lat, l.lon, l.lat);
    if (m < (out.get(l.state) ?? Infinity)) out.set(l.state, m);
  }
  return out;
}

/** The states around the map's centre: the nearest, then any with a town within `NEAR_METERS`. */
function centreStates(have: ReadonlySet<string>, near: Map<string, number>): string[] {
  const order = [...near].filter(([st]) => have.has(st)).sort((a, b) => a[1] - b[1]);
  return order
    .filter(([, m], i) => i === 0 || m <= NEAR_METERS)
    .slice(0, NEAR_STATES)
    .map(([st]) => st);
}

/**
 * Starts indexing the states around `center`, and opening the shards of the
 * states beyond, without waiting (the worker calls it on every request, so
 * the first keystrokes of a number pay for the street the user then types). A failed build is forgotten by the
 * caller's `streets` and fails the request that next needs it.
 */
export function warmStreets(s: SuggestSource, center: { lon: number; lat: number }): void {
  const near = stateDistances(s.src, center.lon, center.lat);
  const have = new Set(s.states);
  const centre = centreStates(have, near);
  const ignore = (): void => {
    // Reported by the request that needs the state.
  };
  for (const st of centre) s.streets(st).catch(ignore);
  // The next states out, whose streets come without an index: their core
  // lists read now, not on the keystroke that first needs them.
  [...near]
    .filter(([st]) => have.has(st) && !centre.includes(st))
    .sort((a, b) => a[1] - b[1])
    .slice(0, WARM_SHARDS)
    .forEach(([st]) => {
      s.shard(st).catch(ignore);
    });
}

/** The states a typed town names, nearest first: those with a town of that
 *  name, else (a name being typed) the few nearest with one that begins so. */
function townStates(src: TigerSource, town: string, near: Map<string, number>): string[] {
  const exact = new Set<string>();
  const begins = new Set<string>();
  for (const l of src.places.localities) {
    const f = foldWord(l.name);
    if (f === town) exact.add(l.state);
    else if (f.startsWith(town)) begins.add(l.state);
  }
  const order = (s: Set<string>) =>
    [...s].sort((a, b) => (near.get(a) ?? Infinity) - (near.get(b) ?? Infinity));
  // Every state with a town of that name (the map's centre says nothing of
  // which Clinton is meant); a name only begun, the nearest few.
  return exact.size ? order(exact) : order(begins).slice(0, TOWN_NAMED_STATES);
}

function inTypedPlace(q: SuggestQuery, state: string, townFolded: string, zip: string): boolean {
  const abbr = ABBR_BY_FIPS.get(state);
  if (q.state !== undefined && abbr !== q.state) return false;
  if (q.zip !== undefined && zip !== q.zip) return false;
  if (q.town !== undefined && !townFolded.startsWith(q.town)) return false;
  return q.state !== undefined || q.zip !== undefined || q.town !== undefined;
}

/** Whether `n` lies in an entry's range with its parity (matchEntries's rule). */
export function entryHolds(e: AddressEntry, n: number): boolean {
  const lo = Math.min(e.from, e.to);
  const hi = Math.max(e.from, e.to);
  return n >= lo && n <= hi && Math.abs(n % 2) === Math.abs(e.from % 2);
}

/** What one answer did, for the `[atlas-address]` trace. */
export interface SuggestTrace {
  states: string[];
  /** Indexes made ready: `where` "opened" (a kept file), "file" (built and
   *  written) or "memory" (built, no file store). */
  built: { state: string; ms: number; rows: number; bytes: number; where: string }[];
  scanned: number;
  lookups: number;
  /** ms in each phase: the indexes, the rest of the country, the exact pass. */
  phases?: { index: number; rest: number; settle: number };
}

/**
 * Suggestions for a typed street on an opened TIGER disc (see the file
 * header). `center` is the map's centre, degrees. `isBuilt(state)` says
 * whether a state's index is already held, for the trace.
 */
export async function suggestStreets(
  s: SuggestSource,
  query: string,
  center: { lon: number; lat: number },
  limit = SUGGEST_LIMIT,
  trace?: SuggestTrace,
): Promise<SuggestAnswer> {
  const q = parseSuggestQuery(query);
  if (!q) return { kind: "none", query };
  const matchers = streetMatchers(q.street);
  const near = stateDistances(s.src, center.lon, center.lat);
  const have = new Set(s.states);
  const indexed: string[] = [];
  const add = (st: string | undefined): void => {
    if (st && have.has(st) && !indexed.includes(st)) indexed.push(st);
  };
  if (q.state !== undefined) add(FIPS_BY_ABBR.get(q.state));
  // A typed town's states (from its third letter) are read without an
  // index, its street being mostly typed by then: building one on the
  // keystroke that names "Clint", TX cost half a second.
  const direct =
    q.town !== undefined && q.town.length >= SUGGEST_MIN_CHARS
      ? townStates(s.src, q.town, near).filter((st) => have.has(st))
      : [];
  if (q.zip !== undefined) add(s.src.places.zips[q.zip]);
  // The typed state's (or ZIP's) alone when given: the rest of it is a tier
  // below, not other states.
  if (q.state === undefined && q.zip === undefined)
    for (const st of centreStates(have, near)) add(st);
  trace?.states.push(...indexed);

  const shortlist: Candidate[] = [];
  const tIndex = performance.now();
  for (const state of indexed) {
    const idx = await s.streets(state);
    for (const m of matchers) {
      await idx.scan(m.core, m.prefix, (row) => {
        if (trace) trace.scanned++;
        if (!variantFits(m, row.variant)) return;
        const fits = q.number === null || (q.number >= row.lo && q.number <= row.hi);
        const c: Candidate = {
          state,
          core: row.core,
          variant: row.variant,
          town: row.town,
          zip: row.zip,
          lon: row.lon,
          lat: row.lat,
          fit: fits ? 0 : 1,
          tier: inTypedPlace(q, state, foldWord(row.town), row.zip) ? 0 : 1,
          dist: haversineMeters(center.lon, center.lat, row.lon, row.lat),
          rest: false,
        };
        // Matchers may overlap: one row once.
        if (shortlist.some((x) => same(x, c))) return;
        keep(shortlist, c, SHORTLIST);
      });
    }
  }

  // The rest of the country, when the indexed states left room: cores
  // matched in each shard's own list, the nearest states first, a few
  // looked up.
  const tRest = performance.now();
  const fromRest: Candidate[] = [];
  let more = false;
  const unindexed = direct.filter((st) => !indexed.includes(st));
  // Room is counted in streets that hold the number: dimmed ones nearby
  // give way to ones that hold it further off.
  const holding = shortlist.filter((c) => c.fit === 0).length;
  const room = holding < limit && q.state === undefined && q.zip === undefined;
  if (unindexed.length || room) {
    const others = room
      ? s.states
          .filter((st) => !indexed.includes(st) && !unindexed.includes(st))
          .sort((a, b) => (near.get(a) ?? Infinity) - (near.get(b) ?? Infinity))
      : [];
    // Bounded twice: REST_LOOKUPS cores read afresh, and no further state
    // after REST_MS (a shard opened for the first time costs tens of ms in
    // a browser). An answer that stops early says `more`, and the page asks
    // again: opened shards, matched core lists and lookups are kept, so
    // each ask goes on from where the last stopped, nearest states first.
    let budget = REST_LOOKUPS;
    const t0 = performance.now();
    for (const state of [...unindexed, ...others]) {
      const named = unindexed.includes(state);
      if (!named && holding + fromRest.filter((c) => c.fit === 0).length >= SHORTLIST) break;
      if (budget <= 0) {
        more = true;
        break;
      }
      if (performance.now() - t0 > REST_MS) {
        more = true;
        break;
      }
      const shard = await s.shard(state);
      const wanted = new Set<string>();
      for (const m of matchers) {
        if (wanted.size >= budget) break;
        for (const c of coresMatching(shard, m, budget - wanted.size)) wanted.add(c);
      }
      if (wanted.size === 0) continue;
      const name = townNamer(s.src, state);
      for (const core of wanted) {
        const entries = await lookupCached(shard, core, () => {
          budget--;
          if (trace) trace.lookups++;
        });
        for (const e of entries) {
          const v = [e.dirp, e.type, e.dirs] as const;
          if (!matchers.some((m) => variantFits(m, v) && matchesCore(m, core))) continue;
          const town = name(e.place, e.cousub);
          const lon = (e.tile[0] + 0.5) * TILE_DEG;
          const lat = (e.tile[1] + 0.5) * TILE_DEG;
          const c: Candidate = {
            state,
            core,
            variant: v,
            town,
            zip: e.zip,
            lon,
            lat,
            fit: q.number === null || entryHolds(e, q.number) ? 0 : 1,
            tier: inTypedPlace(q, state, foldWord(town), e.zip) ? 0 : 1,
            dist: haversineMeters(center.lon, center.lat, lon, lat),
            rest: !named,
          };
          const had = fromRest.find((x) => same(x, c));
          if (had) {
            if (c.fit < had.fit) had.fit = c.fit;
            continue;
          }
          fromRest.push(c);
        }
      }
    }
  }
  for (const c of fromRest) keep(shortlist, c, SHORTLIST);

  const tSettle = performance.now();
  const items = await settle(s, q, shortlist, limit, trace);
  if (trace)
    trace.phases = {
      index: tRest - tIndex,
      rest: tSettle - tRest,
      settle: performance.now() - tSettle,
    };
  return more ? { kind: "suggestions", query, items, more } : { kind: "suggestions", query, items };
}

/** A hit's ZIP, from its detail ("Clinton, CT 06413"). */
function zipOf(h: Hit): string {
  return /\b(\d{5})\b/.exec(h.detail)?.[1] ?? "-";
}

function matchesCore(m: Matcher, core: string): boolean {
  return m.prefix ? core.startsWith(m.core) : core === m.core;
}

function same(a: Candidate, b: Candidate): boolean {
  return (
    a.state === b.state &&
    a.core === b.core &&
    a.town === b.town &&
    a.variant[0] === b.variant[0] &&
    a.variant[1] === b.variant[1] &&
    a.variant[2] === b.variant[2]
  );
}

/**
 * The exact pass over a shortlist: each street's entries in its town are
 * read (one lookup a core), a typed number is placed on the range that
 * holds it (else the street is dimmed), and a street without one is placed
 * at the middle of its middle chain.
 */
async function settle(
  s: SuggestSource,
  q: SuggestQuery,
  shortlist: Candidate[],
  limit: number,
  trace?: SuggestTrace,
): Promise<StreetSuggestion[]> {
  const lookups = new Map<string, Promise<AddressEntry[]>>();
  const entriesOf = (state: string, core: string): Promise<AddressEntry[]> => {
    const k = `${state}:${core}`;
    let p = lookups.get(k);
    if (!p) {
      if (trace) trace.lookups++;
      p = s.shard(state).then((sh) => lookupCached(sh, core));
      lookups.set(k, p);
    }
    return p;
  };
  const year = s.src.year;
  const typedPlace = q.town !== undefined || q.state !== undefined || q.zip !== undefined;
  // Every candidate at once: their lookups and lines are read side by side.
  const one = async (c: Candidate): Promise<{ c: Candidate; hit: StreetSuggestion } | null> => {
    const name = townNamer(s.src, c.state);
    const byCode = townsByCode(s.src, c.state);
    const street = (await entriesOf(c.state, c.core)).filter(
      (e) => e.dirp === c.variant[0] && e.type === c.variant[1] && e.dirs === c.variant[2],
    );
    const all = street.filter((e) => name(e.place, e.cousub) === c.town);
    if (all.length === 0) return null;
    // The number is placed as the address search places it ("<label>,
    // <town>" finds the first range that holds it on a side whose place or
    // county subdivision is that town), so a picked suggestion is the
    // address the stop row finds again.
    const inTown = (e: AddressEntry) =>
      (e.place !== "" && byCode.get(`place:${e.place}`) === c.town) ||
      (e.cousub !== "" && byCode.get(`cousub:${e.cousub}`) === c.town);
    const holding =
      q.number === null ? [] : street.filter((e) => inTown(e) && entryHolds(e, q.number ?? 0));
    const fits = q.number === null || holding.length > 0;
    const e = holding[0] ?? atIndex(all, all.length >> 1);
    const pts = await s.src.chainPoints(e.tlid);
    let lon: number;
    let lat: number;
    let approx = false;
    if (holding.length && q.number !== null) {
      const at = interpolate(e, q.number, pts);
      lon = at.lon;
      lat = at.lat;
      approx = at.approx && year !== 1992;
    } else {
      const mid = atIndex(pts, pts.length >> 1);
      lon = mid[0] / 1e6;
      lat = mid[1] / 1e6;
    }
    const shown = streetLabel({ dirp: e.dirp, core: e.core, type: e.type, dirs: e.dirs });
    const label = fits && q.number !== null ? `${String(q.number)} ${shown}` : shown;
    const abbr = ABBR_BY_FIPS.get(c.state) ?? "";
    const where = [c.town, [abbr, e.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const at = label.toUpperCase().indexOf(q.street);
    const hit: StreetSuggestion = {
      id: `street:${c.state}:${c.core}:${c.variant.join("|")}:${c.town}${fits && q.number !== null ? `:${String(q.number)}` : ""}`,
      label,
      detail: approx ? `${where} · approx.` : where,
      marks: at < 0 ? [] : Array.from({ length: q.street.length }, (_, i) => at + i),
      lon,
      lat,
      extent: [lon - 0.006, lat - 0.006, lon + 0.006, lat + 0.006],
      // Dimmed: not what was typed (the number is not on it, or a town,
      // state or ZIP was named and it lies elsewhere), so never the row
      // Enter takes.
      dim: !fits || (typedPlace && c.tier !== 0),
      house: fits ? q.number : null,
      town: c.town,
    };
    return { c: { ...c, fit: fits ? 0 : 1 }, hit };
  };
  const settled = (await Promise.all(shortlist.map(one))).filter(
    (x): x is { c: Candidate; hit: StreetSuggestion } => x !== null,
  );
  // A street's stretch outside any town is the town's street when it has
  // the same number and ZIP there ("400 Westheimer Rd" in Houston and in the
  // county around it).
  const kept = settled.filter(
    (x) =>
      x.c.town !== "" ||
      !settled.some(
        (y) =>
          y.c.town !== "" &&
          y.c.state === x.c.state &&
          y.hit.label === x.hit.label &&
          y.hit.detail.split(" · ")[0]?.endsWith(` ${zipOf(x.hit)}`),
      ),
  );
  kept.sort((a, b) => better(a.c, b.c));
  return kept.slice(0, limit).map((x) => x.hit);
}
