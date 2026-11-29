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

/** A capitals name as shown: "WINSTON-SALEM" → "Winston-Salem", "O'FALLON" → "O'Fallon". */
export function townLabel(city: string): string {
  return city
    .toLowerCase()
    .replace(/(^|[\s\-./(])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase())
    .replace(/(^|\s)([od])'(\p{L})/giu, (_, sep: string, p: string, c: string) => {
      return `${sep}${p.toUpperCase()}'${c.toUpperCase()}`;
    });
}

/** What `postalTowns` made of one state's rows. */
export interface PostalTowns {
  localities: Locality[];
  /** Rows whose ZIP no chain of the state's file carries. */
  rowsOffDisc: number;
}

/**
 * One state's towns: one locality per name and post office (`finance`, the
 * locality's `code`) — two offices that share a name (Indiana's fourteen
 * Washingtons) are two towns — carrying the ZIP codes that office files
 * under the name and that some chain in `chainsByZip` carries. Its point is
 * `localityPoint` over those chains, `roads` their count. Sorted by name, then
 * office, so the disc does not depend on the table's order.
 */
export function postalTowns(
  state: string,
  rows: readonly CityRow[],
  chainsByZip: ReadonlyMap<string, TigerChain[]>,
): PostalTowns {
  const towns = new Map<string, { city: string; finance: string; zips: string[] }>();
  let rowsOffDisc = 0;
  for (const r of rows) {
    if (!chainsByZip.has(r.zip)) {
      rowsOffDisc++;
      continue;
    }
    const k = `${r.city}|${r.finance}`;
    const t = towns.get(k);
    if (!t) towns.set(k, { city: r.city, finance: r.finance, zips: [r.zip] });
    else if (!t.zips.includes(r.zip)) t.zips.push(r.zip);
  }
  const localities: Locality[] = [];
  const sorted = [...towns.values()].sort(
    (a, b) =>
      (a.city < b.city ? -1 : a.city > b.city ? 1 : 0) ||
      (a.finance < b.finance ? -1 : a.finance > b.finance ? 1 : 0),
  );
  for (const t of sorted) {
    t.zips.sort();
    const seen = new Set<number>();
    const chains: TigerChain[] = [];
    for (const z of t.zips)
      for (const c of chainsByZip.get(z) ?? [])
        if (!seen.has(c.tlid)) {
          seen.add(c.tlid);
          chains.push(c);
        }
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
      zips: t.zips,
    });
  }
  return { localities, rowsOffDisc };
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
