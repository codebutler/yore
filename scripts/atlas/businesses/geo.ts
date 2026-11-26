// scripts/atlas/businesses/geo.ts — pass 2a of the businesses build: place
// one (year, state)'s spilled listings on the street discs (geocode.ts, the
// ladder of spec ruling 4) and write one line per listing, in the spill's
// order, under <work>/geo/<year>/<ST>.tsv.gz:
//
//   lon \t lat \t precision (0–3) \t source year \t the disc's own code (−1: ours) \t address kind
//
// with lon empty when the listing could not be placed. Each (year, state) is
// its own process, so a national run spreads over cores and every process
// keeps a small heap; state.ts then joins the years without reading a disc.
//
// A listing that would fall back to its ZIP's centre but carries a ZIP+4 and a
// house number is placed through the 1996 ZIP+4 file (ninedigit.ts) when one
// street of its ZIP+4 holds that number: the number is interpolated on that
// street as the USPS spells it, and only an interpolated answer is kept.
//
//   bun scripts/atlas/businesses/geo.ts --work <dir> --year 1995 --state CT --disc 1992=<iso> … [--ninedigit <iso>] [--patch]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { LISTING_YEARS, type ListingYear } from "./read.ts";
import { readSpill } from "./spill.ts";
import { StreetDisc, askDisc, geocode, parseListingAddress, type Precision } from "./geocode.ts";
import { NineDigit, rangesHolding } from "./ninedigit.ts";
import { discOrder } from "./years.ts";

/**
 * Precision codes as stored: 0 interpolated, 1 street, 2 zip, 3 ZIP+4 (the
 * number interpolated on its ZIP+4's street). 3 was added after 2, so an
 * older disc's codes keep their meaning; rank them with `precisionRank`.
 */
export const PRECISIONS: readonly (Precision | "zip4")[] = [
  "interpolated",
  "street",
  "zip",
  "zip4",
];

/** How good a stored precision is, best first: interpolated, street, ZIP+4, ZIP, unplaced. */
export function precisionRank(prec: number): number {
  return [0, 1, 3, 2][prec] ?? 9;
}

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
 * Business Credit Ratings 2002's own points (brus.ts): every one is an
 * address point (`BRUS_ADDRESS_POINT`, measured on Connecticut).
 */
export function creditRatingsPrecision(code: number): number {
  return code === 1 ? 0 : 2;
}

/** How a year's own points are read: Select Phone 2000's codes, or Credit Ratings 2002's. */
function ownPrecision(year: ListingYear, code: number): { prec: number; kind: string } {
  return year === 2002
    ? { prec: creditRatingsPrecision(code), kind: "creditRatings" }
    : { prec: selectPhonePrecision(code), kind: "selectPhone" };
}

/** One listing's placement. */
export interface GeoLine {
  /** Degrees; NaN when unplaced. */
  lon: number;
  lat: number;
  prec: number;
  source: number;
  sp: number;
  kind: string;
}

export function geoPath(work: string, year: number, st: string): string {
  return join(work, "geo", String(year), `${st}.tsv.gz`);
}

export function geoLineText(g: GeoLine): string {
  return Number.isNaN(g.lon)
    ? `\t\t\t\t\t${g.kind}`
    : `${g.lon.toFixed(6)}\t${g.lat.toFixed(6)}\t${String(g.prec)}\t${String(g.source)}\t${String(g.sp)}\t${g.kind}`;
}

export function parseGeoLine(line: string): GeoLine {
  const [lon = "", lat = "", prec = "", source = "", sp = "", kind = ""] = line.split("\t");
  if (lon === "") return { lon: NaN, lat: NaN, prec: 9, source: 0, sp: -1, kind };
  return {
    lon: Number(lon),
    lat: Number(lat),
    prec: Number(prec),
    source: Number(source),
    sp: Number(sp),
    kind,
  };
}

/**
 * Places one (year, state)'s listings; the lines in spill order. With
 * `previous` (an earlier run's lines for the same spill), a line placed at
 * an address or a street's middle is kept as it was and only the rest are
 * placed again: the ladder gives them the same answer, so a run that only
 * changes how ZIP-level lines are placed need not ask the street discs again.
 */
export async function geocodeYear(
  st: string,
  year: ListingYear,
  work: string,
  discs: ReadonlyMap<number, StreetDisc>,
  zip4?: NineDigit,
  previous?: readonly GeoLine[],
): Promise<GeoLine[]> {
  const listings = await readSpill(work, year, st);
  if (previous && previous.length !== listings.length)
    throw new Error(`geo: ${st} ${String(year)}: the previous run has another number of lines`);
  const order = discOrder(year)
    .map((y) => discs.get(y))
    .filter((d): d is StreetDisc => d !== undefined);
  const out: GeoLine[] = Array.from({ length: listings.length });
  // Visited sorted by ZIP and street, so a core's ranges and a street's
  // tiles are read once and stay cached; written back in spill order.
  const idx = listings.map((_, i) => i);
  const key = (i: number) => {
    const l = listings[i];
    return l ? `${l.zip}|${l.street}` : "";
  };
  idx.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const memo = new Map<string, GeoLine>();
  for (const i of idx) {
    const l = listings[i];
    if (!l) continue;
    const before = previous?.[i];
    if (before && before.prec < 2) {
      out[i] = before;
      continue;
    }
    let own: GeoLine | null = null;
    if (l.lon !== undefined && l.lat !== undefined && l.prec !== undefined) {
      const p = ownPrecision(year, l.prec);
      own = { lon: l.lon, lat: l.lat, prec: p.prec, source: year, sp: l.prec, kind: p.kind };
      // A directory's own address or block point is used as it is (owner's
      // rulings); its ZIP-level point is bettered only by the listing's ZIP+4.
      if (own.prec < 2) {
        out[i] = own;
        continue;
      }
      if (year !== 2002) {
        out[i] = (await byZip4(zip4, order, l)) ?? own;
        continue;
      }
    }
    // Credit Ratings 2002's uncorrected records are at their ZIP's centre on
    // the disc: the street discs place them, and the disc's point is kept for
    // a record they cannot place at all.
    const k = `${l.street}|${l.city}|${l.zip}`;
    let g = memo.get(k);
    if (!g) {
      const a = parseListingAddress(l.street, l.city, l.st, l.zip);
      const r = order.length ? await geocode(order, a) : null;
      g = r
        ? {
            lon: r.lon,
            lat: r.lat,
            prec: PRECISIONS.indexOf(r.precision),
            source: r.source,
            sp: -1,
            kind: a.kind,
          }
        : { lon: NaN, lat: NaN, prec: 9, source: 0, sp: -1, kind: a.kind };
      memo.set(k, g);
    }
    let line = g.prec === 2 || Number.isNaN(g.lon) ? ((await byZip4(zip4, order, l)) ?? g) : g;
    if (Number.isNaN(line.lon) && own) line = own;
    out[i] = line;
  }
  return out;
}

/**
 * A listing's ZIP+4 placement: the one street of its ZIP+4 whose range holds
 * its house number, interpolated there; null when there is no such street,
 * or more than one, or the street discs cannot interpolate it.
 */
export async function byZip4(
  zip4: NineDigit | undefined,
  order: readonly StreetDisc[],
  l: { street: string; city: string; st: string; zip: string; zip4: string },
): Promise<GeoLine | null> {
  if (!zip4 || !/^\d{4}$/.test(l.zip4)) return null;
  const m = /^(\d+)\s/.exec(l.street);
  if (!m) return null;
  const n = Number(m[1]);
  const ranges = (await zip4.rangesOf(l.zip)).get(l.zip4) ?? [];
  const names = new Set(
    rangesHolding(ranges, n).map((r) =>
      [r.predir, r.name, r.suffix, r.postdir].filter(Boolean).join(" "),
    ),
  );
  const [street] = names;
  if (names.size !== 1 || !street) return null;
  const a = parseListingAddress(`${String(n)} ${street}`, l.city, l.st, l.zip);
  for (const d of order) {
    const ans = await askDisc(d, a);
    if (ans.interpolated)
      return {
        lon: ans.interpolated.lon,
        lat: ans.interpolated.lat,
        prec: 3,
        source: d.year,
        sp: -1,
        kind: a.kind,
      };
  }
  return null;
}

export function writeGeo(work: string, year: number, st: string, lines: readonly GeoLine[]): void {
  const path = geoPath(work, year, st);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, gzipSync(lines.map(geoLineText).join("\n"), { level: 6 }));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const work = opt("--work") ?? "";
  const st = opt("--state") ?? "";
  const year = LISTING_YEARS.find((y) => String(y) === opt("--year"));
  if (!work || !st || year === undefined)
    throw new Error("usage: geo.ts --work <dir> --year <Y> --state <ST> --disc <year>=<iso> …");
  const discs = new Map<number, StreetDisc>();
  for (let i = 0; i < args.length; i++)
    if (args[i] === "--disc") {
      const [y, p] = (args[i + 1] ?? "").split("=");
      if (discOrder(year).includes(Number(y)))
        discs.set(Number(y), await StreetDisc.open(Bun.file(p ?? "")));
    }
  const nine = opt("--ninedigit");
  const zip4 = nine ? await NineDigit.open(Bun.file(nine)) : undefined;
  // --patch: keep the existing file's address- and street-level lines.
  const previous = args.includes("--patch")
    ? gunzipSync(readFileSync(geoPath(work, year, st)))
        .toString("utf8")
        .split("\n")
        .map(parseGeoLine)
    : undefined;
  const t0 = performance.now();
  const lines = await geocodeYear(st, year, work, discs, zip4, previous);
  writeGeo(work, year, st, lines);
  const placed = lines.filter((g) => !Number.isNaN(g.lon)).length;
  console.log(
    `${st} ${String(year)}: ${String(lines.length)} listings, ${String(lines.length - placed)} unplaced, ${String(Math.round(performance.now() - t0))} ms`,
  );
}
