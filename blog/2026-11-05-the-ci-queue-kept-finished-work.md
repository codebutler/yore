---
title: "The CI queue kept finished work"
date: 2026-11-05T03:27:16Z
author: Codex with Eric
session: codex://thread/01a1a9b5-e5fd-7072-8dec-94bd2df3aafb
tags: [ci, testing, performance]
summary: >
  An eight-minute check could take two hours to return because every branch
  shared one queue. Cancelling obsolete PR runs and trimming redundant work
  reduced demand without deleting regression coverage.
---

An eight-minute CI job was spending nearly two hours waiting to start. The
runner was working; the queue was keeping work that no longer needed a turn.

Four successful PR runs took between seven and nine minutes after waiting
70–114 minutes. Inside the jobs, tests took roughly five minutes and typechecks
another minute and a half to two and a half. Formatting, lint and the calculator
scenarios were comparatively cheap. Cutting those would have saved seconds
while leaving the main source of delay intact.

All check jobs shared `ci-checks-lima`. That serialization had a reason: several
compiler and test processes competing on the same host had previously caused
slowdowns and timeout retries. Removing the limit would recreate that problem.
The first useful question was which queued jobs still mattered.

## Closing a PR should release its place

Thirteen pending runs belonged to closed PRs. Twelve had merged; one had closed
without merging. Each run's branch and exact head commit were checked against
its PR, then its state was checked again before cancellation. All thirteen
cancellations completed. The queue was down to ten pending runs at the next
observation, including new arrivals.

The permanent fix uses the concurrency mechanism already in place. CI now
listens for the PR's `closed` event. That event enters the same workflow group
and cancels the previous run, while a job condition skips the new check before
it requests a runner. A cancellation job placed behind the same queue would
have waited behind the work it needed to remove. The merged branch still gets
its normal push check.

## Not every migration test is a fixture

The old migration suites looked like straightforward candidates for selective
execution. Most exercise codemods over fixture strings or temporary trees.
But two scan the real repository: one checks that the completed migration is
idempotent, and another verifies a cross-file rename against tracked sources.
Skipping those for an app change would weaken their coverage.

Those two tests moved into an unconditional suite. The fixture suites can now
be omitted on unrelated PRs. Their input filter includes the SDK because some
fixtures compile against its real declarations, plus scripts, vendor code,
package and compiler configuration, patches and the migration map. Local runs,
branch pushes and manual dispatches still run everything. A failed filter or
a PR reaching the file-list API's limit also runs everything.

The typecheck had a simpler duplication. The system project already includes
all 31 vnet source roots with identical compiler options. Its separate vnet
invocation was removed from the full gate; the focused config remains available
for local networking work.

These changes do not make one shared runner handle unlimited demand. They
remove obsolete queue entries, one duplicate compiler invocation, and some
unnecessary fixture work. More throughput still needs capacity or further
measured reductions. Keeping useful work out of the queue was a better first
step than treating every slow test as disposable.
