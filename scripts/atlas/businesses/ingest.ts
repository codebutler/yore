// scripts/atlas/businesses/ingest.ts — pass 1 of the businesses build: stream
// one listing year's dumps off the Phonebooks share through read.ts and
// spill the business rows, by state, under the work directory
// (spill.ts). Writes <work>/<year>/counts.json: each file's rows, business,
// residential and malformed counts. Residential rows are counted only.
//
//   bun scripts/atlas/businesses/ingest.ts --year 1995 --work <dir> [--states CT,RI] [--root <share>]

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  LISTING_YEARS,
  PHONEBOOKS_ROOT,
  SOURCE_FILES,
  emptyCounts,
  readLine,
  streamLines,
  type ListingYear,
  type ReadCounts,
} from "./read.ts";
import { SpillWriter } from "./spill.ts";

export interface IngestReport {
  year: number;
  files: { path: string; counts: ReadCounts; ms: number }[];
}

export async function ingestYear(
  year: ListingYear,
  work: string,
  opts: { states?: ReadonlySet<string>; root?: string; log?: (s: string) => void } = {},
): Promise<IngestReport> {
  const root = opts.root ?? PHONEBOOKS_ROOT;
  const spill = new SpillWriter(work, year);
  const report: IngestReport = { year, files: [] };
  for (const src of SOURCE_FILES.filter((s) => s.year === year)) {
    const t0 = performance.now();
    const counts = emptyCounts();
    const file = Bun.file(join(root, src.path));
    for await (const line of streamLines(file.stream())) {
      const l = readLine(src.format, year, line, counts);
      if (l && (!opts.states || opts.states.has(l.st))) spill.add(l);
    }
    const ms = Math.round(performance.now() - t0);
    report.files.push({ path: src.path, counts, ms });
    opts.log?.(
      `${src.path}: ${String(counts.rows)} rows, ${String(counts.business)} business, ` +
        `${String(counts.residential)} residential (dropped), ${String(counts.malformed)} malformed, ${String(ms)} ms`,
    );
  }
  await spill.close();
  writeFileSync(join(work, String(year), "counts.json"), JSON.stringify(report, null, 1));
  return report;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const year = LISTING_YEARS.find((y) => String(y) === opt("--year"));
  const work = opt("--work");
  if (!work || year === undefined)
    throw new Error("usage: ingest.ts --year Y --work DIR [--states CT] [--root R]");
  const st = opt("--states");
  await ingestYear(year, work, {
    states: st ? new Set(st.split(",")) : undefined,
    root: opt("--root"),
    log: (s) => {
      console.log(s);
    },
  });
}
