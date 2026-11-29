import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyFailures,
  filesOf,
  filesToRerun,
  parseTestFailures,
  parseWorkerCrashes,
} from "./test-crash-report.mjs";

// Trimmed from CI run 36126670078 (Bun 1.4.2, the FinalizationRegistry crash).
const CRASHED = `
sdk/wren/modules.test.ts:
(pass) main: a registered module loads once, on first import [37.91ms]

sdk/platform/renderer/skia-text.test.ts:
============================================================
Bun v1.4.2 (744846f84) Linux arm64
panic(main thread): Segmentation fault at address 0x38
oh no: Bun has crashed. This indicates a bug in Bun, not your code.

 https://bun.report/1.4.2/Lt1744846fiDogggC2lmwqEuyk

✗ sdk/platform/renderer/skia-text.test.ts (worker crashed: SIGSEGV)

error: a test worker process crashed with SIGSEGV while running sdk/platform/renderer/skia-text.test.ts.
This indicates a bug in Bun or in a native addon, not in the test itself. Aborting.
✗ apps/help/wren-ref.test.ts (aborted: worker panicked)
✗ apps/help/wren-store.test.ts (aborted: worker panicked)

sdk/wren/modules.test.ts:
✗ sdk/wren/modules.test.ts (aborted: sibling worker panicked)

303 tests failed:

 2666 pass
 303 fail
Ran 2969 tests across 644 files. [6.20s]
`;

describe("parseWorkerCrashes", () => {
  test("names the crashed file, its signal and Bun's report link", () => {
    const r = parseWorkerCrashes(CRASHED);
    expect(r.crashed).toEqual([
      { file: "sdk/platform/renderer/skia-text.test.ts", signal: "SIGSEGV" },
    ]);
    expect(r.reports).toEqual(["https://bun.report/1.4.2/Lt1744846fiDogggC2lmwqEuyk"]);
  });

  test("lists every file the dead workers never ran, sibling aborts included", () => {
    expect(parseWorkerCrashes(CRASHED).aborted).toEqual([
      "apps/help/wren-ref.test.ts",
      "apps/help/wren-store.test.ts",
      "sdk/wren/modules.test.ts",
    ]);
  });

  test("a crash alone is not a failing test", () => {
    const r = parseTestFailures(CRASHED);
    expect(r.failures).toEqual([]);
    // The aborted files inflate Bun's count; with a crash it is not checked.
    expect(r.failCount).toBe(303);
    expect(classifyFailures(r, { crashed: true }).hard).toEqual([]);
  });

  test("a crash line inside a workflow group is still read", () => {
    const r = parseWorkerCrashes("::group::x.test.ts:\n✗ x.test.ts (worker crashed: SIGSEGV)\n");
    expect(r.crashed).toEqual([{ file: "x.test.ts", signal: "SIGSEGV" }]);
  });

  test("sees through ANSI colour", () => {
    const r = parseWorkerCrashes("\x1b[31m✗\x1b[0m a.test.ts (worker crashed: SIGBUS)\n");
    expect(r.crashed).toEqual([{ file: "a.test.ts", signal: "SIGBUS" }]);
  });

  test("a clean run has nothing to rerun", () => {
    const out = " 12 pass\n 0 fail\nRan 12 tests across 3 files. [1.00s]\n";
    expect(filesToRerun(parseWorkerCrashes(out))).toEqual([]);
    expect(classifyFailures(parseTestFailures(out), { crashed: false })).toEqual({
      timedOut: [],
      hard: [],
    });
  });
});

test("filesToRerun: the crashed file first, then the aborted, each once", () => {
  expect(
    filesToRerun({
      crashed: [{ file: "b.test.ts", signal: "SIGSEGV" }],
      aborted: ["a.test.ts", "b.test.ts", "c.test.ts"],
    }),
  ).toEqual(["b.test.ts", "a.test.ts", "c.test.ts"]);
});

// Trimmed from CI job 108301226432 (#1180's first attempt, Bun 1.4.2): two
// tests killed by their 5 s timeout on a loaded lima runner, and the file
// header repeated for one file, as --parallel prints it. This is the job log's
// RENDERING (`##[group]`); the stream scripts/test.mjs reads is RAW_GROUPS'.
const TIMED_OUT = `
##[group]apps/wrench/semantic.test.ts:
(pass) every sample > drag-and-drop.wrench: tokens are ordered identifiers; hints name real parameters [120.00ms]

##[endgroup]

##[group]apps/wrench/samples.test.ts:
(fail) Minesweeper > the level buttons share levelClick: a bigger board adds squares, a smaller removes them [10545.22ms]
  ^ this test timed out after 5000ms.
(pass) Drag and Drop > fruit moves between the lists by its data; DragOver accepts; the note moves; files list [380.22ms]

##[endgroup]

##[group]sdk/wren/gen/gen.test.ts:
(fail) generation never guesses > a tagged fixture module generates [7815.38ms]
  ^ this test timed out after 5000ms.

##[endgroup]

##[group]apps/wrench/semantic.test.ts:
(pass) every sample > tic-tac-toe.wrench: tokens are ordered identifiers; hints name real parameters [235.05ms]

##[endgroup]

2 tests failed:
(fail) Minesweeper > the level buttons share levelClick: a bigger board adds squares, a smaller removes them [10545.22ms]
  ^ this test timed out after 5000ms.
(fail) generation never guesses > a tagged fixture module generates [7815.38ms]
  ^ this test timed out after 5000ms.

 5950 pass
 2 fail
 84504 expect() calls
Ran 5952 tests across 653 files. [147.62s]
`;

// Trimmed from CI job 108303405109 (#1182's first attempt): slow (9 s), but an
// assertion failed; the error comes BEFORE the (fail) line and nothing after.
const ASSERTION = `
##[group]sdk/wren/watchdog.test.ts:
(pass) watchdog on a worker VM > a finite loop under the budget, and a sleeping loop, are never reported [5063.28ms]
347 |         expect(reported).toBe(false);
                               ^
error: expect(received).toBe(expected)

Expected: false
Received: true

      at <anonymous> (/home/runner/actions-runner/_work/pc/pc/sdk/wren/watchdog.test.ts:347:26)

##[error]Expected: false
Received: true

      at <anonymous> (/home/runner/actions-runner/_work/pc/pc/sdk/wren/watchdog.test.ts:347:26)
(fail) watchdog on a worker VM > a program stopped at a breakpoint longer than the budget is not reported [9171.59ms]

##[endgroup]

1 tests failed:
(fail) watchdog on a worker VM > a program stopped at a breakpoint longer than the budget is not reported [9171.59ms]

 5916 pass
 1 fail
 84379 expect() calls
Ran 5917 tests across 651 files. [51.23s]
`;

// Trimmed from CI job 108311018780 (#1189's first run, Bun 1.4.2) in the raw
// form Bun wrote it: the job log shows `##[group]` where the stream had
// `::group::`, and the rerun that followed, `bun test
// ./::group::apps/wrench/samples.test.ts`, printed `Test filter … had no
// matches`, which is how the raw form is known.
const RAW_GROUPS = `
::group::scripts/migrate-tree.test.js:
(pass) modes and safety > --check fails on anything a merged-in branch left at old paths; --new-files fixes it [2197.47ms]

::endgroup::

::group::apps/wrench/samples.test.ts:
(fail) Minesweeper > the level buttons share levelClick: a bigger board adds squares, a smaller removes them [8486.43ms]
  ^ this test timed out after 5000ms.

::endgroup::

::group::sdk/wren/vm.test.ts:
(pass) worker backend > dispose frees the VM id for reuse and detaches its host [890.27ms]

::endgroup::

1 tests failed:
(fail) Minesweeper > the level buttons share levelClick: a bigger board adds squares, a smaller removes them [8486.43ms]
  ^ this test timed out after 5000ms.

 5950 pass
 1 fail
 84504 expect() calls
Ran 5951 tests across 655 files. [129.60s]
`;

const MINESWEEPER =
  "Minesweeper > the level buttons share levelClick: a bigger board adds squares, a smaller removes them";

const WREN_WORKER_TIMEOUT = `
::group::sdk/wren/format.test.ts:
error: Wren check timed out
(fail) every shipped Wren text > messed up, formats back and compiles the same [25427.49ms]
::endgroup::
1 tests failed:
(fail) every shipped Wren text > messed up, formats back and compiles the same [25427.49ms]
1 pass
1 fail
`;

const SYNTAX_WORKER_TIMEOUT = `
::group::sdk/gui/internal/editor-syntax-session.test.ts:
error: Syntax worker did not settle
(fail) pending comment commands wait for current syntax and retain each undo step [3682.37ms]
::endgroup::
1 tests failed:
(fail) pending comment commands wait for current syntax and retain each undo step [3682.37ms]
1 pass
1 fail
`;

describe("parseTestFailures + classifyFailures", () => {
  test("a Wren worker deadline retries its file serially, while an assertion remains hard", () => {
    const timed = classifyFailures(parseTestFailures(WREN_WORKER_TIMEOUT), { crashed: false });
    expect(timed.hard).toEqual([]);
    expect(timed.timedOut).toEqual([
      {
        file: "sdk/wren/format.test.ts",
        title: "every shipped Wren text > messed up, formats back and compiles the same",
        ms: 25427.49,
        timeoutMs: 5000,
        timedOut: true,
      },
    ]);
    expect(classifyFailures(parseTestFailures(ASSERTION), { crashed: false }).hard).toEqual([
      "sdk/wren/watchdog.test.ts: watchdog on a worker VM > a program stopped at a breakpoint longer than the budget is not reported",
    ]);
  });
  test("a syntax worker deadline retries its file serially", () => {
    const timed = classifyFailures(parseTestFailures(SYNTAX_WORKER_TIMEOUT), { crashed: false });
    expect(timed.hard).toEqual([]);
    expect(timed.timedOut).toEqual([
      {
        file: "sdk/gui/internal/editor-syntax-session.test.ts",
        title: "pending comment commands wait for current syntax and retain each undo step",
        ms: 3682.37,
        timeoutMs: 3000,
        timedOut: true,
      },
    ]);
  });
  test("a test killed by its timeout is retryable, in the file it ran in", () => {
    const r = parseTestFailures(TIMED_OUT);
    expect(r.failures).toEqual([
      {
        file: "apps/wrench/samples.test.ts",
        title: MINESWEEPER,
        ms: 10545.22,
        timeoutMs: 5000,
        timedOut: true,
      },
      {
        file: "sdk/wren/gen/gen.test.ts",
        title: "generation never guesses > a tagged fixture module generates",
        ms: 7815.38,
        timeoutMs: 5000,
        timedOut: true,
      },
    ]);
    expect(r.failCount).toBe(2);
    const c = classifyFailures(r, { crashed: false });
    expect(c.hard).toEqual([]);
    expect(filesOf(c.timedOut)).toEqual([
      "apps/wrench/samples.test.ts",
      "sdk/wren/gen/gen.test.ts",
    ]);
  });

  test("a raw ::group:: header names the file itself, not the workflow command", () => {
    const r = parseTestFailures(RAW_GROUPS);
    expect(r.failures).toEqual([
      {
        file: "apps/wrench/samples.test.ts",
        title: MINESWEEPER,
        ms: 8486.43,
        timeoutMs: 5000,
        timedOut: true,
      },
    ]);
    expect(classifyFailures(r, { crashed: false }).hard).toEqual([]);
  });

  test("other workflow commands before a line are stripped too", () => {
    const r = parseTestFailures(
      "\x1b[0m::group::a.test.ts:\n" +
        '::error file=a.test.ts,line=3,title=error: Test "slow" timed out after 5000ms::Test "slow" timed out\n' +
        "(fail) slow [5001.00ms]\n  ^ this test timed out after 5000ms.\n::endgroup::\n 0 pass\n 1 fail\n",
    );
    expect(r.failures).toEqual([
      { file: "a.test.ts", title: "slow", ms: 5001, timeoutMs: 5000, timedOut: true },
    ]);
  });

  test("a slow assertion failure is not a timeout, and is never retried", () => {
    const r = parseTestFailures(ASSERTION);
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toMatchObject({ file: "sdk/wren/watchdog.test.ts", timedOut: false });
    expect(classifyFailures(r, { crashed: false })).toEqual({
      timedOut: [],
      hard: [
        "sdk/wren/watchdog.test.ts: watchdog on a worker VM > a program stopped at a breakpoint longer than the budget is not reported",
      ],
    });
  });

  test("one assertion failure among timeouts fails the whole run", () => {
    const mixed = TIMED_OUT.replace(" 2 fail\n", " 3 fail\n").replace(
      "2 tests failed:",
      ASSERTION.slice(0, ASSERTION.indexOf("1 tests failed:")) + "3 tests failed:",
    );
    const c = classifyFailures(parseTestFailures(mixed), { crashed: false });
    expect(c.timedOut).toHaveLength(2);
    expect(c.hard).toHaveLength(1);
    expect(c.hard[0]).toStartWith("sdk/wren/watchdog.test.ts: ");
  });

  test("a beforeEach/afterEach hook that timed out counts as a timeout", () => {
    const r = parseTestFailures(
      "a.test.ts:\n(fail) x > y [5001.00ms]\n  ^ a beforeEach/afterEach hook timed out for this test.\n\n 0 pass\n 1 fail\n",
    );
    expect(r.failures).toEqual([
      { file: "a.test.ts", title: "x > y", ms: 5001, timeoutMs: null, timedOut: true },
    ]);
  });

  test("sees the timeout marker through ANSI colour, outside GitHub Actions", () => {
    const r = parseTestFailures(
      "\x1b[0ma.test.ts:\x1b[0m\n\x1b[31m(fail)\x1b[0m slow \x1b[2m[5003.10ms]\x1b[0m\n" +
        "  \x1b[2m^ this test timed out after 5000ms.\x1b[0m\n 0 pass\n 1 fail\n",
    );
    expect(r.failures).toEqual([
      { file: "a.test.ts", title: "slow", ms: 5003.1, timeoutMs: 5000, timedOut: true },
    ]);
  });

  test("a failure Bun counted but this parser did not read fails the run", () => {
    // The (fail) line only in the summary: no file section printed it.
    const r = parseTestFailures("1 tests failed:\n(fail) lost [1.00ms]\n\n 0 pass\n 1 fail\n");
    expect(r.failures).toEqual([]);
    expect(classifyFailures(r, { crashed: false }).hard).toEqual([
      "Bun counted 1 failing test(s) but 0 were read from its output",
    ]);
  });

  test("an error outside any test fails the run", () => {
    const c = classifyFailures(parseTestFailures(" 12 pass\n 0 fail\n 1 error\n"), {
      crashed: false,
    });
    expect(c.hard).toEqual(["1 error(s) outside any test"]);
  });

  test("a test that prints counts of its own is not read as Bun's", () => {
    const r = parseTestFailures(
      "a.test.ts:\n 3 errors\n 2 fail\n(pass) ok [1.00ms]\n 1 pass\n 0 fail\n",
    );
    expect(r).toEqual({ failures: [], failCount: 0, errorCount: 0 });
  });
});

// Bun reports each test as `(pass) <title>` / `(fail) <title>`, and a crashed
// worker's files as `✗ <file>`. A title that contains one of those markers
// makes every grep of a CI log report it: this file's own test was titled
// "… a failing-test line or an error count is" and read as a failing test in the
// logs of #1175, #1180 and #1182, while it passed in every one of them.
const RUNNER_MARKERS = ["(pass)", "(fail)", "(skip)", "(todo)", "✗", "✓"];
const TEST_ROOTS = ["apps", "sdk", "shell", "scripts"];
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const TITLE = /\b(?:describe|test|it)(?:\.\w+)*\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;

/** @param {string} dir @returns {Generator<string,undefined,unknown>} */
function* testFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* testFiles(path);
    else if (TEST_FILE.test(entry.name)) yield path;
  }
}

test("no test title carries a runner status marker", () => {
  const root = new URL("..", import.meta.url).pathname;
  const offenders = [];
  let titles = 0;
  for (const dir of TEST_ROOTS) {
    for (const file of testFiles(join(root, dir))) {
      for (const [, , title] of readFileSync(file, "utf8").matchAll(TITLE)) {
        titles++;
        if (RUNNER_MARKERS.some((m) => title.includes(m))) {
          offenders.push(`${file.slice(root.length)}: ${String(title)}`);
        }
      }
    }
  }
  // The scan read the tree, so an empty offender list means something.
  expect(titles).toBeGreaterThan(1000);
  expect(offenders).toEqual([]);
});
