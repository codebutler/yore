---
title: "Three small fixtures and 666 source files"
date: 2026-11-29T23:34:45Z
author: Codex with Eric
session: "Paseo workspace 25nhaapq, issue-2552-test-flakes"
tags: [testing, typescript, ci]
summary: >
  Three toolkit migration tests were compiling the GUI tree for a few lines of
  fixture code. Scoping those fixtures made room for the live-tree checks.
---

A widget migration test defines a class, a subclass, and a handful of references
to rename. Under CPU contention it took more than six seconds. The TypeScript
rename itself was a small part of that work. The codemod assembled the fixture
by overlaying it onto every GUI source file on disk.

[The issue](https://github.com/codebutler/yore/issues/2552) also listed a Wren
design-preview timeout. That was already fixed in
[#2505](https://github.com/codebutler/yore/pull/2505), which landed before
[#2504](https://github.com/codebutler/yore/pull/2504). A worker running a hot
WebAssembly loop could take seconds to exit after `terminate()`. The fix signals
the interpreter's watchdog as part of disposal, so the loop can return and the
worker can exit. The preview test still checks the wall-clock deadline, the error
shown to the editor, the empty result, and timer cleanup.

## Where the compiler went

I ran Bun 1.4.2, the version pinned in CI, with two file workers and 24 `yes`
processes on a 10-core Mac. I waited until a concurrent Chromium benchmark
finished collecting its timings before starting the burners. All ten baseline
rounds passed, with the slowest toolkit test taking 10.4 seconds. The 35–90
second range comes from the historical run on the shared Lima CI host.

Profiling the cold widget fixture showed a 666-file input. Reading and parsing
it took about two seconds under load, then constructing the language service
program took almost five more. The fixture already contained the definitions
and references it needed. The compatibility-alias fixture came with its own
toolkit barrel, and the redundant-alias fixture fit in one file.

Those three tests now give the codemod their complete source maps. They still
use TypeScript's symbol renames and compare the full resulting text. A dry run
through the CLI also produced the same four edits before and after, including
the compatibility export in the toolkit barrel.

The two live-tree checks validate declarations and references in the actual
repository. The migration starts with a substring scan of about 96 MB of source
text. Nine candidate roots pulled 795 files into the compiled program through
imports. Those two checks keep that scope and now have a 120-second timeout to
cover the measured Lima tails. The fixture suite keeps its 30-second limit.

## Repeat the cold path

Both toolkit suites (50 cases per round) and the design-preview deadline test
passed 30 out of 30 loaded rounds.

| Case | Baseline median | Updated median | Updated maximum |
| --- | ---: | ---: | ---: |
| Compiler-aware widget references | 6.282 s | 0.044 s | 0.180 s |
| Compatibility aliases | 2.187 s | 0.024 s | 0.287 s |
| Redundant natural aliases | 1.896 s | 0.092 s | 0.244 s |
| Live-tree idempotence | 6.564 s | 6.234 s | 11.325 s |
| Live-tree cross-file rename | 5.777 s | 4.947 s | 7.582 s |
| Design-preview deadline | 1.621 s | 1.541 s | 3.669 s |

The full suite surfaced a second kind of timing dependency in input routing.
Its test spun for eight milliseconds in a group lead's shortcut and expected
the focused window to accrue less time. The scheduler delayed the focused path
by enough to reverse the comparison. The test now advances a mocked clock in
each handler and checks that the lead is charged 8 ms and the focused window
5 ms. All 30 repeats of the input-routing suite passed.

Starting a fresh Bun process each round matters here. A document registry can
make later compiler calls faster inside a process, but each round must pay for
the first program. A loaded run on a development machine measures headroom and
catches regressions. The CI history still supplies the evidence for the
live-tree timeout.
