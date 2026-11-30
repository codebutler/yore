// scripts/atlas/businesses/ingest.ts — pass 1 of the businesses build: stream
// one listing year's dumps off the Phonebooks share through read.ts and
// spill the business rows, by state, under the work directory
// (spill.ts). Writes <work>/<year>/counts.json: each file's rows, business,
// residential and malformed counts. Residential rows are counted only.
//
//   bun scripts/atlas/businesses/ingest.ts --year 1995 --work <dir> [--states CT,RI] [--root <share>]

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAbiDisc, type AbiReport } from "./abi.ts";
import { readBrusDisc, type BrusReport } from "./brus.ts";
import {
  ABI_DISCS,
  BRUS_DISCS,
  LISTING_YEARS,
  PD_COVERED_MIN,
  PHONEBOOKS_ROOT,
  SOURCE_FILES,
  emptyCounts,
  readLine,
  streamLines,
  type ListingYear,
  type ReadCounts,
} from "./read.ts";
import { readSubsets } from "./subsets.ts";
import { SpillWriter } from "./spill.ts";

export interface IngestReport {
  year: number;
  files: {
    path: string;
    counts: ReadCounts;
    ms: number;
    abi?: AbiReport & { skippedCoveredStates: number };
    brus?: BrusReport;
  }[];
}

export async function ingestYear(
  year: ListingYear,
  work: string,
  opts: { states?: ReadonlySet<string>; root?: string; log?: (s: string) => void } = {},
): Promise<IngestReport> {
  const root = opts.root ?? PHONEBOOKS_ROOT;
  const spill = new SpillWriter(work, year);
  const report: IngestReport = { year, files: [] };
  const subsets = year === 1997 ? await readSubsets(root) : undefined;
  for (const src of SOURCE_FILES.filter((s) => s.year === year)) {
    const t0 = performance.now();
    const counts = emptyCounts();
    const file = Bun.file(join(root, src.path));
    for await (const line of streamLines(file.stream())) {
      const l = readLine(src.format, year, line, counts);
      if (l) subsets?.observe(l);
      if (l && (!opts.states || opts.states.has(l.st))) spill.add(l);
    }
    const ms = Math.round(performance.now() - t0);
    report.files.push({ path: src.path, counts, ms });
    opts.log?.(
      `${src.path}: ${String(counts.rows)} rows, ${String(counts.business)} business, ` +
        `${String(counts.residential)} residential (dropped), ${String(counts.malformed)} malformed, ${String(ms)} ms`,
    );
  }
  // The binary discs: a state the text dumps already cover keeps them alone.
  const textStates = new Map<string, number>();
  for (const f of report.files) {
    for (const [st, n] of Object.entries(f.counts.byState))
      textStates.set(st, (textStates.get(st) ?? 0) + n);
  }
  for (const disc of ABI_DISCS.filter((d) => d.year === year)) {
    const t0 = performance.now();
    const counts = emptyCounts();
    let skipped = 0;
    const abi = await readAbiDisc(disc, root, counts, (l) => {
      if ((textStates.get(l.st) ?? 0) >= PD_COVERED_MIN) {
        skipped++;
        return;
      }
      if (!opts.states || opts.states.has(l.st)) spill.add(l);
    });
    const ms = Math.round(performance.now() - t0);
    report.files.push({
      path: disc.iso,
      counts,
      ms,
      abi: { ...abi, skippedCoveredStates: skipped },
    });
    opts.log?.(
      `${disc.iso}: ${String(abi.records)} records (index ${String(abi.indexKeys)} pages), ` +
        `${String(counts.business)} business, ${String(counts.malformed)} malformed ${JSON.stringify(abi.malformed)}, ` +
        `${String(skipped)} left to the text dumps' states, ${String(ms)} ms`,
    );
  }
  for (const disc of BRUS_DISCS.filter((d) => d.year === year)) {
    const t0 = performance.now();
    const counts = emptyCounts();
    const brus = await readBrusDisc(disc, root, counts, (l) => {
      if (!opts.states || opts.states.has(l.st)) spill.add(l);
    });
    const ms = Math.round(performance.now() - t0);
    report.files.push({ path: disc.iso, counts, ms, brus });
    opts.log?.(
      `${disc.iso}: ${String(brus.records)} records in ${String(brus.blocks)} blocks, ` +
        `${String(counts.business)} business, ${String(counts.malformed)} malformed, ${String(ms)} ms`,
    );
  }
  subsets?.emitAdded((l) => {
    if (!opts.states || opts.states.has(l.st)) spill.add(l);
  });
  if (subsets) report.files.push(...subsets.files);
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
