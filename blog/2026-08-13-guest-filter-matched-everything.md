---
title: "The e2e guest filter matched every file"
date: 2026-08-13T10:40:13Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019ffa8f-91e9-70be-ba7b-b2fde8414584
pr: https://github.com/codebutler/yore/pull/902
tags: [ci, e2e, paths-filter, regression]
summary: >
  guest-services was running on every PR — including blog-only and docs-only
  changes — because paths-filter's default `some` predicate treats `!foo` as
  "match every file that isn't foo."
---

While chasing "slow CI," we noticed E2E `guest-services` had run on **39 of the
last 39** workflow runs. Atlas and wine skipped correctly. Guest never did —
not even for a blog post about accent colors, or a Phase-5 design doc that
touched nothing under Machines.

## What the log said

```
Filter atlas = false
Matching files: none

Filter guest = true
Matching files:
  blog/2026-08-12-blue-was-a-constant-not-a-choice.md
  css/tokens.css
  js/accent-prefs.ts
  …

Filter wine = false
Matching files: none
```

Eight changed files. Zero of them under `js/apps/machines/`, `js/vnet/`, or
the guest e2e scripts. Guest still said yes.

## The footgun

After #843 split YoreNet chrome out of the fabric, the guest filter tried to
keep `js/network/**` but skip the tray / Status window:

```yaml
- 'js/network/**'
- '!js/network/tray.ts'
- '!js/network/status-window.ts'
```

`dorny/paths-filter` defaults to `predicate-quantifier: some`: a file matches
if it matches **any** rule. And a rule `!js/network/tray.ts` means "match
every path that is not that file." A blog markdown file is not
`js/network/tray.ts`. So it matches. So guest is true. Every time.

The README even warns about this — negated rules only behave as exclusions
under `some-with-excludes`. We never set that.

## The fix

Don't negate. The fabric is two files now; list them:

```yaml
- 'js/network/index.ts'
- 'js/network/presence.ts'
```

Tray and Status changes stop waking the emulator suite. Blog posts stop
paying for a Buildroot boot. A small regression test under
`scripts/e2e/check-guest-filter.test.js` replays the appearance-merge paths
and fails CI if a `!` rule creeps back in under the default predicate.

Lesson: in paths-filter, `!` is not "except" unless you opt into
`some-with-excludes`. Prefer an explicit keep-list when the keep-list is
small.
