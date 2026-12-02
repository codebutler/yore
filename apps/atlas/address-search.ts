// apps/atlas/address-search.ts
// Find's street-address search on a TIGER edition, as the routing worker
// runs it (never on the page): parse the typed address (tiger/address.ts),
// choose the state's address shard, look up each distinct street core once
// (`addressCandidates`), keep the ranges in the town or ZIP that hold the
// number, and place each on its chain's line, read from the street store
// by the entry's chain id. Headless: the worker hands it its opened disc, the bun tests
// the fixture ISO's.
//
// The state is the query's own ("…, CT"), else every state holding a town
// of that name (`places.localities`), else the ZIP's (`places.zips`). A
// bare street with no town or ZIP is `needLocality` (ruling 4); an edition
// without addresses (the built-in map, Detailed) is `needTiger`, and a TIGER
// disc built before routing (no address shards) is `noAddressData`. The
// 1980 city maps (DIME) are searched the same way: their towns are the
// metropolitan areas (scripts/atlas/tiger/dime-assemble.ts). The 1994
// ranges name no town, only a ZIP: its towns are the post office's names for
// their ZIP codes (`Locality.zips`, scripts/atlas/tiger94/ctyst.ts).
//
// One address is one row. Ranges often meet at a number (one chain's range
// ends at 100 and the next one's starts there, or two short chains each file
// 100–100), so the same label in the same town and ZIP within
// `SAME_PLACE_METERS` of a row already listed is that row. Rows that still
// read alike are told apart by their block: " · nos. 100–128".

import { atIndex, must } from "./must.ts";
import type { AddressAnswer } from "./address-answer.ts";
import { addressEditionYear } from "./editions.ts";
import { haversineMeters } from "./network.ts";
import type { Hit } from "./search-index.ts";
import { STATE_ABBR, STATE_FIPS } from "./states.ts";
import {
  matchEntries,
  parseAddress,
  parseEuropeanAddress,
  type AddressQuery,
  interpolate,
  type TownCodes,
  looksLikeAddress,
} from "./tiger/address.ts";
import type { AddressEntry, AddressShard, Locality } from "./tiger/format.ts";
import { addressCandidates, type TigerSource } from "./tiger/plan.ts";
import { foldWord, postalTownKey } from "./tiger/vocab.ts";

export { addressNote, type AddressAnswer } from "./address-answer.ts";

/** Hits listed at most. */
export const ADDRESS_HITS = 20;

/** Half the side of the box Go To fits around an address, degrees (~600 m). */
const ADDRESS_EXTENT_DEG = 0.006;

/** Hits this close with one label, town and ZIP are one address, metres. In
 *  Clinton, CT 1992, "100 Route 81" is filed on two adjacent chains 82 m apart. */
export const SAME_PLACE_METERS = 150;

const FIPS_BY_ABBR: ReadonlyMap<string, string> = new Map(
  Object.entries(STATE_FIPS).flatMap(([fips, name]) => {
    const abbr = STATE_ABBR[name];
    return abbr ? [[abbr, fips] as const] : [];
  }),
);
const ABBR_BY_FIPS: ReadonlyMap<string, string> = new Map(
  [...FIPS_BY_ABBR].map(([abbr, fips]) => [fips, abbr]),
);

/** Words shown in capitals: directionals, and the route prefixes ("US Hwy 1"). */
const CAPITALS = new Set(["N", "S", "E", "W", "NE", "NW", "SE", "SW", "US", "I"]);

/** A folded street word as shown: "COW" → "Cow", "1ST" → "1st", "NE" stays. */
function showWord(w: string): string {
  if (CAPITALS.has(w) || w.startsWith("I-")) return w;
  if (/^\d/.test(w)) return w.toLowerCase();
  return w.charAt(0) + w.slice(1).toLowerCase();
}

/** An entry's street as Find shows it: "Cow Hill Rd", "State Hwy 9". */
export function streetLabel(e: Pick<AddressEntry, "dirp" | "core" | "type" | "dirs">): string {
  return [e.dirp, e.core, e.type, e.dirs]
    .filter(Boolean)
    .join(" ")
    .split(" ")
    .filter(Boolean)
    .map(showWord)
    .join(" ");
}

function townMatcher(query: string): (locality: Locality) => boolean {
  const postalQuery = postalTownKey(query);
  return (locality) =>
    locality.zips
      ? postalTownKey(locality.name) === postalQuery
      : foldWord(locality.name) === query;
}

/** The states whose shards the query is looked up in, FIPS, in order. */
function statesFor(q: AddressQuery, src: TigerSource): string[] {
  if (q.state) {
    const f = FIPS_BY_ABBR.get(q.state);
    return f ? [f] : [];
  }
  if (q.place !== undefined) {
    const out: string[] = [];
    const matchesTown = townMatcher(q.place);
    for (const l of src.places.localities)
      if (matchesTown(l) && !out.includes(l.state)) out.push(l.state);
    return out;
  }
  const z = q.zip !== undefined ? src.places.zips[q.zip] : undefined;
  return (q.zip && src.places.postcodeDistricts?.[q.zip]) || (z ? [z] : []);
}

/**
 * The towns a query names in one state: place and county subdivision codes,
 * and the ZIP codes of towns known only by ZIP (`Locality.zips`, 1994).
 */
function townCodes(q: AddressQuery, src: TigerSource, state: string): TownCodes {
  const places = new Set<string>();
  const cousubs = new Set<string>();
  const zips = new Set<string>();
  if (q.place === undefined) return { places, cousubs, zips };
  const matchesTown = townMatcher(q.place);
  for (const l of src.places.localities) {
    if (l.state !== state || !matchesTown(l)) continue;
    if (l.zips) for (const z of l.zips) zips.add(z);
    else (l.kind === "place" ? places : cousubs).add(l.code);
  }
  return { places, cousubs, zips };
}

/** A source's localities by `state:kind:code`, and its ZIP towns by `state:zip`. */
interface LocalityIndex {
  byCode: Map<string, Locality>;
  byZip: Map<string, Locality[]>;
}
const localityIndex = new WeakMap<TigerSource, LocalityIndex>();
function indexOf(src: TigerSource): LocalityIndex {
  let m = localityIndex.get(src);
  if (!m) {
    m = { byCode: new Map(), byZip: new Map() };
    for (const l of src.places.localities) {
      if (!l.zips) {
        m.byCode.set(`${l.state}:${l.kind}:${l.code}`, l);
        continue;
      }
      for (const z of l.zips) {
        const k = `${l.state}:${z}`;
        const list = m.byZip.get(k);
        if (list) list.push(l);
        else m.byZip.set(k, [l]);
      }
    }
    localityIndex.set(src, m);
  }
  return m;
}
function localityOf(src: TigerSource, state: string, kind: Locality["kind"], code: string) {
  return code ? indexOf(src).byCode.get(`${state}:${kind}:${code}`) : undefined;
}

/**
 * The town an entry is shown in: the one the query named, else its place,
 * else its county subdivision; on a disc whose ranges name no town, the
 * town that holds the entry's ZIP when the post office files the ZIP under
 * that one name only.
 */
function townName(src: TigerSource, state: string, e: AddressEntry, q: AddressQuery): string {
  const place = localityOf(src, state, "place", e.place);
  const cousub = localityOf(src, state, "cousub", e.cousub);
  const byZip = e.zip ? (indexOf(src).byZip.get(`${state}:${e.zip}`) ?? []) : [];
  if (q.place !== undefined) {
    if (place && foldWord(place.name) === q.place) return place.name;
    if (cousub && foldWord(cousub.name) === q.place) return cousub.name;
    const named = byZip.find(townMatcher(q.place));
    if (named) return named.name;
  }
  return place?.name ?? cousub?.name ?? (byZip.length === 1 ? atIndex(byZip, 0).name : "");
}

/**
 * Looks an address up on a TIGER edition (see the file header). `src` is
 * the edition's opened disc, null when the edition has none to read;
 * `shards(state)` opens a state's address shard (FIPS), and rejects when the
 * disc has no shard for it. `trace` receives the `[atlas-address]` lines.
 */
export async function searchAddress(
  src: TigerSource | null,
  shards: (state: string) => Promise<AddressShard>,
  edition: string,
  query: string,
  trace?: (line: string) => void,
): Promise<AddressAnswer> {
  const t = (line: string): void => trace?.(line);
  const european = edition === "atlas-europe-2005";
  if (!looksLikeAddress(query, european)) return { kind: "hits", hits: [] };
  const editionYear = addressEditionYear(edition);
  if (editionYear === null) {
    t(`${edition}: not an edition with addresses`);
    return { kind: "needTiger" };
  }
  const year = src?.year ?? editionYear;
  if (!src) {
    t(`${edition}: the disc has no address data`);
    return { kind: "noAddressData", year };
  }
  const parse = european
    ? parseEuropeanAddress(query, src.places.zips)
    : parseAddress(query, !!(src.regionalStreets || src.streets));
  t(
    `parse ${JSON.stringify(query)} → ${parse.kind}` +
      (parse.kind === "query"
        ? ` ${parse.queries.map((q) => `[${String(q.number)} ${q.dirp}|${q.core}|${q.type}|${q.dirs} place=${q.place ?? "-"} state=${q.state ?? "-"} zip=${q.zip ?? "-"}]`).join(" ")}`
        : ""),
  );
  if (parse.kind === "no-locality") return { kind: "needLocality" };
  if (parse.kind !== "query") return { kind: "notFound", year };
  const first = atIndex(parse.queries, 0);
  const states = statesFor(first, src);
  t(`states ${states.join(",") || "(none)"}`);

  const hits: Hit[] = [];
  /** Each hit's block, for telling alike rows apart. */
  const blocks = new Map<Hit, string>();
  const seen = new Set<string>();
  for (const state of states) {
    if (hits.length >= ADDRESS_HITS) break;
    let shard: AddressShard;
    try {
      shard = await shards(state);
    } catch (err) {
      t(`state ${state}: no address shard (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }
    const entries = await addressCandidates(shard, parse.queries);
    const codes = townCodes(first, src, state);
    const matched = matchEntries(parse.queries, entries, codes, european);
    t(
      `state ${state}: ${String(entries.length)} candidates over ${String(new Set(parse.queries.map((q) => q.core)).size)} cores;` +
        ` town codes place ${[...codes.places].join(",") || "-"} cousub ${[...codes.cousubs].join(",") || "-"} zip ${[...(codes.zips ?? [])].join(",") || "-"};` +
        ` ${String(matched.length)} in range`,
    );
    for (const e of matched) {
      if (hits.length >= ADDRESS_HITS) break;
      // One side of one chain is one place, whichever of its names matched.
      const k = `${String(e.tlid)}:${e.side}`;
      if (seen.has(k)) continue;
      seen.add(k);
      // The chain by id: it may be drawn-only (the 1980 streets all are),
      // so not among its tile's routable chains.
      const pts = await src.chainPoints(e.tlid);
      const at = interpolate(e, first.number, pts);
      const town = townName(src, state, e, first);
      const where = [town, [ABBR_BY_FIPS.get(state) ?? "", e.zip].filter(Boolean).join(" ")]
        .filter(Boolean)
        .join(", ");
      const approx = at.approx && year !== 1992;
      const label = european
        ? `${streetLabel(e)} ${String(first.number)}`
        : `${String(first.number)} ${streetLabel(e)}`;
      const same = hits.find(
        (h) =>
          h.label === label &&
          h.detail.startsWith(where) &&
          haversineMeters(h.lon, h.lat, at.lon, at.lat) <= SAME_PLACE_METERS,
      );
      if (same) {
        t(`chain ${String(e.tlid)}${e.side}: the same address as ${same.id}`);
        continue;
      }
      const hit: Hit = {
        id: `addr:${String(e.tlid)}:${e.side}:${String(first.number)}`,
        label,
        detail: approx ? `${where} · approx.` : where,
        marks: [],
        lon: at.lon,
        lat: at.lat,
        extent: [
          at.lon - ADDRESS_EXTENT_DEG,
          at.lat - ADDRESS_EXTENT_DEG,
          at.lon + ADDRESS_EXTENT_DEG,
          at.lat + ADDRESS_EXTENT_DEG,
        ],
      };
      hits.push(hit);
      blocks.set(hit, `nos. ${String(Math.min(e.from, e.to))}–${String(Math.max(e.from, e.to))}`);
    }
  }
  if (hits.length === 0) return { kind: "notFound", year };
  // Rows that still read alike are different blocks: say which.
  for (const h of hits) {
    const alike = hits.filter((x) => x.label === h.label && x.detail === h.detail);
    if (alike.length < 2) continue;
    for (const x of alike)
      if (!x.detail.includes(" · nos. ")) x.detail += ` · ${must(blocks.get(x), "blocks.get(x)")}`;
  }
  // The cap kept the first matches (the typed parse's first); listed by town,
  // a stable sort, so within a town they stay first.
  hits.sort((a, b) => a.detail.localeCompare(b.detail));
  return { kind: "hits", hits };
}
