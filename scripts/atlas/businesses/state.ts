// scripts/atlas/businesses/state.ts — pass 2b of the businesses build, one
// state at a time: read the state's spilled listings for every year and
// their placements (geo.ts wrote them, one line per listing), and join the
// years' listings of one business into one entry (spec ruling 6).
//
// Years are read newest first, so an entry shows its newest listing's name,
// address and phone. A listing joins an entry by the rules of
// `sameBusiness` (the same name and address line; the same phone and house
// number with a telling word in common; or the same address with two); it
// adds its year to the entry's years, a SIC when the entry has none (the
// 1996 disc has none), and its point when that is more precise than the
// entry's (a tie keeps the newer year's), unless the entry's point is a
// directory's own (Credit Ratings 2002's or Select Phone 2000's; years are
// joined newest first, so 2002's wins), which stays.
// A listing that cannot be placed at all is counted (`unmatched`); an entry
// none of whose listings could be placed is not written.
//
//   bun scripts/atlas/businesses/state.ts --work <dir> --state CT
// writes <work>/out/<ST>.jsonl.gz (one JSON array per entry, `EntryRow`)
// and <work>/out/<ST>.json (counts). Headless.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { foldWord } from "../../../apps/atlas/tiger/vocab.ts";
import { LISTING_YEARS, type Listing, type ListingYear } from "./read.ts";
import { readSpill } from "./spill.ts";
import { geoPath, parseGeoLine, precisionRank, type GeoLine } from "./geo.ts";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

export { PRECISIONS, selectPhonePrecision } from "./geo.ts";

/** A (year, state)'s placements, or null when geo.ts has not written them. */
export function readGeo(work: string, year: number, st: string): GeoLine[] | null {
  const path = geoPath(work, year, st);
  if (!existsSync(path)) return null;
  const text = gunzipSync(readFileSync(path)).toString("utf8");
  return text ? text.split("\n").map(parseGeoLine) : [];
}

/**
 * One entry as written: name, street, city, ZIP, phone (10 digits or ""),
 * SIC (6 digits or ""), years (bit i = LISTING_YEARS[i]), lon and lat
 * (1e-5 degrees), precision (0–3, geo.ts), the source year (the street disc's, or
 * the directory's year for its own point), the directory's raw code (−1: ours),
 * and Listed Since ("MM/YYYY" or "").
 */
export type EntryRow = [
  string,
  string,
  string,
  string,
  string,
  string,
  number,
  number,
  number,
  number,
  number,
  number,
  string,
  string?,
];

interface Entry {
  name: string;
  street: string;
  city: string;
  zip: string;
  phone: string;
  fax: string;
  sic: string;
  years: number;
  lon: number;
  lat: number;
  prec: number;
  source: number;
  sp: number;
  since: string;
  tokens: string[];
}

export interface StateCounts {
  state: string;
  /** Per year: listings read, distinct addresses, and listings placed at each precision. */
  years: Record<
    string,
    {
      listings: number;
      addresses: number;
      interpolated: number;
      street: number;
      zip: number;
      zip4: number;
      unmatched: number;
      ownPoint: number;
      byKind: Record<string, number>;
    }
  >;
  entries: number;
  unplacedEntries: number;
  ms: number;
}

/** The fold of a business name for joining: letters and digits only. */
export function nameKey(name: string): string {
  return foldWord(name)
    .replace(/[^A-Z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function houseNumber(street: string): string {
  return /^\s*(\d+)/.exec(street)?.[1] ?? "";
}

/** How many of a key's entries a listing is compared with, newest first. */
const JOIN_SCAN = 64;

/** Words that say nothing about which business it is. */
const STOP = new Set(
  "THE AND INC CO CORP CORPORATION LLC LTD OF CTR CENTER SVC SVCS SERVICE SERVICES ASSOC ASSOCIATES CO INTL INTERNATIONAL COMPANY GROUP DR DDS MD PC PA".split(
    " ",
  ),
);

/** A name's telling words (three letters or more, no stop words), sorted. */
export function nameTokens(name: string): string[] {
  return [...new Set(nameKey(name).split(" "))].filter((w) => w.length >= 3 && !STOP.has(w)).sort();
}

function shared(a: readonly string[], b: readonly string[]): number {
  let n = 0;
  for (const w of a) if (b.includes(w)) n++;
  return n;
}

/**
 * Whether a listing is the business an entry is (spec ruling 6), given the
 * key that found it: the same name and address line always; the same phone
 * at the same house number when the names share a telling word ("Horton R
 * H International", "R H Horton Intl"); the same address line when they
 * share two and at least half of the shorter name's ("Brunoli Fred & Sons
 * Inc", "Fred Brunoli & Sons Inc"). A new business at an old one's address
 * and phone ("Abdows Big Boy", then "Bickford's") is not.
 */
export function sameBusiness(
  kind: "n" | "p" | "a",
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (kind === "n") return true;
  const s = shared(a, b);
  if (kind === "p") return s >= 1;
  return s >= 2 && s * 2 >= Math.min(a.length, b.length);
}

/** The keys a listing may join an entry by, strongest first. */
export function joinKeys(
  l: Pick<Listing, "name" | "street" | "zip" | "phone">,
): ["n" | "p" | "a", string][] {
  const street = foldWord(l.street);
  const keys: ["n" | "p" | "a", string][] = [["n", `n:${nameKey(l.name)}|${l.zip}|${street}`]];
  if (l.phone) keys.push(["p", `p:${l.phone}|${l.zip}|${houseNumber(l.street)}`]);
  if (street) keys.push(["a", `a:${l.zip}|${street}`]);
  return keys;
}

/** Which listing years each state was published in (a disc's regions). */
export function yearBit(year: ListingYear): number {
  return 1 << LISTING_YEARS.indexOf(year);
}

export async function buildState(
  st: string,
  work: string,
  log?: (s: string) => void,
): Promise<{ rows: EntryRow[]; counts: StateCounts }> {
  const t0 = performance.now();
  const counts: StateCounts = { state: st, years: {}, entries: 0, unplacedEntries: 0, ms: 0 };
  const entries: Entry[] = [];
  /** Each key's entries (a phone or an address may be several businesses'). */
  const byKey = new Map<string, number[]>();

  for (const year of [...LISTING_YEARS].reverse()) {
    const listings = await readSpill(work, year, st);
    const geo = readGeo(work, year, st) ?? [];
    if (listings.length && geo.length !== listings.length)
      throw new Error(
        `${st} ${String(year)}: ${String(geo.length)} placements for ${String(listings.length)} listings (run geo.ts)`,
      );
    const c = {
      listings: listings.length,
      addresses: new Set(listings.map((l) => `${l.street}|${l.city}|${l.zip}`)).size,
      interpolated: 0,
      street: 0,
      zip: 0,
      zip4: 0,
      unmatched: 0,
      ownPoint: 0,
      byKind: {} as Record<string, number>,
    };
    counts.years[String(year)] = c;
    for (const [i, l] of listings.entries()) {
      const g = geo[i];
      if (g) c.byKind[g.kind] = (c.byKind[g.kind] ?? 0) + 1;
      if (g?.sp !== undefined && g.sp >= 0) c.ownPoint++;
      const point = g && !Number.isNaN(g.lon) ? g : null;
      if (!point) c.unmatched++;
      else if (point.prec === 0) c.interpolated++;
      else if (point.prec === 1) c.street++;
      else if (point.prec === 3) c.zip4++;
      else c.zip++;
      const keys = joinKeys(l);
      const tokens = nameTokens(l.name);
      let at: number | undefined;
      for (const [kind, k] of keys) {
        const list = byKey.get(k) ?? [];
        // A tower's address is thousands of businesses: the newest
        // JOIN_SCAN are the ones a listing can still be (spec ruling 6).
        for (let j = list.length - 1; j >= Math.max(0, list.length - JOIN_SCAN); j--) {
          const ix = list[j] ?? -1;
          const e = entries[ix];
          if (e && sameBusiness(kind, tokens, e.tokens)) {
            at = ix;
            break;
          }
        }
        if (at !== undefined) break;
      }
      const sic = l.sic[0] ?? "";
      if (at === undefined) {
        at = entries.length;
        entries.push({
          name: l.name,
          street: l.street,
          city: l.city,
          zip: l.zip,
          phone: l.phone,
          fax: l.fax ?? "",
          sic,
          years: yearBit(year),
          lon: point?.lon ?? NaN,
          lat: point?.lat ?? NaN,
          prec: point?.prec ?? 9,
          source: point?.source ?? 0,
          sp: point?.sp ?? -1,
          since: l.since,
          tokens,
        });
      } else {
        const e = entries[at];
        if (e) {
          e.years |= yearBit(year);
          if (!e.sic && sic) e.sic = sic;
          if (!e.phone && l.phone) e.phone = l.phone;
          if (
            l.fax &&
            e.phone === l.phone &&
            e.street === l.street &&
            e.zip === l.zip &&
            e.name === l.name
          )
            e.fax = l.fax;
          // A directory's own point is kept (owner's rulings: Select Phone
          // 2000's, Credit Ratings 2002's; the newest year comes first); else
          // the more precise point wins.
          if (
            point &&
            e.sp < 0 &&
            (point.sp >= 0 || precisionRank(point.prec) < precisionRank(e.prec))
          ) {
            e.lon = point.lon;
            e.lat = point.lat;
            e.prec = point.prec;
            e.source = point.source;
            e.sp = point.sp;
          }
        }
      }
      for (const [, k] of keys) {
        const list = byKey.get(k);
        if (!list) byKey.set(k, [at]);
        else if (list[list.length - 1] !== at && !list.slice(-JOIN_SCAN).includes(at))
          list.push(at);
      }
    }
    log?.(
      `${st} ${String(year)}: ${String(listings.length)} listings, ${String(c.unmatched)} unmatched`,
    );
  }

  const rows: EntryRow[] = [];
  for (const e of entries) {
    if (e.prec === 9) {
      counts.unplacedEntries++;
      continue;
    }
    const row: EntryRow = [
      e.name,
      e.street,
      e.city,
      e.zip,
      e.phone,
      e.sic,
      e.years,
      Math.round(e.lon * 1e5),
      Math.round(e.lat * 1e5),
      e.prec,
      e.source,
      e.sp,
      e.since,
    ];
    if (e.fax) row.push(e.fax);
    rows.push(row);
  }
  counts.entries = rows.length;
  counts.ms = Math.round(performance.now() - t0);
  return { rows, counts };
}

export function outPath(work: string, st: string): string {
  return join(work, "out", `${st}.jsonl.gz`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const work = opt("--work") ?? "";
  const states = (opt("--state") ?? "").split(",").filter(Boolean);
  mkdirSync(join(work, "out"), { recursive: true });
  for (const st of states) {
    const { rows, counts } = await buildState(st, work, (s) => {
      console.log(s);
    });
    writeFileSync(
      outPath(work, st),
      gzipSync(rows.map((r) => JSON.stringify(r)).join("\n"), { level: 6 }),
    );
    writeFileSync(join(work, "out", `${st}.json`), JSON.stringify(counts, null, 1));
    console.log(`${st}: ${String(counts.entries)} entries in ${String(counts.ms)} ms`);
  }
}
