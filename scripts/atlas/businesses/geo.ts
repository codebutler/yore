// scripts/atlas/businesses/geo.ts — pass 2a of the businesses build: place
// one (year, state)'s spilled listings on the street discs (geocode.ts, the
// ladder of spec ruling 4) and write one line per listing, in the spill's
// order, under <work>/geo/<year>/<ST>.tsv.gz:
//
//   lon \t lat \t precision (0–2) \t source year \t the disc's own code (−1: ours) \t address kind
//
// with lon empty when the listing could not be placed. Each (year, state) is
// its own process, so a national run spreads over cores and every process
// keeps a small heap; state.ts then joins the years without reading a disc.
//
//   bun scripts/atlas/businesses/geo.ts --work <dir> --year 1995 --state CT --disc 1992=<iso> …

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { LISTING_YEARS, type ListingYear } from "./read.ts";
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

/** Places one (year, state)'s listings; the lines in spill order. */
export async function geocodeYear(
  st: string,
  year: ListingYear,
  work: string,
  discs: ReadonlyMap<number, StreetDisc>,
): Promise<GeoLine[]> {
  const listings = await readSpill(work, year, st);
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
    if (l.lon !== undefined && l.lat !== undefined && l.prec !== undefined) {
      const own = ownPrecision(year, l.prec);
      out[i] = {
        lon: l.lon,
        lat: l.lat,
        prec: own.prec,
        source: year,
        sp: l.prec,
        kind: own.kind,
      };
      continue;
    }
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
    out[i] = g;
  }
  return out;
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
  const t0 = performance.now();
  const lines = await geocodeYear(st, year, work, discs);
  writeGeo(work, year, st, lines);
  const placed = lines.filter((g) => !Number.isNaN(g.lon)).length;
  console.log(
    `${st} ${String(year)}: ${String(lines.length)} listings, ${String(lines.length - placed)} unplaced, ${String(Math.round(performance.now() - t0))} ms`,
  );
}
