// scripts/atlas/tiger94/ctyst.ts
// The city table of ABI's STREETS disc, GC_CTYST.DB (shipped SZDD-compressed
// as GC_CTYST.DB_, szdd.ts): the geocoder's list of the names the Postal
// Service accepts for each ZIP code. It is a dBASE III table (version byte
// 0x03, last updated 1995-12-28 by its header), 74,001 records of 42 bytes
// after a 161-byte header, four character fields:
//
//   ZIP      C5   the ZIP code
//   FINANCE  C6   the post office's finance number (one per office)
//   STATE    C2   the state's postal abbreviation
//   CITY     C28  the name, capitals, cut at 28 characters
//
// A ZIP has one row per name: the office's own ("WINCHESTER"), the
// villages and stations it serves ("WINSTED", "GREELEY SQUARE") and
// abbreviations ("E GLSTNBRY"), with no flag for the preferred one. The
// GHP street files name no town, only a ZIP per range, so this table is
// how a 1994 address is found by town (docs/superpowers/specs/2026-11-24-
// atlas-tiger94.md § 9): `postalTowns` turns one state's rows into
// localities that carry their ZIP codes (`Locality.zips`). Pure.

import { postalTownKey } from "../../../apps/atlas/tiger/vocab.ts";
import type { Locality } from "../../../apps/atlas/tiger/format.ts";
import type { TigerChain } from "../tiger/county.ts";
import { localityPoint } from "../tiger/county.ts";

/** One record of the city table. */
export interface CityRow {
  zip: string;
  finance: string;
  state: string;
  city: string;
}

/** The fields the table must have, in order, with their dBASE type and width. */
const FIELDS: readonly [string, number][] = [
  ["ZIP", 5],
  ["FINANCE", 6],
  ["STATE", 2],
  ["CITY", 28],
];

/**
 * Reads the dBASE III city table. Throws when the header's fields are not
 * ZIP/FINANCE/STATE/CITY as above, or the records do not fill the file.
 * Deleted records ("*") are counted, not returned.
 */
export function readCityTable(bytes: Uint8Array): { rows: CityRow[]; deleted: number } {
  if (bytes.length < 32 || bytes[0] !== 0x03)
    throw new Error("not a dBASE III table (version byte is not 0x03)");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(4, true);
  const headerLen = view.getUint16(8, true);
  const recordLen = view.getUint16(10, true);
  const latin1 = new TextDecoder("latin1");
  const fields: { name: string; width: number }[] = [];
  for (let at = 32; at + 32 <= headerLen && bytes[at] !== 0x0d; at += 32) {
    const raw = latin1.decode(bytes.subarray(at, at + 11));
    const name = raw.slice(0, raw.indexOf("\0") < 0 ? 11 : raw.indexOf("\0"));
    if (bytes[at + 11] !== 0x43) throw new Error(`field ${name}: not a character field`);
    fields.push({ name, width: bytes[at + 16] ?? 0 });
  }
  const want = FIELDS.map(([n, w]) => `${n}:${String(w)}`).join(",");
  const got = fields.map((f) => `${f.name}:${String(f.width)}`).join(",");
  if (got !== want) throw new Error(`city table fields ${got}, not ${want}`);
  if (recordLen !== 1 + FIELDS.reduce((s, [, w]) => s + w, 0))
    throw new Error(`record length ${String(recordLen)}, not 42`);
  if (headerLen + count * recordLen > bytes.length)
    throw new Error(
      `${String(count)} records of ${String(recordLen)} bytes overrun the file (${String(bytes.length)} bytes)`,
    );
  const rows: CityRow[] = [];
  let deleted = 0;
  for (let r = 0; r < count; r++) {
    const at = headerLen + r * recordLen;
    if (bytes[at] === 0x2a) {
      deleted++;
      continue;
    }
    const text = latin1.decode(bytes.subarray(at + 1, at + recordLen));
    rows.push({
      zip: text.slice(0, 5),
      finance: text.slice(5, 11),
      state: text.slice(11, 13),
      city: text.slice(13).trimEnd(),
    });
  }
  return { rows, deleted };
}

/** Atlas*GIS place-layer names, keyed by the state and spelling on the map. */
export function mapTownKeys(index: Uint8Array, geometry: Uint8Array): Set<string> {
  const header = 0xfe;
  const stride = 73;
  const view = new DataView(index.buffer, index.byteOffset, index.byteLength);
  const count = new DataView(geometry.buffer, geometry.byteOffset, geometry.byteLength).getUint32(
    0xb2,
    true,
  );
  const recordsEnd = header + count * stride;
  if (index.length !== recordsEnd + 2 || view.getUint16(recordsEnd, true) !== 0)
    throw new Error("invalid Atlas*GIS place index");
  const keys = new Set<string>();
  const text = new TextDecoder("latin1");
  for (let at = header; at < recordsEnd; at += stride) {
    const start = view.getUint32(at + 2, true);
    const end = start + view.getUint16(at + 6, true);
    const names = text.decode(geometry.subarray(start, end - 1));
    const [name, state] = names.split("\x04");
    if (name && state && /^[A-Z]{2}$/.test(state) && geometry[end - 1] === 0)
      keys.add(`${state}:${postalTownKey(name)}`);
  }
  return keys;
}

function officeName(r: CityRow): string {
  return `${r.state}:${r.finance}:${postalTownKey(r.city)}`;
}

/** All names keyed by ZIP. Distinct ZIPs per office spelling give a fallback
 * when the disc's place layers have no matching name. */
export function indexCityRows(rows: readonly CityRow[]) {
  const byZip = new Map<string, CityRow[]>();
  const zipsByName = new Map<string, Set<string>>();
  for (const r of rows) {
    const list = byZip.get(r.zip);
    if (list) list.push(r);
    else byZip.set(r.zip, [r]);
    const key = officeName(r);
    const zips = zipsByName.get(key);
    if (zips) zips.add(r.zip);
    else zipsByName.set(key, new Set([r.zip]));
  }
  return { byZip, zipsByName };
}

type CityIndex = ReturnType<typeof indexCityRows>;

/** Choose a display name only when the data distinguishes one. An exact
 * map name in the streets' state comes first. Otherwise use the unique
 * widest ZIP coverage within the office, for rows filed in that state. */
function displayRow(
  rows: CityRow[],
  state: string,
  index: CityIndex,
  mapNames: ReadonlySet<string>,
): CityRow | undefined {
  const mapped = rows.filter((r) => mapNames.has(`${state}:${postalTownKey(r.city)}`));
  if (mapped.length === 1) return mapped[0];
  let best: CityRow | undefined;
  let count = 0;
  for (const r of mapped.length ? mapped : rows.filter((r) => r.state === state)) {
    const n = index.zipsByName.get(officeName(r))?.size ?? 0;
    if (n > count) {
      best = r;
      count = n;
    } else if (n === count) best = undefined;
  }
  return best;
}

/** A capitals name as shown: "WINSTON-SALEM" → "Winston-Salem", "O'FALLON" → "O'Fallon". */
export function townLabel(city: string): string {
  return city
    .toLowerCase()
    .replace(/(^|[\s\-./(])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase())
    .replace(/(^|\s)([od])'(\p{L})/giu, (_, sep: string, p: string, c: string) => {
      return `${sep}${p.toUpperCase()}'${c.toUpperCase()}`;
    })
    .replace(/\bA ?F ?B\b/gi, "AFB");
}

/** What `postalTowns` made from one state's streets. */
export interface PostalTowns {
  localities: Locality[];
  /** ZIPs with at least one address range but no city table rows. */
  zipsWithoutTown: number;
  /** Source ZIPs joined to rows filed in another state. */
  crossStateZips: string[];
}

/** Indexed chain coordinates by ZIP, without holding full `TigerChain` objects in RAM. */
export interface ZipChainIndex {
  readonly byZip: ReadonlyMap<string, readonly number[]>;
  tlidAt(id: number): number;
  ptsAt(id: number): [number, number][];
}

function buildPostalTowns(
  state: string,
  abbr: string,
  index: CityIndex,
  zips: Iterable<string>,
  collectZipChains: (
    zip: string,
    seen: Set<number>,
    into: Pick<TigerChain, "tlid" | "pts">[],
  ) => void,
  mapNames: ReadonlySet<string>,
): PostalTowns {
  const towns = new Map<
    string,
    { city: string; finance: string; zips: Set<string>; displayZips: Set<string> }
  >();
  let zipsWithoutTown = 0;
  const crossStateZips: string[] = [];
  for (const zip of zips) {
    const candidates = index.byZip.get(zip);
    if (!candidates) {
      zipsWithoutTown++;
      continue;
    }
    const local = candidates.filter((r) => r.state === abbr);
    const rows = local.length ? local : candidates;
    if (!local.length) crossStateZips.push(zip);
    // Some rows differ only in spelling of an abbreviation (A F B / AFB).
    const spellings = new Map<string, CityRow>();
    for (const r of rows) spellings.set(officeName(r), r);
    const displayed = displayRow([...spellings.values()], abbr, index, mapNames);
    for (const [key, r] of spellings) {
      let town = towns.get(key);
      if (!town) {
        town = { city: r.city, finance: r.finance, zips: new Set(), displayZips: new Set() };
        towns.set(key, town);
      }
      town.zips.add(zip);
      if (r === displayed) town.displayZips.add(zip);
    }
  }
  const localities: Locality[] = [];
  const sorted = [...towns.values()].sort(
    (a, b) =>
      (a.city < b.city ? -1 : a.city > b.city ? 1 : 0) ||
      (a.finance < b.finance ? -1 : a.finance > b.finance ? 1 : 0),
  );
  for (const t of sorted) {
    const seen = new Set<number>();
    const chains: Pick<TigerChain, "tlid" | "pts">[] = [];
    for (const z of t.displayZips.size ? t.displayZips : t.zips) collectZipChains(z, seen, chains);
    chains.sort((a, b) => a.tlid - b.tlid);
    const [lon, lat] = localityPoint(chains);
    localities.push({
      kind: "place",
      state,
      county: "",
      code: t.finance,
      name: townLabel(t.city),
      lon: lon / 1e6,
      lat: lat / 1e6,
      roads: chains.length,
      zips: [...t.zips].sort(),
      ...(t.displayZips.size ? { postalTown: true } : {}),
    });
  }
  return { localities, zipsWithoutTown, crossStateZips: crossStateZips.sort() };
}

/**
 * One state's towns: one locality per name and post office (`finance`, the
 * locality's `code`) — two offices that share a name (Indiana's fourteen
 * Washingtons) are two towns — carrying the ZIP codes that office files
 * under the name and that some chain in `chainsByZip` carries. Its point is
 * `localityPoint` over the chains of the ZIPs it represents in Find (or all
 * its ZIPs for address aliases). `roads` counts the same chains.
 */
export function postalTowns(
  state: string,
  abbr: string,
  index: CityIndex,
  chainsByZip: ReadonlyMap<string, TigerChain[]>,
  mapNames: ReadonlySet<string>,
): PostalTowns {
  return buildPostalTowns(
    state,
    abbr,
    index,
    chainsByZip.keys(),
    (zip, seen, into) => {
      for (const c of chainsByZip.get(zip) ?? []) {
        if (!seen.has(c.tlid)) {
          seen.add(c.tlid);
          into.push(c);
        }
      }
    },
    mapNames,
  );
}

/** Variant of `postalTowns` reading chains from a compact `ZipChainIndex`. */
export function postalTownsFromIndex(
  state: string,
  abbr: string,
  index: CityIndex,
  zipChains: ZipChainIndex,
  mapNames: ReadonlySet<string>,
): PostalTowns {
  return buildPostalTowns(
    state,
    abbr,
    index,
    zipChains.byZip.keys(),
    (zip, seen, into) => {
      for (const zid of zipChains.byZip.get(zip) ?? []) {
        const tlid = zipChains.tlidAt(zid);
        if (!seen.has(tlid)) {
          seen.add(tlid);
          into.push({ tlid, pts: zipChains.ptsAt(zid) });
        }
      }
    },
    mapNames,
  );
}

/** Each ZIP code a chain's ranges carry, and the chains that carry it. */
export function chainsByZip(chains: readonly TigerChain[]): Map<string, TigerChain[]> {
  const out = new Map<string, TigerChain[]>();
  for (const c of chains) {
    const zips = new Set(c.ranges.map((r) => r.zip).filter(Boolean));
    for (const z of zips) {
      const list = out.get(z);
      if (list) list.push(c);
      else out.set(z, [c]);
    }
  }
  return out;
}
