---
title: "The crash charged to the wrong file"
date: 2026-09-25T21:21:12Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1171
tags: [ci, bun, testing, gc, debugging]
summary: >
  CI kept losing a Bun test worker to a SIGSEGV "while running
  skia-text.test.ts", and 300 other files went down with it. The file named in
  the error had nothing to do with it: a finished test file's
  FinalizationRegistry cleanup was running on a registry the garbage collector
  had already destroyed. Measured, cited to a Bun bug, and worked around.
---

Twice in one day, the `check (checks, xs)` job failed like this:

```
panic(main thread): Segmentation fault at address 0x38
oh no: Bun has crashed. This indicates a bug in Bun, not your code.
✗ sdk/platform/renderer/skia-text.test.ts (worker crashed: SIGSEGV)
✗ apps/help/wren-ref.test.ts (aborted: worker panicked)
✗ apps/help/wren-store.test.ts (aborted: worker panicked)
… 297 more …
```

A rerun passed. The obvious reading is that `skia-text.test.ts` does
something dangerous: it loads CanvasKit, a 7 MB Skia wasm build, and it was
the file on screen when the worker died. The obvious fix is to give it its own
process. That fix would have moved the crash to the next file.

## Reading the trace

Bun prints a `bun.report` link with every panic. The page behind it decodes
the stack, and the frames were specific:

```
Vector.h:916                 removeLast
JSFinalizationRegistry.cpp   takeDeadHoldingsValue
JSFinalizationRegistry.cpp   runFinalizationCleanup
JSCTaskScheduler.cpp:125     Bun::runPendingWork
…
VirtualMachine.rs            load_entry_point_for_test_runner
```

So the crash was not in CanvasKit, and not in the test. It was JavaScriptCore
running a FinalizationRegistry cleanup callback, from Bun's deferred-work
queue, while the next test file was still loading its imports.

The faulting addresses (0x20, 0x38, 0x70 across three crashes) were the
second clue. `takeDeadHoldingsValue` pops the last element of a vector of
8-byte slots. A destructed WTF `Vector` has its buffer freed and set to null
but keeps its size, so popping from one reads `null + size * 8`: a small
address that changes with how many entries were pending. That pattern means
the registry object had already been destroyed.

## Whose registry?

JSC's source at Bun's pinned WebKit revision explains how that can happen.
When a collection finds a registry's targets dead, it schedules the cleanup
with `DeferredWorkTimer::addPendingWork`. If the realm that owns the registry
dies before the job runs, JSC is supposed to cancel it: at the end of every
collection, `cancelPendingWork(VM&)` walks `m_pendingTickets` and cancels
tickets whose realm is unmarked.

Bun installs an `onAddPendingWork` hook, and with the hook set the ticket goes
to Bun's own scheduler **instead of** `m_pendingTickets`. The end-of-GC walk
finds nothing to cancel. The only other cancellation is `~JSGlobalObject`,
which runs when the dead global's block is swept, and sweeping is lazy. If
the registry's block is swept first, the job runs against a destroyed cell.

Bun's tracker already had it: [oven-sh/bun#39994][39994] (open) describes
this exact trace for a dying `node:vm` context, and
[#42110][42110] narrows it for `bun test --isolate`. #42110 merged on
September 9, four days after 1.4.2, which is still the latest release.

In our suite the dying realm is a test file. `--parallel` implies `--isolate`,
so every file runs in a fresh global that is retired when the next file
starts. A file that leaves a cleanup job queued at that moment leaves a
landmine. The file that steps on it is whichever one is running when the job
fires, and the likely one is a file that allocates new registries, because
that allocation sweeps the old registry's block. Every CanvasKit file does
this in its first `await init()`. That is why the failures named
`skia-text.test.ts` twice and `skia-pointer.test.ts` twice: they were where
the crash showed up, not where it started.

## Reproducing it

A container matching the runner (ARM64 Ubuntu 24.04, Bun 1.4.2, a 4500 MB
memory cap) reproduced it on the `sdk/platform/renderer` directory alone:
9 crashes in 330 runs, every one the same trace. Memory was not a factor. The
CI crash reported 0.34 GB RSS on a 4.7 GB machine.

A minimal synthetic repro failed, and the failure was informative.
`Bun.gc(true)` is a synchronous full collection that sweeps eagerly, so the
dead global's destructor cancels the ticket before the job can run. The bug
needs the lazy sweep, which a hand-written test cannot force. The natural
2.7% rate had to serve as the measurement.

## The fix that wasn't

`bun test` has a `--no-isolate` flag: one global per worker, so no realm is
retired during the run and the bug has nothing to act on. It was faster
(18 s against 42 s for the full suite) and crashed 0 times in 150 runs.

It also broke 35 tests when the whole suite ran in one worker. A file's
web-streams setup leaked into `vendor/tcpip`, and two files' `mock.module`
stubs would leak into anything that ran after them in the same worker. With
four workers the file-to-worker assignment changes from run to run, so this
would have replaced a 2.7% crash with order-dependent failures that are
harder to diagnose. Isolation was doing real work.

## What shipped

The precondition is a pending FinalizationRegistry cleanup job, and nothing
in this tree needs finalizers to run during tests. The only users are
vendored wasm libraries: CanvasKit's embind and Yoga use them to free
wasm-heap memory for wrappers nobody disposed, and that heap belongs to a
realm that lasts for one test file. So a `bunfig.toml` preload
(`scripts/test-preload.js`) replaces `FinalizationRegistry` in every test
realm with one whose `register` does nothing. No registrations means no
cleanup jobs, so nothing can go stale. The preload runs once per isolated
realm, which was checked before relying on it. Its comment names #39994 and
says to delete it when the pinned Bun ships the fix.

| `sdk/platform/renderer`, `--parallel=4`, Bun 1.4.2 ARM64 | crashed runs | mean |
|---|---|---|
| before | 9 / 330 (2.7%) | 2.9 s |
| with the preload | 0 / 300 | 2.8 s |

At the baseline rate, 300 clean runs would happen by chance about 0.03% of
the time. The full suite then passed ten times with no crash. In CI the crash
had hit at least 4 of 418 completed runs since September 18 (a lower bound: a run rerun green keeps only its last attempt's log).

The second change is for the next crash, whatever causes it. `bun run test`
now goes through `scripts/test.mjs`, which parses Bun's
`✗ <file> (worker crashed: …)` and `(aborted: …)` lines. It prints the file
that crashed with its report link and adds a GitHub warning annotation. Then
it runs the crashed and aborted files again in one isolated worker. Before
this, a genuinely failing test queued behind a crash was reported as
"aborted" alongside 300 innocent files. Now it fails the run by name.

## Lessons

- **The file named in a crash is where it surfaced, not necessarily where it
  started.** Deferred work (finalizers, wasm compiles, `Atomics.waitAsync`)
  runs whenever the event loop next turns, and that can be in another file.
- **Decode the crash report before reading test code.** The `bun.report`
  page named JSC frames that the test source never would have.
- **A fault at a small, varying address suggests a destroyed container**:
  null buffer, stale size. That told us early that an object had been freed.
- **Weigh a workaround against what it removes.** `--no-isolate` fixed the
  crash by removing isolation, and the suite depended on isolation.

[39994]: https://github.com/oven-sh/bun/pull/39994
[42110]: https://github.com/oven-sh/bun/pull/42110
