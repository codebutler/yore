// Reads `bun test --parallel` output for worker crashes. Pure, so it runs
// under `bun test` (scripts/test-crash-report.test.js); scripts/test.mjs uses it.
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
 *   ranFailures: boolean,
 * }} `crashed` are the files a worker died in, `aborted` the files it never
 * started, `reports` Bun's crash-report links, and `ranFailures` whether a test
 * that DID run failed (or errored between tests).
 */
export function parseWorkerCrashes(output) {
  const crashed = [];
  const aborted = [];
  let ranFailures = false;
  for (const raw of output.split("\n")) {
    const line = raw.replace(ANSI, "").trimEnd();
    const m = FILE_LINE.exec(line);
    if (m) {
      if (m[3]) crashed.push({ file: m[1], signal: m[3] });
      else if (!aborted.includes(m[1])) aborted.push(m[1]);
      continue;
    }
    if (line.startsWith("(fail) ") || /^\s*\d+ errors?$/.test(line)) ranFailures = true;
  }
  const reports = [...new Set(output.replace(ANSI, "").match(REPORT) ?? [])];
  return { crashed, aborted, reports, ranFailures };
}

/** The files to run again after a crash: the crashed ones, then the aborted. */
export function filesToRerun({ crashed, aborted }) {
  const files = [];
  for (const f of [...crashed.map((c) => c.file), ...aborted]) {
    if (!files.includes(f)) files.push(f);
  }
  return files;
}
