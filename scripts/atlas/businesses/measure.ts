// scripts/atlas/businesses/measure.ts — the geocoder's hit rates on one state
// (or one county of it), per listing year, before anything national runs.
// Prints a JSON report: per year, unique addresses and the share placed at
// each precision, by address kind; and for Select Phone 2000 (which carries
// its own coordinates) the distance from our geocode to theirs.
//
//   bun scripts/atlas/businesses/measure.ts --work <spill dir> --state CT [--county 007]
//     --disc 1992=<iso> --disc 1999=<iso> --disc 2000=<iso>

import { haversineMeters } from "../../../apps/atlas/network.ts";
import { foldWord } from "../../../apps/atlas/tiger/vocab.ts";
import { LISTING_YEARS, type ListingYear } from "./read.ts";
import { readSpill } from "./spill.ts";
import { StreetDisc, fipsOf, geocode, parseListingAddress } from "./geocode.ts";
import { discOrder } from "./years.ts";

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const work = opt("--work") ?? "";
const st = opt("--state") ?? "CT";
const county = opt("--county");
const discPaths = new Map<number, string>();
for (let i = 0; i < args.length; i++)
  if (args[i] === "--disc") {
    const [y, p] = (args[i + 1] ?? "").split("=");
    discPaths.set(Number(y), p ?? "");
  }
const discs = new Map<number, StreetDisc>();
for (const [y, p] of discPaths) discs.set(y, await StreetDisc.open(Bun.file(p)));

// The county's town names, from the 1992 disc's localities (any disc would do).
let towns: Set<string> | null = null;
if (county) {
  const fips = fipsOf(st) ?? "";
  const any = [...discs.values()][0];
  towns = new Set(
    (any?.places.localities ?? [])
      .filter((l) => l.state === fips && l.county === county)
      .map((l) => foldWord(l.name)),
  );
}

const report: Record<string, unknown> = {
  state: st,
  county: county ?? null,
  towns: towns ? [...towns].sort() : null,
};
for (const year of LISTING_YEARS) {
  const t0 = performance.now();
  const rows = (await readSpill(work, year, st)).filter(
    (l) => !towns || towns.has(foldWord(l.city)),
  );
  const order = discOrder(year as ListingYear)
    .map((y) => discs.get(y))
    .filter((d): d is StreetDisc => d !== undefined);
  const seen = new Map<string, Awaited<ReturnType<typeof geocode>>>();
  const tally: Record<string, number> = {};
  const byKind: Record<string, Record<string, number>> = {};
  const bySource: Record<string, number> = {};
  const errs: number[] = [];
  const errsByPrec: Record<string, number[]> = {};
  for (const l of rows) {
    const key = `${l.street}|${l.city}|${l.zip}`;
    const a = parseListingAddress(l.street, l.city, l.st, l.zip);
    let g = seen.get(key);
    if (g === undefined && !seen.has(key)) {
      g = order.length ? await geocode(order, a) : null;
      seen.set(key, g);
    }
    const p = g?.precision ?? "unmatched";
    tally[p] = (tally[p] ?? 0) + 1;
    (byKind[a.kind] ??= {})[p] = ((byKind[a.kind] ?? {})[p] ?? 0) + 1;
    if (g) bySource[String(g.source)] = (bySource[String(g.source)] ?? 0) + 1;
    if (year === 2000 && g && l.lat !== undefined && l.lon !== undefined && l.prec === 3) {
      const d = haversineMeters(g.lon, g.lat, l.lon, l.lat);
      errs.push(d);
      (errsByPrec[g.precision] ??= []).push(d);
    }
  }
  const pct = (n: number) => `${((100 * n) / Math.max(1, rows.length)).toFixed(1)}%`;
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? Math.round(s[Math.floor(s.length / 2)] ?? 0) : null;
  };
  const p90 = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? Math.round(s[Math.floor(s.length * 0.9)] ?? 0) : null;
  };
  report[String(year)] = {
    listings: rows.length,
    addresses: seen.size,
    discs: order.map((d) => d.year),
    precision: Object.fromEntries(
      Object.entries(tally).map(([k, v]) => [k, `${String(v)} (${pct(v)})`]),
    ),
    byKind,
    bySource,
    ms: Math.round(performance.now() - t0),
    ...(errs.length
      ? {
          vsSelectPhone: {
            n: errs.length,
            medianM: median(errs),
            p90M: p90(errs),
            byPrecision: Object.fromEntries(
              Object.entries(errsByPrec).map(([k, v]) => [
                k,
                { n: v.length, medianM: median(v), p90M: p90(v) },
              ]),
            ),
          },
        }
      : {}),
  };
  console.error(`${String(year)}: ${String(rows.length)} listings done`);
}
console.log(JSON.stringify(report, null, 1));
