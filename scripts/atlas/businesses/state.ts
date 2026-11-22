// scripts/atlas/businesses/state.ts — pass 2 of the businesses build, one
// state at a time: read the state's spilled listings for every year, place
// each on the street discs (geocode.ts, the ladder of spec ruling 4), and
// join the years' listings of one business into one entry (spec ruling 6).
//
// Years are read newest first, so an entry shows its newest listing's name,
// address and phone. A listing joins an entry with the same phone, ZIP,
// house number and first word of the name, or with the same name and
// address line in the same ZIP; it adds its year to the entry's years, a
// SIC when the entry has none (the 1996 disc has none), and its point when
// that is more precise than the entry's (a tie keeps the newer year's).
// A listing that cannot be placed at all is counted (`unmatched`); an entry
// none of whose listings could be placed is not written.
//
//   bun scripts/atlas/businesses/state.ts --work <dir> --state CT --disc 1992=<iso> …
// writes <work>/out/<ST>.jsonl.gz (one JSON array per entry, `EntryRow`)
// and <work>/out/<ST>.json (counts). Headless.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { foldWord } from "../../../apps/atlas/tiger/vocab.ts";
import { LISTING_YEARS, type Listing, type ListingYear } from "./read.ts";
import { readSpill } from "./spill.ts";
import { StreetDisc, geocode, parseListingAddress, type Precision } from "./geocode.ts";
import { discOrder } from "./years.ts";

/** Precision codes as stored: 0 interpolated, 1 street, 2 zip. */
export const PRECISIONS: readonly Precision[] = ["interpolated", "street", "zip"];

/**
 * Select Phone 2000's own precision codes, as measured on CT, NY, CA and TX
 * (spec ruling 5): 3 varies within a ZIP+4 (an address point), 1 and 2 are
 * one point per ZIP+4 (a block face: our "street"), 0 one point per ZIP.
 */
export function selectPhonePrecision(code: number): number {
  if (code === 3) return 0;
  if (code === 1 || code === 2) return 1;
  return 2;
}

/**
 * One entry as written: name, street, city, ZIP, phone (10 digits or ""),
 * SIC (6 digits or ""), years (bit i = LISTING_YEARS[i]), lon and lat
 * (1e-5 degrees), precision (0–2), the source year (the street disc's, or
 * 2000 for Select Phone's own point), Select Phone's raw code (−1: ours),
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
];

interface Entry {
  name: string;
  street: string;
  city: string;
  zip: string;
  phone: string;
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
      unmatched: number;
      selectPhone: number;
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
  discs: ReadonlyMap<number, StreetDisc>,
  log?: (s: string) => void,
): Promise<{ rows: EntryRow[]; counts: StateCounts }> {
  const t0 = performance.now();
  const counts: StateCounts = { state: st, years: {}, entries: 0, unplacedEntries: 0, ms: 0 };
  const entries: Entry[] = [];
  /** Each key's entries (a phone or an address may be several businesses'). */
  const byKey = new Map<string, number[]>();
  const memo = new Map<string, { lon: number; lat: number; prec: number; source: number } | null>();

  for (const year of [...LISTING_YEARS].reverse()) {
    const listings = await readSpill(work, year, st);
    const order = discOrder(year)
      .map((y) => discs.get(y))
      .filter((d): d is StreetDisc => d !== undefined);
    const c = {
      listings: listings.length,
      addresses: 0,
      interpolated: 0,
      street: 0,
      zip: 0,
      unmatched: 0,
      selectPhone: 0,
      byKind: {} as Record<string, number>,
    };
    counts.years[String(year)] = c;
    // Sorted by ZIP and street, so a core's shard blocks and a street's
    // tiles are read once and stay cached.
    listings.sort((a, b) =>
      a.zip === b.zip
        ? a.street < b.street
          ? -1
          : a.street > b.street
            ? 1
            : 0
        : a.zip < b.zip
          ? -1
          : 1,
    );
    const addrSeen = new Set<string>();
    let done = 0;
    let tGeo = 0;
    let tJoin = 0;
    for (const l of listings) {
      if (++done % 100_000 === 0)
        log?.(
          `${st} ${String(year)}: ${String(done)} (geocode ${String(Math.round(tGeo))} ms, join ${String(Math.round(tJoin))} ms)`,
        );
      const tg = performance.now();
      let point: { lon: number; lat: number; prec: number; source: number; sp: number } | null =
        null;
      if (l.lon !== undefined && l.lat !== undefined && l.prec !== undefined) {
        point = {
          lon: l.lon,
          lat: l.lat,
          prec: selectPhonePrecision(l.prec),
          source: 2000,
          sp: l.prec,
        };
        c.selectPhone++;
      } else {
        const a = parseListingAddress(l.street, l.city, l.st, l.zip);
        c.byKind[a.kind] = (c.byKind[a.kind] ?? 0) + 1;
        const key = `${order.map((d) => d.year).join(",")}|${l.street}|${l.city}|${l.zip}`;
        if (!addrSeen.has(key)) addrSeen.add(key);
        let g = memo.get(key);
        if (g === undefined && !memo.has(key)) {
          const r = await geocode(order, a);
          g = r
            ? { lon: r.lon, lat: r.lat, prec: PRECISIONS.indexOf(r.precision), source: r.source }
            : null;
          memo.set(key, g);
        }
        if (g) point = { ...g, sp: -1 };
      }
      const tj = performance.now();
      tGeo += tj - tg;
      if (!point) c.unmatched++;
      else if (point.prec === 0) c.interpolated++;
      else if (point.prec === 1) c.street++;
      else c.zip++;

      const keys = joinKeys(l);
      const tokens = nameTokens(l.name);
      let at: number | undefined;
      for (const [kind, k] of keys) {
        for (const i of byKey.get(k) ?? []) {
          const e = entries[i];
          if (e && sameBusiness(kind, tokens, e.tokens)) {
            at = i;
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
          if (point && point.prec < e.prec) {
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
        else if (!list.includes(at)) list.push(at);
      }
      tJoin += performance.now() - tj;
    }
    c.addresses = addrSeen.size;
    log?.(
      `${st} ${String(year)}: ${String(listings.length)} listings, ${String(c.unmatched)} unmatched`,
    );
  }

  const rows: EntryRow[] = [];
  for (const e of entries) {
    if (e.prec > 2) {
      counts.unplacedEntries++;
      continue;
    }
    rows.push([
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
    ]);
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
  const discs = new Map<number, StreetDisc>();
  for (let i = 0; i < args.length; i++)
    if (args[i] === "--disc") {
      const [y, p] = (args[i + 1] ?? "").split("=");
      discs.set(Number(y), await StreetDisc.open(Bun.file(p ?? "")));
    }
  mkdirSync(join(work, "out"), { recursive: true });
  for (const st of states) {
    const { rows, counts } = await buildState(st, work, discs, (s) => {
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
