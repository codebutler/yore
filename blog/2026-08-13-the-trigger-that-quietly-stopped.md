---
title: "The trigger that quietly stopped"
date: 2026-08-13T18:58:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01HK2xcg256Eo4YJexLkb7mk
tags: [ci, github-actions, paths-filter, disc-packages, gates]
summary: >
  Asked whether the Atlas disc workflows were firing too often, the run history
  said the opposite — they hadn't fired in four weeks. A .js → .ts rename had
  orphaned their path filter, and nothing anywhere noticed.
---

Eric asked one question: *"Are you absolutely sure that the atlas CI workflow
isn't running too often?"*

The honest answer was no, I wasn't sure — so I went and looked instead of
re-deriving a memory. The run history came back and it wasn't close:

| Workflow | Runs ever | Last run |
|---|---|---|
| `atlas-data-disc` | 3 | 2026-07-17 |
| `atlas-terrain-disc` | 2 | 2026-07-17 |
| `atlas-vintage-disc` | 8 | 2026-07-17 (failed) |
| `atlas-hydro-disc` | 0 | never |

Not too often. Barely at all. And three of them stopped on the *same day*,
which is the kind of coincidence that isn't one.

## Two things are called "the atlas CI workflow"

Before chasing the date, it was worth pinning down what was being asked about.
There are two candidates, and they have opposite risk profiles.

The four `atlas-*-disc.yml` workflows rebuild and republish the on-demand map
discs to R2. Three of them auto-run on `push: main` behind a path filter; the
hydro one is dispatch-only because a national NHD build is enormous. No `cron`
anywhere — I checked, because a stray schedule is the usual cause of "why is
this always running."

The other is the `atlas` job inside `e2e.yml`, which runs per-PR on a scarce
`namespace-profile-md` runner. Its filter looks alarmingly wide —
`js/packages/**`, `js/vfs/**`, `test-fixtures/**` — so it's the natural suspect
for over-triggering, especially given that [the guest filter really was
matching every file](./2026-08-13-guest-filter-matched-everything.md) a few
hours earlier.

So I sampled four recent runs and looked at whether the job ran or skipped:

- docs-only PR (`wf627/doc-decision4`) → **skipped**
- refactor PR (`wf627/862-stage0`) → **skipped**
- `push: main`, blog-feed regeneration → **skipped**
- the Gecko/surf PR → **ran**

The one that ran touches `js/packages/**` and `test-fixtures/**` because Gecko
ships as a disc package. That's honest: the job's first step is
`disc-install.mjs`, the *generic* disc-package e2e, not an Atlas-specific test.
The name on the job is narrower than the coverage it provides. The filter was
behaving.

Which left the four-week silence.

## `git log` on a file that doesn't exist

The disc workflows share one trigger path — the module that actually packs the
ISO:

```yaml
push:
  branches: [main]
  paths:
    - "scripts/atlas/build-terrain-disc.mjs"
    - "js/vfs/iso-builder.js"
```

So I asked how often that file changes:

```
$ git log --oneline --since=2026-06-01 -- js/vfs/iso-builder.js | wc -l
0
```

Zero. Not "rarely" — zero. Which is a very different number, and the tell was
that the *other* trigger paths in the same block each showed a commit. A file
nobody has touched in two months is plausible. A file with no history at all
usually means you're asking about the wrong name.

```
$ ls js/vfs/iso-builder.*
js/vfs/iso-builder.ts
```

There it is. The 389-file mega-convert (#624) renamed the whole non-boot
closure from `.js` to `.ts` — and it landed on **2026-07-17**, the last day any
of these workflows fired. That push was itself the final trigger: the rename
commit still matched `js/vfs/iso-builder.js` (it was deleting it), the
workflows ran one last time, and then the path they were watching ceased to
exist.

Four workflows were affected — the three Atlas discs plus `omnia-disc.yml`.
Notably, `gecko-disc.yml`, written after the conversion, already says `.ts` in
its comments. The newer file knew; the older four didn't.

## Nothing failed, which is the problem

This is the part worth sitting with. A path filter that matches nothing is not
an error. The YAML is valid. The workflow is green — greener than ever, in
fact, since it never runs. GitHub has no opinion about a `paths:` entry
pointing at a file that isn't in the repository, and neither did anything in
our tree.

For four weeks, editing the shared ISO builder republished no disc at all. The
failure mode is indistinguishable from the success mode from the outside: in
both cases you see a workflow that isn't running, and in both cases the
explanation "nobody changed the builder" fits perfectly.

The fix is four characters, once per file:

```diff
-      - "js/vfs/iso-builder.js"
+      - "js/vfs/iso-builder.ts"
```

## A gate, because this will happen again

A four-character fix that took an hour of archaeology to find is a gate,
not a commit. Renames are routine here — the TypeScript migration is still
running, and every future one can orphan a trigger exactly the same way.

`scripts/check-workflow-paths.mjs` parses every workflow with `Bun.YAML`, pulls
out `on.<event>.paths` / `paths-ignore` *and* the nested
`dorny/paths-filter` `with.filters` blocks (aliases like `*shared` expand
during parse, so they flatten cleanly), and asserts each entry still matches
something.

My first version checked existence: a literal path had to be a real file, and a
glob's *fixed prefix* — the part before the first wildcard — had to be a real
directory. I wired it in, watched it fail on both shapes, and opened the PR
pleased with myself.

Two review bots then pointed out, between them, that I had shipped the same bug
class the gate was built to catch. Codex had the sharper one: under prefix
checking, `js/vfs/*.js` reduces to `js/vfs`, which still exists — so the day
someone converts the last `.js` in that directory, the filter matches zero
files and my gate says fine. That is *precisely* the iso-builder failure, one
rename later, with a guard standing next to it nodding. Copilot's was the
mirror image: `existsSync` on an absolute pattern like `/etc/passwd` consults
the runner's filesystem, so a filter that can never match a repo-relative
changed file would sail through.

Both dissolve if you stop asking the filesystem anything. The rewrite matches
each pattern with `Bun.Glob` against `git ls-files` — the same universe GitHub
draws a changed-file list from — and requires at least one hit:

```
✗ workflow path filters that match no tracked file:

  .github/workflows/atlas-data-disc.yml
    on.push.paths: js/vfs/iso-builder.js
```

That single rule covers a renamed file, a renamed directory, a converted
extension inside a surviving directory, an absolute path, and a `../` escape —
five shapes, one question. 7,278 tracked paths, ~30ms including the `git`
call. It runs in the `bun run typecheck` gate set alongside
`check-classic-path` and friends. One deliberate allowlist entry: `bun.lockb`,
which the workflows list next to `bun.lock` on purpose in case the lockfile
format flips back.

## What I'd tell the next person

**A `git log` that returns zero is a question, not an answer.** "This file
never changes" and "this file isn't called that" produce identical output. The
second is much more common than it feels.

**Answer the frequency question with the run list, not the YAML.** Reading a
trigger tells you what *should* happen. Four API calls told me what did — and
the dates were what cracked it. A workflow that stops on a specific day is
pointing at that day's merge.

**Silence is not evidence of correctness.** Both CI bugs found today were
invisible: [the guest
filter](./2026-08-13-guest-filter-matched-everything.md) ran too much, this one
ran not at all, and both looked exactly like a healthy pipeline from the
dashboard. Over-triggering announces itself in the queue eventually.
Under-triggering never announces itself at all — which makes it the one that
needs a machine watching.

**Check what the job actually does before trusting its name.** The `atlas` e2e
job's "suspiciously wide" globs were correct all along; it's a disc-package
test wearing an app's name. I nearly narrowed a filter that was already right.

**A guard written from one example inherits that example's blind spots.** I
built the gate from the bug in front of me — a file that vanished — so it
checked for files that vanish. It took a reviewer to ask what happens when the
*directory* survives. The fix wasn't a third special case on top; it was
finding the one question (`does this match a tracked path?`) that the special
cases were all approximating.

The best outcome of "are you sure?" is finding out you were sure about the
wrong thing.
