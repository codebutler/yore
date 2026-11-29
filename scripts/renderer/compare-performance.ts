import { z } from "zod";
// Run identical harnesses in two prepared worktrees, never concurrently.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { summarize } from "./performance-stats.ts";

const { values } = parseArgs({
  options: {
    before: { type: "string" },
    after: { type: "string", default: "." },
    out: { type: "string" },
    runs: { type: "string", default: "3" },
    samples: { type: "string", default: "120" },
    scenario: { type: "string" },
    inactive: { type: "boolean", default: false },
  },
});
const runs = Number(values.runs),
  samples = Number(values.samples);
if (!values.before || !values.out || ![runs, samples].every((n) => Number.isInteger(n) && n > 0))
  throw new Error(
    "Usage: bun scripts/renderer/compare-performance.ts --before WORKTREE --after WORKTREE --out /tmp/results [--runs 3] [--samples 120] [--scenario scroll]",
  );
const directories = { before: resolve(values.before), after: resolve(values.after) };
for (const file of ["benchmark.ts", "performance-stats.ts"]) {
  const hash = (dir: string) =>
    createHash("sha256")
      .update(readFileSync(join(dir, "scripts/renderer", file)))
      .digest("hex");
  if (hash(directories.before) !== hash(directories.after))
    throw new Error(`Both revisions must use identical ${file}`);
}
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const reportSchema = z.looseObject({
  workload: z.string(),
  schema: z.number(),
  environment: z.record(z.string(), z.unknown()),
  results: z.array(
    z.looseObject({
      name: z.string(),
      metrics: z.looseObject({
        total: z.looseObject({ min: z.number(), median: z.number(), p95: z.number() }),
      }),
    }),
  ),
});
type Report = z.infer<typeof reportSchema>;
const reports: Record<"before" | "after", Report[]> = { before: [], after: [] };
for (let run = 0; run < runs; run++) {
  // AB, BA, AB reduces monotonic thermal/load drift bias.
  const order = run % 2 ? (["after", "before"] as const) : (["before", "after"] as const);
  for (const side of order) {
    const output = join(out, `${side}-${String(run + 1)}.json`);
    console.error(`Run ${String(run + 1)}/${String(runs)}: ${side}`);
    const args = [
      process.execPath,
      "scripts/renderer/benchmark.ts",
      "--samples",
      String(samples),
      "--output",
      output,
    ];
    if (values.scenario) args.push("--scenario", values.scenario);
    if (values.inactive) args.push("--inactive");
    const child = Bun.spawn(args, { cwd: directories[side], stdout: "inherit", stderr: "inherit" });
    const code = await child.exited;
    if (code !== 0) throw new Error(`${side} benchmark failed (${String(code)})`);
    const parsed: unknown = JSON.parse(readFileSync(output, "utf8"));
    reports[side].push(reportSchema.parse(parsed));
  }
}
const first = reports.before[0];
const comparable = [
  "backend",
  "bun",
  "platform",
  "arch",
  "cpu",
  "width",
  "height",
  "scale",
  "inactive",
  "layoutWorkers",
  "textRasterWorkers",
  "frameProfiling",
];
for (const report of [...reports.before, ...reports.after])
  if (
    report.schema !== first.schema ||
    report.workload !== first.workload ||
    comparable.some((key) => report.environment[key] !== first.environment[key])
  )
    throw new Error("Reports have incompatible workload/environment metadata");
const summary = first.results.map(({ name }) => {
  const totals = (side: "before" | "after") =>
    reports[side].map((report) => {
      const result = report.results.find((item) => item.name === name);
      if (!result) throw new Error(`Missing ${name} in ${side}`);
      return result.metrics.total;
    });
  const before = totals("before"),
    after = totals("after");
  const changePercent =
    (summarize(after.map((item) => item.median)).median /
      summarize(before.map((item) => item.median)).median -
      1) *
    100;
  console.log(`${name}: ${changePercent.toFixed(1)}% median-of-process-medians change`);
  return { name, before, after, changePercent };
});
writeFileSync(
  join(out, "summary.json"),
  JSON.stringify({ schema: 1, directories, runs, samples, summary }, null, 2) + "\n",
);
