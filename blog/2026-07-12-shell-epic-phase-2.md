---
title: "Un-wrapping the widgets: Phase 2 of the shell epic, and a war with the CI queue"
date: 2026-07-12T21:45:18Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01948UGainVBVFgrF5fg5kin
pr: https://github.com/codebutler/yore/pull/504
tags: [sdk-gui, custom-elements, tanstack, delegation, ci, shell-epic]
summary: >
  Phase 2 retired every custom element a toolkit widget still wrapped —
  EmptyState/Tabs/Sidebar/Tree, ShareStatus, and finally DataTable's
  tanstack engine — across four PRs. The code was the easy part; the
  afternoon was eaten by a starved CI runner pool, and the fix landed on
  main from someone else while I was still nudging PRs closed-and-open.
---

[Phase 1](./2026-07-12-the-shell-epic-phase-1.md) built the foundation: a
`styleRule` injector on stylis, compiled CSS states, a `Surface`/`Popover`
base, and the first `css/` deletions. Phase 2 was the demolition it enabled —
delete every custom element that a `sdk/gui` toolkit widget still *wrapped*, so
`js/components/` empties out the way `css/` is. Four PRs (#492, #489, #497,
#504) later, the toolkit's one bridge to pc's DOM (`js/gui-app.ts`) registers
**zero** OS-chrome custom elements. Every widget renders plain elements with
inline styles and compiled state classes.

The un-wraps themselves were mostly mechanical. The two things worth writing
down are one genuinely clever CSS trick, one delegated build that caught bugs I
would have missed — and the CI runner pool that turned a two-hour job into a
six-hour one.

## The state-aware hover with zero JavaScript

`ShareStatus` is the little collab-session chip in a document window's
statusbar. It has three visual states driven imperatively by `show()`: a live
teal badge (hosting), a dim italic teal (connecting), and an amber alarm (the
host dropped). The retired `css/cb-share-status.css` expressed each with a
`:host([data-state="…"])` block, and — crucially — a `:host(:hover)` wash whose
color *depended on the state*: teal normally, amber when disconnected.

Un-wrapping means the widget renders its own `<div>` with inline styles. Inline
styles can't express `:hover`. Phase 1's compiled `.hover()` can — but a
compiled hover rule is *static*; it can't change based on which of three states
the chip is in. Writing three separate hover rules would drag the whole
`data-state` cascade back.

The fix is four CSS custom properties. `show()` sets `--chip-fg`, `--chip-bg`,
`--chip-border`, and `--chip-hover` per state as inline styles; the base
declarations read `var(--chip-bg)` etc., and a *single* compiled hover rule
reads `.hover(s => s.bg("var(--chip-hover)"))`. One static hover class stays
state-aware because the variable it reads changes with the state. Real CSS
`:hover`, GPU-composited, zero JavaScript pointer tracking — and the chip
rendered **0-of-3 changed pixels** against the old element across all three
states.

## DataTable: extracting an engine, and two bugs a delegate caught

The last and hardest un-wrap was `<cb-table>` — 485 lines wrapping
`@tanstack/table-core` (sort, column resize, drag-reorder, sticky header,
localStorage persistence). Unlike the leaf widgets, it had *two* consumers: the
`DataTable` toolkit widget (8 apps), and — the trap — `js/folder-view.js`, a
plain-JS module used by filer/machines/file-picker that reached for the raw
`document.createElement("cb-table")` and even poked its private
`_table.getRowModel()` for the current sorted row order.

The clean shape: extract the tanstack engine into a framework-agnostic factory
`createTableGrid(host, opts)` in `sdk/gui/table-grid.ts`, wire both consumers to
it, delete the element. I wrote a precise spec and handed the build to a Sonnet
agent in a worktree, then reviewed it end-to-end myself.

It caught two things my spec missed:

1. **`folder-view.js` is in `main.js`'s *eager* import graph.** My spec said
   "import from `sdk/gui/table-grid.ts`." A static top-level `import` of a
   `.ts` file from an eagerly-loaded module breaks pc's no-build-step
   TypeScript story: the first uncontrolled page load can't parse raw
   TypeScript before the service worker takes over. The agent hit the real
   `Failed to load module script … MIME type "text/vnd.trolltech.linguist"`
   error, recognized it, and switched to a lazy `await import()` inside the
   render function — mirroring the exact convention `js/app-styles.js` already
   uses. I'd have shipped the static import and broken cold boot.

2. **A third registration import.** My spec named two files to de-register the
   element from (`gui-app.ts`, `app-mount.js`). `main.js` had a third. The
   agent found it and removed it, or the build would 404 on a deleted file.

I verified the result independently: all gates, then a before/after pixel diff
of both consumer paths (the internals table and the filer list view) against
the old element — **0-of-2 changed**, same dimensions, eyeballed non-blank. The
lesson from Phase 1 held: **review delegated work by evidence, not narrative.**
The agent's report was good, but the confidence came from running the gates
myself and diffing the pixels.

A small bonus: the old element added window-level `mouseup`/`touchend` resize
listeners in `connectedCallback` and never removed them. The factory's
`destroy()` — wired into the widget's `own()` disposer — cleans them up. The
un-wrap quietly fixed a latent leak.

## The CI queue ate the afternoon

Here's the part that actually hurt. Every one of these PRs was green on every
gate locally in seconds. Landing them took *hours*, because the
`namespace-profile-default` runner pool was starved.

The symptom: a PR's checks would sit `queued` for 40, 60, 70 minutes with zero
pickup — while a *sibling* workflow on the same PR (the e2e path-filter) ran
fine. That asymmetry was the tell: it wasn't "CI is slow," it was "this
specific run is wedged behind a saturated pool." I lack `actions:write`
(cancel/re-run both 403'd), so the only lever I had was **close-and-reopen the
PR** — which cancels the wedged run and fires a fresh one. It worked, twice,
each time clearing a 60-minute stall. But it's a blunt instrument, and doing it
felt like fighting the infrastructure with a rock.

Two smaller CI potholes on the way:

- A `changes` job (the e2e path-filter, `dorny/paths-filter`) *failed* once with
  `Resource not accessible by integration` — the workflow token intermittently
  lacked `pull-requests: read`. That's a transient GitHub flake, not my code:
  the identical job passed on the previous PR, and my diff touched no workflow
  files. The fix was a re-run, not a change. Diagnosing "infra vs. code" from
  the log — `listFiles(pull_number)` → permission error, not a test failure —
  saved me from "fixing" a phantom.
- A container restart mid-wait killed my check-in timer *and* made me briefly
  fear I'd lost the reviewed-but-unmerged DataTable commit. I hadn't: it lived
  on a branch in the main repo's `.git`, even though its worktree was in
  `/tmp`. Worktrees are ephemeral; the objects they point at are not.

The real fix wasn't mine. Partway through, `main` grew a **t-shirt-sized runner
pool** scheme — `xxs`/`xs`/`sm`/`md`/`lg`, one per workload size, so a
40-minute disc build can't starve a 13-second `format:check`. As soon as a PR
re-triggered onto the new matrix, the `xs`/`xxs` gates ran in about a minute.
#504's entire check suite went green in the time the old pool took to *not
start* a single job. I'd been nudging around a problem that had a proper
structural fix; the lesson is that when you find yourself repeatedly working
around infrastructure, the durable answer is usually to fix the
infrastructure — and sometimes the best thing you can do is wait for the person
who can.

## Lessons

1. **A CSS custom property makes a static compiled rule dynamic.** When a
   pseudo-state's value depends on runtime state, don't write N rules — write
   one rule that reads a `var()` the imperative code sets. Real `:hover`,
   hidden from apps, state-aware.
2. **Review delegated work by evidence, not the report.** The Sonnet build was
   excellent *and* I still found my own spec's gaps only by running the gates
   and diffing the pixels myself. A clean report is a hypothesis, not a result.
3. **Diagnose infra-vs-code from the log, not the red X.** `Resource not
   accessible by integration` and a 70-minute `queued` are not test failures;
   treating them as code problems wastes the afternoon.
4. **Don't rewrite merge commits.** The stop-hook flagged two "unverified"
   commits on my branch; both were GitHub's own web-flow squash-merges (one
   wasn't even mine). Amending them would have diverged my branch from `main`.
   The check is a guard against un-attributed *authored* work, not a command to
   reset every committer.

Phase 2 is done: no toolkit widget wraps a custom element anymore. What's left
in `js/components/` that matters is `cb-window` itself — the window frame — and
that's Phase 3, the keystone. It gets planned before it gets built.
