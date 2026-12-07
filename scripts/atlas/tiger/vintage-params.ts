// scripts/atlas/tiger/vintage-params.ts
// What the vintage disc workflow (.github/workflows/atlas-vintage-disc.yml)
// runs one year's build with, from the year's row, so no year logic lives in
// the YAML beyond the first step's format check:
//
//   - the source: the dispatch's `source`, except that a shapefile year whose
//     row says UChicago has no copy (shp-years.ts `uchicago: false`, 2025)
//     reads Census, since `--source uchicago` refuses it;
//   - ATLAS_POOL: `SHP_WORKFLOW_POOL` for a shapefile year, the build's own
//     default (6, left unset) for a record year.
//
//   bun scripts/atlas/tiger/vintage-params.ts --year 2025 --source uchicago
//
// Prints `source=<s>`, `pool=<n or empty>`, and `net=<n or empty>`, one per
// line, for $GITHUB_OUTPUT, and a note on stderr when the source was changed.

import { isShpYear, shpYear } from "./shp-years.ts";
import { isSourceYear } from "./sources.ts";

/**
 * ATLAS_POOL (counties read at once) for a shapefile year on the heavy
 * runner. Measured once, national 2010 at DP 8 m and pool 6 in a 4,500 MiB
 * linux/arm64 container: cgroup anon peak 3,942 MiB, during the county pass
 * on Los Angeles (06037, 414,344 chains; the reader holds a county's whole
 * EDGES and FACES .dbf/.shp), with five other counties in flight. That is a
 * margin of about 560 MiB in one run, and later years have larger counties.
 * Four in flight leaves the largest county's read as it was and three others
 * beside it instead of five; the memory at 4 is not measured. The county pass
 * took 96 min at 6; at 4 it may take about half as long again, well inside
 * the job's 720 min.
 */
export const SHP_WORKFLOW_POOL = 4;

export interface VintageParams {
  source: "uchicago" | "census";
  /** ATLAS_POOL, or null for the build's default. */
  pool: number | null;
  /** ATLAS_NET (`1` when reading Census directly, else null for the build's default). */
  net: number | null;
  /** Why the source differs from the one asked for, or null. */
  note: string | null;
}

export function vintageParams(year: number, source: string): VintageParams {
  if (!isSourceYear(year)) throw new Error(`${String(year)} is not a TIGER source year`);
  if (source !== "uchicago" && source !== "census")
    throw new Error(`source ${JSON.stringify(source)} is not uchicago or census`);
  if (!isShpYear(year))
    return { source, pool: null, net: source === "census" ? 1 : null, note: null };
  const census = source === "uchicago" && !shpYear(year).uchicago;
  const effectiveSource = census ? "census" : source;
  return {
    source: effectiveSource,
    pool: SHP_WORKFLOW_POOL,
    net: effectiveSource === "census" ? 1 : null,
    note: census
      ? `${String(year)} has no UChicago copy (shp-years.ts: uchicago false); reading Census`
      : null,
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const arg = (k: string): string => {
    const i = argv.indexOf(k);
    return i === -1 ? "" : (argv[i + 1] ?? "");
  };
  try {
    const p = vintageParams(Number(arg("--year")), arg("--source"));
    if (p.note) console.error(p.note);
    console.log(`source=${p.source}`);
    console.log(`pool=${p.pool === null ? "" : String(p.pool)}`);
    console.log(`net=${p.net === null ? "" : String(p.net)}`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error(
      "usage: bun scripts/atlas/tiger/vintage-params.ts --year <y> --source uchicago|census",
    );
    process.exit(2);
  }
}
