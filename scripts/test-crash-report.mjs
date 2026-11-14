// Reads `bun test --parallel` output for worker crashes and for tests that
// failed only by timing out. Pure, so it runs under `bun test`
// (scripts/test-crash-report.test.js); scripts/test.mjs uses it.
//
// When a --parallel worker process dies, Bun prints one line for the file it
// was running and one for every file still queued on that worker (or on a
// sibling it tore down), then counts them all as failures:
//
//   ✗ sdk/platform/renderer/skia-text.test.ts (worker crashed: SIGSEGV)
//   ✗ apps/help/wren-ref.test.ts (aborted: worker panicked)
//   ✗ sdk/wren/modules.test.ts (aborted: sibling worker panicked)
//
// Those files never ran, so their tests are unknown, not failed.

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;
const FILE_LINE = /^✗ (\S+) \((worker crashed: (\S+)|aborted: [^)]*)\)\s*$/;
const REPORT = /https:\/\/bun\.report\/\S+/g;

/**
 * @param {string} output combined stdout + stderr of one `bun test` run
 * @returns {{
 *   crashed: { file: string, signal: string }[],
 *   aborted: string[],
 *   reports: string[],
 * }} `crashed` are the files a worker died in, `aborted` the files it never
 * started, and `reports` Bun's crash-report links.
 */
export function parseWorkerCrashes(output) {
  const crashed = [];
  /** @type {string[]} */
  const aborted = [];
  for (const raw of output.split("\n")) {
    const m = FILE_LINE.exec(plain(raw));
    if (!m) continue;
    if (m.at(3)) crashed.push({ file: m[1], signal: m[3] });
    else if (!aborted.includes(m[1])) aborted.push(m[1]);
  }
  const reports = [...new Set(output.replace(ANSI, "").match(REPORT) ?? [])];
  return { crashed, aborted, reports };
}

// A failing test is one `(fail) <title> [<ms>]` line under its file's header
// (`path:`; under --parallel a file's header can repeat). On GitHub Actions
// Bun wraps each file in workflow commands, `::group::path:` … `::endgroup::`,
// which the job log then SHOWS as `##[group]path:`: the raw stream this
// parser reads is the `::group::` form (#1189's first CI run reran
// `./::group::apps/wrench/samples.test.ts` before workflowCommand() stripped
// it). When Bun killed a test for running past its timeout, the very next
// line says so; an assertion failure prints its error BEFORE the `(fail)`
// line and nothing after it. Bun 1.4.2:
//
//   ::group::apps/wrench/samples.test.ts:
//   (fail) Minesweeper > the level buttons share levelClick: … [10545.22ms]
//     ^ this test timed out after 5000ms.
//
// The run ends with `N tests failed:` and every `(fail)` line again, with no
// file headers, then the ` N pass` / ` N fail` / ` N error(s)` counts.
const FILE_HEADER = /^(\S+\.[cm]?[jt]sx?):$/;
// A GitHub workflow command at the start of a line (`::group::`,
// `::endgroup::`, `::error file=…::`), or the `##[group]` a job log shows it as.
const WORKFLOW_COMMAND = /^(?:::[a-z-]+(?:\s.*?)?::|##\[[a-z-]+\])/;

/** One output line without colour, surrounding space or a workflow command. */
/** @param {string} raw */ function plain(raw) {
  return raw.replace(ANSI, "").trim().replace(WORKFLOW_COMMAND, "").trim();
}
const FAIL_LINE = /^\(fail\) (.*?)(?: \[([\d.]+)ms\])?$/;
const TEST_TIMED_OUT = /^\^ this test timed out after (\d+)ms\.$/;
const HOOK_TIMED_OUT = /^\^ a beforeEach\/afterEach hook timed out for this test\.$/;
const WREN_CHECK_TIMED_OUT = /^error: Wren check timed out$/;
const SYNTAX_WORKER_TIMED_OUT = /^error: Syntax worker did not settle$/;
const SUMMARY_START = /^\d+ tests? failed:$/;
const PASS_COUNT = /^\d+ pass$/;
const FAIL_COUNT = /^(\d+) fail$/;
const ERROR_COUNT = /^(\d+) errors?$/;

/**
 * @param {string} output combined stdout + stderr of one `bun test` run
 * @returns {{
 *   failures: { file: string | null, title: string, ms: number | null, timeoutMs: number | null, timedOut: boolean }[],
 *   failCount: number | null,
 *   errorCount: number,
 * }} every failing test with the file it ran in (null when Bun printed it
 * under no file header) and whether it failed by timing out; Bun's own
 * ` N fail` count (null when absent); and its ` N error(s)` count (errors
 * outside any test, such as a file that fails to load).
 */
export function parseTestFailures(output) {
  const lines = output.split("\n").map(plain);
  const failures = [];
  let file = null;
  let inSummary = false;
  let inCounts = false;
  let failCount = null;
  let errorCount = 0;
  let lastError = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const header = FILE_HEADER.exec(line);
    if (header && !inSummary) {
      file = header[1];
      lastError = null;
      continue;
    }
    if (SUMMARY_START.test(line)) inSummary = true;
    // The counts follow ` N pass`; a test's own output never resets them.
    if (PASS_COUNT.test(line)) {
      inCounts = true;
      failCount = null;
      errorCount = 0;
    }
    const count = inCounts && FAIL_COUNT.exec(line);
    if (count) failCount = Number(count[1]);
    const errors = inCounts && ERROR_COUNT.exec(line);
    if (errors) errorCount = Number(errors[1]);
    if (line.startsWith("(pass) ")) lastError = null;
    if (line.startsWith("error: ")) lastError = line;
    const fail = FAIL_LINE.exec(line);
    // The summary only repeats what the file sections already said.
    if (!fail || inSummary) continue;
    const next = lines.at(i + 1) ?? "";
    const testTimeout = TEST_TIMED_OUT.exec(next);
    const workerTimeout = WREN_CHECK_TIMED_OUT.test(lastError ?? "");
    const syntaxTimeout = SYNTAX_WORKER_TIMED_OUT.test(lastError ?? "");
    failures.push({
      file,
      title: fail[1],
      ms: fail[2] ? Number(fail[2]) : null,
      timeoutMs: testTimeout
        ? Number(testTimeout[1])
        : workerTimeout
          ? 5000
          : syntaxTimeout
            ? 3000
            : null,
      timedOut: Boolean(testTimeout) || HOOK_TIMED_OUT.test(next) || workerTimeout || syntaxTimeout,
    });
    lastError = null;
  }
  return { failures, failCount, errorCount };
}

/** @param {ReturnType<typeof parseTestFailures>["failures"][number]} failure
 * @returns {failure is ReturnType<typeof parseTestFailures>["failures"][number] & {file:string}} */
function isLocatedFailure(failure) {
  return typeof failure.file === "string" && failure.file.length > 0;
}

/**
 * Splits a run's failures into those a serial rerun may excuse (timeouts,
 * in a known file) and those it may not.
 * @param {ReturnType<typeof parseTestFailures>} result
 * @param {{ crashed: boolean }} opts whether a worker crashed in the run; its
 * aborted files inflate Bun's fail count, so the count is not checked then.
 * @returns {{ timedOut: { file: string, title: string, ms: number | null, timeoutMs: number | null }[], hard: string[] }}
 * `hard` describes every failure that must fail the run.
 */
export function classifyFailures(result, { crashed }) {
  const timedOut = [];
  const hard = [];
  for (const f of result.failures) {
    if (f.timedOut && isLocatedFailure(f)) timedOut.push(f);
    else if (f.timedOut) hard.push(`${f.title} (timed out, but its file is unknown)`);
    else hard.push(f.file ? `${f.file}: ${f.title}` : f.title);
  }
  if (result.errorCount > 0) {
    hard.push(`${String(result.errorCount)} error(s) outside any test`);
  }
  // Every failure Bun counted must be one this parser read, or an
  // unrecognised failure could pass the run.
  if (!crashed && result.failCount !== null && result.failCount !== result.failures.length) {
    hard.push(
      `Bun counted ${String(result.failCount)} failing test(s) but ${String(result.failures.length)} were read from its output`,
    );
  }
  return { timedOut, hard };
}

/** The distinct files of some failures, in order. */
/** @param {{file:string}[]} failures */
export function filesOf(failures) {
  return [...new Set(failures.map((f) => f.file))];
}

/** The files to run again after a crash: the crashed ones, then the aborted. */
/** @param {ReturnType<typeof parseWorkerCrashes>} result */
export function filesToRerun({ crashed, aborted }) {
  /** @type {string[]} */
  const files = [];
  for (const f of [...crashed.map((c) => c.file), ...aborted]) {
    if (!files.includes(f)) files.push(f);
  }
  return files;
}
