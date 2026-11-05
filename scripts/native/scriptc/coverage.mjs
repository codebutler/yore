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
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_ENTRY = "scripts/native/scriptc/slice-session.ts";
export const PHASES = ["preflight", "compile", "complete"];
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export function coverageBaselinePath(entry) {
  return fileURLToPath(
    new URL(
      entry === DEFAULT_ENTRY ? "./slice-coverage-baseline.json" : "./coverage-baseline.json",
      import.meta.url,
    ),
  );
}

/**
 * @typedef {{ file?: string, code: string, message: string }} ScriptcDiagnostic
 * @typedef {{ phase: string, diagnostics: ScriptcDiagnostic[] }} ScriptcDiagnostics
 * @typedef {{ phase: string, total: number, byCode: Record<string, number>,
 *   byMessage: Record<string, number>, byArea: Record<string, number> }} CoverageSummary
 */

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
export function normalizeMessage(message) {
  const kept = /^Cannot find name '[^']*'/.exec(message)?.[0] ?? "";
  return kept + message.slice(kept.length).replace(/'[^']*'/g, "'…'");
}

function areaOf(file, root) {
  if (!file) return "(no file)";
  const path = isAbsolute(file) ? relative(root, file) : file;
  if (path.startsWith("..")) return "(outside the checkout)";
  return path.split(/[\\/]/).slice(0, 3).join("/");
}

function bump(record, key) {
  record[key] = (record[key] ?? 0) + 1;
}

/**
 * Compare a summary with the baseline for `entry`.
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
  const rises = [];
  if (summary.total > previous.total)
    rises.push({ key: "total", baseline: previous.total, current: summary.total });
  for (const field of ["byCode", "byMessage", "byArea"]) {
    for (const [key, current] of Object.entries(summary[field])) {
      const before = previous[field][key] ?? 0;
      if (current > before) rises.push({ key: `${field}.${key}`, baseline: before, current });
    }
  }
  return { status: rises.length > 0 ? "rise" : "ok", rises, baseline };
}

/** Run scriptc's coverage over `entry` and return its diagnostics envelope. */
export function runCoverage(cli, entry) {
  const result = spawnSync(cli, ["coverage", entry, "--print=diagnostics"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  if (result.error) throw result.error;
  // A failing coverage still prints its envelope; only its absence is an error.
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(
      `scriptc coverage printed no diagnostics (exit ${result.status}):\n${result.stderr}`,
    );
  }
}

async function main(argv) {
  const write = argv.includes("--write-baseline");
  const entry = argv.find((arg) => !arg.startsWith("--")) ?? DEFAULT_ENTRY;
  const baselinePath = coverageBaselinePath(entry);
  const { ensureScriptc } = await import("./toolchain.mjs");
  const { cli, ref } = await ensureScriptc();
  const summary = summarizeCoverage(runCoverage(cli, entry));
  const baseline = existsSync(baselinePath) ? JSON.parse(await readFile(baselinePath, "utf8")) : {};
  const result = applyCoverage(baseline, entry, summary, { write });
  console.log(
    `scriptc ${ref.slice(0, 12)} coverage of ${entry}: ${summary.phase}, ${summary.total}`,
  );
  for (const [code, count] of Object.entries(summary.byCode).sort((a, b) => b[1] - a[1]))
    console.log(`  ${code} ${count}`);
  if (result.status === "recorded") {
    await writeFile(baselinePath, `${JSON.stringify(result.baseline, null, 2)}\n`);
    console.log(`recorded the ${summary.phase} baseline in ${relative(REPO_ROOT, baselinePath)}`);
  } else if (result.status === "regressed") {
    console.error(`coverage fell back to ${summary.phase} from a later phase`);
    process.exitCode = 1;
  } else if (result.status === "rise") {
    for (const rise of result.rises)
      console.error(`rise: ${rise.key} ${rise.baseline} -> ${rise.current}`);
    process.exitCode = 1;
  } else {
    const before = baseline[entry][summary.phase].total;
    if (summary.total < before)
      console.log(`down from ${before}; run with --write-baseline to keep it`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2));
