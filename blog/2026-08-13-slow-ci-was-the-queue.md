---
title: "Slow CI wasn't typecheck — it was the sm queue"
date: 2026-08-13T10:05:31Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019ffa8f-91e9-70be-ba7b-b2fde8414584
pr: https://github.com/codebutler/yore/pull/900
tags: [ci, performance, namespace, typecheck]
summary: >
  typecheck and bun test looked "slow" in CI wall clock, but the work itself was
  ~30s / ~20s. The bill was Namespace's per-profile sm queue, shared with
  multi-minute preview deploys. Moving the short gates to xs (and overlapping
  the four tsc projects) fixes the symptom without renaming required checks.
---

"Investigate slow CI typecheck + test." Fair request — recent CI runs were
regularly 6–15 minutes end-to-end, and the two heavy-looking rows were always
`check (typecheck, sm)` and `check (test, sm)`.

The step logs said something else.

## The numbers that didn't match the feeling

On a green `main` run this morning:

| Step | Duration |
|---|---|
| `bun run typecheck` | **33s** |
| `bun run test` | **21s** |
| Wall-clock CI | **6m7s** |

Locally, on a 4-core box: typecheck ~27s serial, test ~20s / 2279 tests. The
work is fine. So where did the other five minutes go?

Job `startedAt` vs workflow `createdAt`. On that same run, format/lint grabbed
`xxs`/`xs` runners within seconds; typecheck and test sat in the **`sm` pool
queue for ~4–5 minutes** before a runner appeared. Another PR the same night
waited **~14 minutes** for any `sm` capacity at all. One Gecko-preview push got
`test` onto `sm` in a minute and left `typecheck` queued for **eight more** —
the PR's own preview deploy was holding the other `sm` slot.

![Horizontal bar chart: for six recent CI runs, amber sm-queue-wait bars of 1–14.5 minutes dwarf green typecheck-work tips of under a minute](./assets/slow-ci-typecheck-test/queue-vs-work.svg)

Amber is waiting. Green is doing the thing we thought was slow.

## Why sm was the wrong pool

`ci-workflows.md` already tells this story for the *old* shared `default`
pool: Namespace concurrency is **per profile**, the cap is hard to raise, and
a long-hold job starves everything else on that label. The t-shirt split
(`xxs`/`xs`/`sm`/`md`/`lg`) was supposed to keep PR gates off the heavy work.

But `typecheck` and `test` were still on `sm` — the same profile as
`pr-preview`, `deploy`, `preview-base-sync`, and friends. A preview rclone of
the tree is a perfectly reasonable 5–10 minute `sm` tenant. Two CI gates that
need ~30s of CPU should not be in that lobby.

Every merge made it worse: CI's two `sm` jobs + Deploy + Sync preview base =
four claimants, before any open PR's preview is counted.

## What we changed

**1. Move typecheck + test to `xs`.** Lint and `rebuild-catalogs` already live
there; nothing on `xs` holds a runner for minutes. The short bun gates share
that pool; previews keep `sm` to themselves.

**2. Keep the GitHub check *names* ending in `, sm)`.** The Default Rules
ruleset requires `check (typecheck, sm)` and `check (test, sm)` by string. If
the matrix profile token changes, every open PR parks on "expected — waiting"
until someone edits the ruleset in lockstep (we learned that the hard way with
the old catalog-check jobs). So `ci.yml` now has a separate `gate:` field:
profile = where it runs, gate = stable check identity. Slightly ugly; beats a
ruleset footgun.

**3. Parallelize the four `tsc` projects.** `bun run typecheck` was a long
`&&` chain: `jsconfig` → `tsconfig` → `drivers` → `check-app-nodom` (itself a
`tsc -p tsconfig.nodom.json`) → a pile of sub-second textual gates.
`scripts/typecheck.mjs` overlaps the four heavy compiles with a CPU-bounded
pool, then runs the light gates serially. ~27s → ~15s on 4 cores; on a 2-vCPU
`xs` runner it's roughly a wash with the old serial time, which is fine —
leaving the `sm` queue is the real win.

## Caveat for this PR's own CI

`ci.yml` runs on `pull_request_target`, so the **workflow definition comes
from `main`** until this merges. This PR's checks still schedule typecheck/test
on `sm`; they *do* execute the new `scripts/typecheck.mjs` because checkout
pulls the PR head. The `xs` routing only lights up for the first post-merge
run. Watch that one for queue times — it should stop tracking preview deploys.

## Lessons

- **Wall-clock CI ≠ step duration.** Read `startedAt` against workflow
  `createdAt` before optimizing the compiler.
- **Per-profile pools only help if short gates and long-hold jobs don't share
  a label.** Putting a 30s typecheck next to a 10-minute preview re-creates the
  old `default`-pool starvation with nicer names.
- **Required check contexts are load-bearing strings.** If the job name
  embeds the runner size, you can't resize the job without a ruleset dance —
  keep a stable identity token separate from the capacity token.
