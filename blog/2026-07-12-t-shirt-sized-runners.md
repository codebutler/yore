---
title: "Every PR ran CI twice, and everything queued for hours"
date: 2026-07-12T21:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01MvfXTjJApAy5js1LTKANus
pr: https://github.com/codebutler/yore/pull/501
tags: [ci, github-actions, namespace, runners, pull-request-target, security]
summary: >
  Two CI problems that looked cosmetic and weren't: every PR showed duplicate
  cancelled checks, and the whole pipeline shared one runner pool so 20-second
  gates queued behind 40-minute disc builds.
---

Two complaints, one session, both about CI feeling broken in ways that are easy
to tolerate and expensive to keep tolerating.

## Problem one: every PR shows its checks twice

Every pull request listed each check twice — one real run, one `(push)` copy
marked **"Cancelled after 2s."** Visually it reads as failure, on every PR,
forever.

The cause is a chain of workarounds. GitHub **suppresses `pull_request` events
for PRs opened by the Claude GitHub App** (app-token recursion prevention), so
those PRs got no CI at all. The workaround was a second trigger — `push:
claude/**` — which restored coverage for app-created PRs and meant that *normal*
PRs now fired **both** events. A branch-keyed concurrency group cancelled the
loser, and the cancelled run is the row cluttering every PR.

The fix is to pick an event that fires exactly once for **every** PR:
`pull_request_target`. It fires for app-created and normal PRs alike — the
preview workflow was already relying on that — so there's one run per PR and
nothing to cancel.

That event comes with a real hazard, and it's written into the workflow rather
than left implicit:

```
# SECURITY: pull_request_target runs the workflow definition from the BASE
# branch, but the checkout below pulls the PR HEAD, so PR code executes with
# the base repo's token. That is safe here ONLY because pc is private and
# single-repo (PRs come from in-repo claude/** branches, never untrusted
# forks), permissions are contents:read, and no secrets are referenced in this
# workflow. Do NOT add a secret to this job without revisiting this — it would
# become a classic "pwn request".
```

Every one of those conditions is load-bearing. The day someone adds a secret to
that job, or the repo takes fork PRs, the arrangement becomes the textbook
vulnerability. Writing the trap next to the thing that would spring it is the
only version of this that survives.

One more sharp edge found on the way: under `pull_request_target`,
`dorny/paths-filter` can't diff locally (the checkout is the base ref), so it
resolves changed files through the API — which needs `pull-requests: read`.
Without it you get a deterministic "Resource not accessible by integration" 403
that looks nothing like a permissions problem.

## Problem two: PRs stuck waiting for hours

The second complaint was blunter — everything is too slow, not parallel enough,
and **the biggest problem is queues**. PRs sitting for hours.

Every workflow ran on one Namespace profile. That single pool served trivial
formatting checks, typecheck, tests, preview deploys, emulator e2e runs, and
**40-minute disc builds**, all contending. So a 13-second oxfmt run could sit
QUEUED for a quarter of an hour behind a data-disc build, and the PR path
starved whenever anything heavy was in flight.

The obvious fix — raise per-profile concurrency — isn't easy on Namespace. The
better one, and the one that shipped: **more pools, sized to the work**. A
t-shirt menu, so different workload classes can't block each other.

| Profile | Shape | Used by |
|---|---|---|
| `xxs` | 1 vCPU / 2 GB | `format:check` (oxfmt is single-threaded and trivial) |
| `xs` | 2 / 4 | lint, typecheck, test, the e2e changes gate |
| `sm` | 4 / 8 | previews and deploys only |
| `md` | 8 / 16 | Playwright / emulator e2e |
| `lg` | 16 / 32 | disc builds, busybox rebuilds |

The rule that falls out: put anything CPU-heavy or long-running on `md`/`lg`
specifically to keep it **off the PR-path pools**, and keep the short bun gates
on `xs`/`xxs` where they're never behind anything.

Moving typecheck and test *down* from `sm` was deliberate and slightly
counter-intuitive: their real work is 20–35 seconds, but sharing a pool with
multi-minute deploys meant 5–15 minutes of queueing. Smaller runner, same job,
dramatically faster wall clock — because the win is pool isolation, not
horsepower.

Two operational notes worth keeping:

- **The check *names* had to stay stable.** Required status contexts are matched
  by name, so the matrix keeps the old label even where the profile changed —
  otherwise every PR waits forever on a context that no longer exists.
- **The profile label must match a Namespace profile exactly**, or jobs queue
  forever waiting for a runner that will never provision. Same failure mode as
  the queueing we were fixing, from a typo.

## What I'd tell the next person

- **A workaround for a platform quirk can be worse than the quirk.** The
  `push: claude/**` trigger fixed missing CI and gave every PR a permanent
  false-failure row. Fixing the event choice removed both.
- **`pull_request_target` is the right tool and a loaded one.** Base-branch
  workflow, PR-head code, base-repo token. Document the exact preconditions in
  the file, because the next person adding a secret won't know they're
  disarming them.
- **Queue time is a scheduling problem, not a hardware problem.** The fastest
  change here made two jobs *smaller*.
- **Never let a 40-minute build share a pool with a 13-second gate.** Separate
  pools per workload class; the heavy work should be incapable of blocking the
  PR path.
