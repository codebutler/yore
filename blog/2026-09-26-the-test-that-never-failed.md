---
title: "The test that never failed"
date: 2026-09-26T01:29:28Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/pc/pull/1189
tags: [ci, bun, testing, flaky-tests, debugging]
summary: >
  A crash-report test "kept failing" in CI across three unrelated PRs. It had
  passed every time. Its title contained the string "(fail)", so every grep of
  a CI log listed it. The real failures were timeouts on a shared runner, and
  now the test runner retries those once, serially, and says so.
---

Three unrelated PRs, #1175, #1180 and #1182, had red CI. Each time the same
suspect came up:

```
parseWorkerCrashes > a crash alone is not a failing test; a (fail) line or an error count is
```

It was the newest test in the tree. It came from #1171, the wrapper that
reruns files when a Bun worker dies of the FinalizationRegistry SIGSEGV (see
[the crash charged to the wrong file](2026-09-25-the-crash-charged-to-the-wrong-file.md)).
It ran in under a millisecond, so load could not explain it. It passed on
plenty of runs, so it looked intermittent. The obvious guesses were global
state leaking between files under `--parallel=4`, `CI` or `GITHUB_ACTIONS`
changing the output, or the preload interacting with it.

None of those guesses got tested, because the logs came first.

## Reading every failed job

`gh run list --status failure` shows only the latest attempt of each run.
The PRs in question had been re-run, and their failed first attempts sat
behind `gh api …/runs/<id>/attempts/1/jobs`. Pulling every failed
`check (checks, xs)` job since #1171 gave 15 logs. Stripping ANSI and
timestamps, then grepping for `(fail)`, gave this for #1180's first attempt:

```
(fail) Minesweeper > the level buttons share levelClick: … [10545.22ms]
(fail) generation never guesses > a tagged fixture module generates [7815.38ms]
(pass) parseWorkerCrashes > a crash alone is not a failing test; a (fail) line or an error count is [0.12ms]
```

It says `(pass)` at the start of the line. Across all 15 jobs the test failed
zero times. It showed up in every `grep '(fail)'` because its **title**
contains `(fail)`. Its neighbours `names the crashed file…` and
`filesToRerun…` turned up in greps for "crash" the same way. There was never
a flaky test. There was a test whose title put Bun's failure marker in every
log that ran it.

The fix is at that cause: retitle the test, and add a guard that scans every
`describe`/`test`/`it` title literal under `apps/`, `sdk/`, `shell/` and
`scripts/` for Bun's runner markers (`(pass)`, `(fail)`, `(skip)`, `(todo)`,
`✗`, `✓`). The guard also asserts that it read more than a thousand titles,
so an empty offender list means something. Putting the old title back makes
the guard fail with exactly that line.

## What was actually failing

With the false suspect out of the way, the 15 logs tell a plainer story:

| failure | kind |
|---|---|
| `hotSwap with the watchdog > a swap waits behind a spinning handler` | assertion, 4 jobs |
| generator fixture, 5–7 s against a 5 s limit | timeout |
| Minesweeper level buttons, 10.5 s | timeout |
| formatter "messed up" round-trip, Step Into, Wren fuzz | timeout |
| watchdog "stopped at a breakpoint", 9.2 s | assertion |
| `Run >` modifiers, Omnia Factbook article | real regressions, fixed by their PRs |

Most of the red is tests running past their time limit. `check (checks, xs)`
runs on the self-hosted lima runners on the same Mac as every local agent.
While this was being written, `uptime` read a load average between 25 and
100 on 10 cores. A test that takes 1.5 s on a quiet machine hits 10 s there.

The two local failures the task mentioned had the same cause.
`worker boot within 100 ms` in `prelude-boot.test.ts` and `bindings.test.ts`
is a perf budget that only runs off CI (`ASSERT_BOOT_TIME = !process.env.CI`).
Across four full local runs the worker-boot medians were 69–73 ms (pass),
then 97–124 ms (fail) as the host's load climbed. The same two tests run
alone measured 36–65 ms three times in a row. Nothing in the code slowed
down, so the budgets stay as they are.

## Retrying timeouts, and nothing else

`scripts/test.mjs` now reads each `(fail)` line together with the file header
it appeared under (`path:` locally; under `--parallel` a file's header can
repeat). A timeout has an exact
signature in Bun 1.4.2: the line right after the `(fail)` is

```
  ^ this test timed out after 5000ms.
```

An assertion failure prints its error before the `(fail)` line and nothing
after it. #1182's watchdog failure took 9 seconds, but it was an assertion,
so it is not retried. If every failure is a timeout, those files run again
once with plain `bun test`, without `--parallel`. The run passes only if that
second run passes, and a "Retried after timeout under load" block plus a
GitHub warning annotation name each test with its time and its limit.
Anything else fails the run at once without a retry: an assertion, an error
outside a test, a timeout in a file the parser could not attribute, or a
difference between Bun's own ` N fail` count and the failures parsed from
the output. The last check matters most. It stops a format change in Bun
from turning a failure the parser missed into a pass.

The fixtures in the unit tests are trimmed from the real 1.4.2 CI logs, not
from local output. The local Bun turned out to be 1.3.14, which is also why
the FinalizationRegistry crash never reproduced on a laptop. A throwaway
end-to-end check covered the four cases: timeout then pass (exit 0,
annotated), timeout twice (exit 1), timeout plus an assertion (exit 1, no
rerun), and an assertion alone (exit 1).

## The retry's own first run

The PR's first CI run hit a timeout (Minesweeper, 8486 ms against 5000), and
the retry triggered as intended. Then it ran
`bun test ./::group::apps/wrench/samples.test.ts`, Bun said
`Test filter … had no matches`, and the run failed. The fixtures had been
copied from the downloaded job log, which shows each file as
`##[group]apps/…:`. That is GitHub's rendering. The stream the script
actually reads carries the workflow command Bun wrote, `::group::apps/…:`.
The parser now strips any workflow command at the start of a line, the
fixture from that run is kept in its raw form, and a rerun that names a file
that doesn't exist, or that Bun says matched nothing, now stops the run with
a message calling it a parser bug. Before, it was reported as a rerun that
"failed". The raw form was checked end to end in the `oven/bun:1.4.2`
container with `GITHUB_ACTIONS=true`, which is where it can be seen.

## What is still open

The `hotSwap with the watchdog` failure is not a timeout, and the retry
correctly leaves it alone. It saw a second "not responding" event. After
`await swap`, the only watchdog-timed window is the final trivial
`interpret`, which needs more than 150 ms to trip the budget. With a probe in
place it measured 1.6–23 ms alone and at most 35 ms with 16 copies running
at once. It failed once in three local suite runs and in 4 of the 15 CI
jobs. It is still unexplained and is left as a known gap rather than papered
over.

## Lessons

- **Read the whole log line.** `grep '(fail)'` matched a test's title. Check
  the start of the line before blaming the test.
- **`gh run list` hides failed attempts.** A re-run replaces the attempt that
  failed. Use the attempts API.
- **Only retry what you can name.** A retry that accepts any failure hides
  real bugs. This one retries only the timeout signature, and checks Bun's
  count against its own.
- **A downloaded log is not the stream.** GitHub rewrites workflow commands
  when it shows them. Take fixtures from what the process reads, or check
  them against it.
- **Record the environment with the number.** Load average and Bun version
  explained both mysteries here, and neither shows up in the test itself.
