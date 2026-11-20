// scripts/atlas/tiger/sanity-report.ts
// A year-over-year sanity table for built TIGER discs: one row per edition
// from its `<iso>.json` (scripts/atlas/build-tiger-edition.mjs) — road
// chains (every A and P CFCC), the long-distance graph's bytes and the
// address entries per state — with `CHECK` beside any value more than 20%
// away from the previous year's. A CHECK is a question for a human, not a
// failure: each one is read and explained before an edition joins the
// catalog.
//
//   bun scripts/atlas/tiger/sanity-report.ts <iso.json>…

import { readFileSync } from "node:fs";

/** How far a value may move from the previous year's before it is a CHECK. */
export const CHECK_RATIO = 0.2;

/** The fields of a disc record the report reads. */
export interface DiscRecord {
  year: number;
  parts: { graph: number };
  counts: { byCfcc: Record<string, number>; addressEntries: Record<string, number> };
}

export interface SanityRow {
  year: number;
  roadChains: number;
  graphBytes: number;
  addressEntries: Record<string, number>;
  /** `<field> <previous> → <value> (<±percent>)` for each value past CHECK_RATIO. */
  checks: string[];
}

/** Road chains: every chain whose CFCC is a road (A) or provisional road (P). */
export function roadChains(byCfcc: Record<string, number>): number {
  let n = 0;
  for (const [code, count] of Object.entries(byCfcc))
    if (code.startsWith("A") || code.startsWith("P")) n += count;
  return n;
}

const change = (prev: number, next: number): number =>
  prev === 0 ? (next === 0 ? 0 : Infinity) : (next - prev) / prev;

const pct = (r: number): string =>
  r === Infinity ? "new" : `${r >= 0 ? "+" : ""}${(100 * r).toFixed(1)}%`;

/** The rows, ascending by year, each compared with the row before it. */
export function sanityRows(records: readonly DiscRecord[]): SanityRow[] {
  const sorted = [...records].sort((a, b) => a.year - b.year);
  const rows: SanityRow[] = [];
  for (const r of sorted) {
    const row: SanityRow = {
      year: r.year,
      roadChains: roadChains(r.counts.byCfcc),
      graphBytes: r.parts.graph,
      addressEntries: { ...r.counts.addressEntries },
      checks: [],
    };
    const prev = rows.at(-1);
    if (prev) {
      const check = (field: string, a: number | undefined, b: number | undefined): void => {
        const r2 = change(a ?? 0, b ?? 0);
        if (Math.abs(r2) > CHECK_RATIO)
          row.checks.push(`${field} ${String(a ?? 0)} → ${String(b ?? 0)} (${pct(r2)})`);
      };
      check("road chains", prev.roadChains, row.roadChains);
      check("graph bytes", prev.graphBytes, row.graphBytes);
      for (const st of [
        ...new Set([...Object.keys(prev.addressEntries), ...Object.keys(row.addressEntries)]),
      ].sort())
        check(`address entries ${st}`, prev.addressEntries[st], row.addressEntries[st]);
    }
    rows.push(row);
  }
  return rows;
}

/** The printed report: one line per edition, its CHECKs after it. */
export function sanityLines(rows: readonly SanityRow[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const addr = Object.entries(r.addressEntries)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([st, n]) => `${st} ${String(n)}`)
      .join(", ");
    out.push(
      `${String(r.year)}  road chains ${String(r.roadChains)}  graph ${String(r.graphBytes)} bytes  address entries ${addr || "none"}`,
    );
    for (const c of r.checks) out.push(`  CHECK ${c}`);
  }
  return out;
}

if (import.meta.main) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    console.error("usage: bun scripts/atlas/tiger/sanity-report.ts <iso.json>…");
    process.exit(2);
  }
  const records = paths.map((p) => JSON.parse(readFileSync(p, "utf8")) as DiscRecord);
  for (const l of sanityLines(sanityRows(records))) console.log(l);
}
