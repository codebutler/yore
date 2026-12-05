// Ratchet scriptc's coverage of the native desktop.
//
//   bun scripts/native/scriptc/coverage.mjs [entry] [--write-baseline]
//
// Runs `scriptc coverage <entry> --print=diagnostics` with the pinned fork
// toolchain (toolchain.mjs), summarizes the diagnostics, and compares them with
// coverage-baseline.json. The baseline is kept per entry and per phase
// (`preflight`, `compile`, `complete`), because counts from different phases
// are not comparable: preflight stops at type checking, compile counts
// lowering blockers.
//
// - Within one phase, every count is ratcheted: the total and each key of
//   byCode, byMessage and byArea (a key the baseline lacks counts as 0). A
//   rise exits 1. A drop passes; `--write-baseline` then records it.
// - Reaching a later phase records that phase's baseline and passes.
// - Falling back to an earlier phase exits 1.
//
// The default is the desktop/Calc slice. The full Bun graph remains available
// explicitly, with its original independent baseline.
import { z } from "zod";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_ENTRY = "scripts/native/scriptc/slice-session.ts";
export const PHASES = ["preflight", "compile", "complete"];
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
/** @param {string} entry */
export function coverageBaselinePath(entry) {
  return fileURLToPath(
    new URL(
      entry === DEFAULT_ENTRY ? "./slice-coverage-baseline.json" : "./coverage-baseline.json",
      import.meta.url,
    ),
  );
}

/**
 * @typedef {{ file?: string|null, code: string, message: string }} ScriptcDiagnostic
 * @typedef {{ phase: string, diagnostics: ScriptcDiagnostic[] }} ScriptcDiagnostics
 * @typedef {{ phase: string, total: number, byCode: Record<string, number>,
 *   byMessage: Record<string, number>, byArea: Record<string, number> }} CoverageSummary
 */

/** @typedef {{status:"ok"|"rise"|"recorded"|"regressed",rises:{key:string,baseline:number,current:number}[],baseline:Record<string,Record<string,CoverageSummary>>}} CoverageResult */
const diagnosticsSchema = z.looseObject({
  phase: z.string(),
  diagnostics: z.array(
    z.looseObject({
      file: z.string().nullable().optional(),
      code: z.string(),
      message: z.string(),
    }),
  ),
});
const countsSchema = z.record(z.string(), z.number());
const summarySchema = z.looseObject({
  phase: z.string(),
  total: z.number(),
  byCode: countsSchema,
  byMessage: countsSchema,
  byArea: countsSchema,
});
const baselineSchema = z.record(z.string(), z.record(z.string(), summarySchema));

/**
 * Group a `--print=diagnostics` envelope by code, normalized message and area
 * (the first three segments of the file's path under `root`).
 *
 * @param {ScriptcDiagnostics} diagnostics
 * @param {{ root?: string }} [options]
 * @returns {CoverageSummary}
 */
export function summarizeCoverage(diagnostics, options = {}) {
  const root = options.root ?? REPO_ROOT;
  /** @type {CoverageSummary} */
  const summary = { phase: diagnostics.phase, total: 0, byCode: {}, byMessage: {}, byArea: {} };
  for (const diagnostic of diagnostics.diagnostics) {
    summary.total += 1;
    bump(summary.byCode, diagnostic.code);
    bump(summary.byMessage, normalizeMessage(diagnostic.message));
    bump(summary.byArea, areaOf(diagnostic.file, root));
  }
  return summary;
}

/**
 * Keep the quoted name of `Cannot find name '…'`; replace every other quoted
 * span with '…', so a message counts once however many types it names.
 */
/** @param {string} message */
export function normalizeMessage(message) {
  const kept = /^Cannot find name '[^']*'/.exec(message)?.[0] ?? "";
  return kept + message.slice(kept.length).replace(/'[^']*'/g, "'…'");
}

/** @param {string|null|undefined} file @param {string} root */
function areaOf(file, root) {
  if (!file) return "(no file)";
  const path = isAbsolute(file) ? relative(root, file) : file;
  if (path.startsWith("..")) return "(outside the checkout)";
  return path.split(/[\\/]/).slice(0, 3).join("/");
}

/** @param {Record<string,number>} record @param {string} key */
function bump(record, key) {
  record[key] = (record[key] ?? 0) + 1;
}

/**
 * Compare a summary with the baseline for `entry`.
 * @param {Record<string,Record<string,CoverageSummary>>} baseline
 * @param {string} entry
 * @param {CoverageSummary} summary
 * @param {{write?:boolean}} [options]
 *
 * @returns {{ status: "ok" | "rise" | "recorded" | "regressed",
 *   rises: { key: string, baseline: number, current: number }[],
 *   baseline: Record<string, Record<string, CoverageSummary>> }}
 *   `baseline` is the input unless the summary was recorded.
 */
export function applyCoverage(baseline, entry, summary, options = {}) {
  const phases = baseline[entry] ?? {};
  const rank = PHASES.indexOf(summary.phase);
  if (rank < 0) throw new Error(`unknown scriptc coverage phase: ${summary.phase}`);
  /** @returns {CoverageResult} */
  const record = () => ({
    status: "recorded",
    rises: [],
    baseline: { ...baseline, [entry]: { ...phases, [summary.phase]: summary } },
  });
  if (options.write) return record();
  const reached = Math.max(-1, ...Object.keys(phases).map((phase) => PHASES.indexOf(phase)));
  if (rank < reached) return { status: "regressed", rises: [], baseline };
  const previous = phases[summary.phase];
  if (previous === undefined) return record();
  /** @type {{key:string,baseline:number,current:number}[]} */
  const rises = [];
  if (summary.total > previous.total)
    rises.push({ key: "total", baseline: previous.total, current: summary.total });
  for (const field of /** @type {const} */ (["byCode", "byMessage", "byArea"])) {
    for (const [key, current] of Object.entries(summary[field])) {
      const before = previous[field][key] ?? 0;
      if (current > before) rises.push({ key: `${field}.${key}`, baseline: before, current });
    }
  }
  return { status: rises.length > 0 ? "rise" : "ok", rises, baseline };
}

/** A project holding only `entry`'s graph: an entry module importing it,
 * beside a tsconfig that extends the repository's but lists only that module.
 * ScriptC type-checks every file of the entry's project (since 0.4.17), and
 * the repository's root project holds the whole desktop and its tests.
 * @param {string} entry @returns {{ directory: string, main: string }} */
export function entryProject(entry) {
  const directory = mkdtempSync(join(tmpdir(), "yore-scriptc-coverage-"));
  const main = join(directory, "entry.ts");
  writeFileSync(main, `import ${JSON.stringify(resolve(REPO_ROOT, entry))};\n`);
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({
      extends: join(REPO_ROOT, "tsconfig.json"),
      include: [],
      exclude: [],
      files: ["entry.ts"],
      compilerOptions: { types: ["node"], typeRoots: [join(REPO_ROOT, "node_modules/@types")] },
    }),
  );
  return { directory, main };
}

/** Run scriptc's coverage over `entry` and return its diagnostics envelope.
 * @param {string} cli @param {string} entry @returns {ScriptcDiagnostics} */
export function runCoverage(cli, entry) {
  const project = entryProject(entry);
  const result = spawnSync(cli, ["coverage", project.main, "--print=diagnostics"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  rmSync(project.directory, { recursive: true, force: true });
  if (result.error) throw result.error;
  // A failing coverage still prints its envelope; only its absence is an error.
  try {
    return diagnosticsSchema.parse(JSON.parse(result.stdout));
  } catch {
    throw new Error(
      `scriptc coverage printed no diagnostics (exit ${String(result.status)}):\n${result.stderr}`,
    );
  }
}

/** @param {string[]} argv */
async function main(argv) {
  const write = argv.includes("--write-baseline");
  const entry = argv.find((arg) => !arg.startsWith("--")) ?? DEFAULT_ENTRY;
  const baselinePath = coverageBaselinePath(entry);
  const { ensureScriptc } = await import("./toolchain.mjs");
  const { cli, ref } = await ensureScriptc();
  const summary = summarizeCoverage(runCoverage(cli, entry));
  const baseline = existsSync(baselinePath)
    ? baselineSchema.parse(JSON.parse(await readFile(baselinePath, "utf8")))
    : {};
  const result = applyCoverage(baseline, entry, summary, { write });
  console.log(
    `scriptc ${ref.slice(0, 12)} coverage of ${entry}: ${summary.phase}, ${String(summary.total)}`,
  );
  for (const [code, count] of Object.entries(summary.byCode).sort((a, b) => b[1] - a[1]))
    console.log(`  ${code} ${String(count)}`);
  if (result.status === "recorded") {
    await writeFile(baselinePath, `${JSON.stringify(result.baseline, null, 2)}\n`);
    console.log(`recorded the ${summary.phase} baseline in ${relative(REPO_ROOT, baselinePath)}`);
  } else if (result.status === "regressed") {
    console.error(`coverage fell back to ${summary.phase} from a later phase`);
    process.exitCode = 1;
  } else if (result.status === "rise") {
    for (const rise of result.rises)
      console.error(`rise: ${rise.key} ${String(rise.baseline)} -> ${String(rise.current)}`);
    process.exitCode = 1;
  } else {
    const previous = baseline[entry]?.[summary.phase];
    if (!previous) throw new Error("Recorded coverage phase is missing from its baseline");
    const before = previous.total;
    if (summary.total < before)
      console.log(`down from ${String(before)}; run with --write-baseline to keep it`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2));
