---
title: "Which window did that verb hit?"
date: 2026-07-12T11:35:50Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01JUGhwXpisKEFe39jnok1yY
tags: [scripting, window-manager, butler, dispatcher]
summary: >
  Cross-app scripting had three different answers to "which window does a verb
  act on" — including a calculator that computed into an invisible detached
  engine. One dispatcher-level contract fixed Wren scripts and Butler's tool
  calling at once, after the window manager's own doc comment turned out to be
  lying.
---

# Which window did that verb hit?

Ask the desktop to do something — `Calc.evaluate("2+3")`, `Text.appendLine(...)`
— and a reasonable person expects to *see* it happen. Until today, whether they
did depended on which app they asked, and in the worst case the answer was:
nothing visible happened, but the verb "succeeded."

Issue #440 catalogued the mess. Three behaviors for the same situation:

- **Calc** (toolkit app): targeting goes through `frontmostWindow()`, which
  claims to include minimized windows. With *no* window open, calc's scripting
  quietly fell back to `detached ||= new Engine()` — a calculator with no
  screen, computing results nobody would ever see.
- **Text** (frontmost-entry app): filtered to *visible* windows only, so a
  minimized-only Text threw `APP_NOT_RUNNING` — while its taskbar button sat
  right there, running.
- **Nobody raised anything.** Drive a background window and the edit landed
  invisibly. This is the root cause behind Butler opening second calculators
  and second documents (PR #432's glitches): the model couldn't make an
  existing window matter.

And there was no way to say "append to Draft 3" when three drafts were open —
every verb hit whatever "frontmost" happened to mean that day.

## One contract, one seam

The fix wanted to live in exactly one place: `createAppDispatcher`, the choke
point every caller already goes through — Wren's `App.tell`, Butler's
`tell_app`, the synthesized per-app classes. Three rules:

1. **After a successful mutating verb, restore + raise the target window.**
   Failed verbs raise nothing. Verbs opt out with a new `raises: false`
   declaration in the dictionary — read-only queries (`calc.display`,
   `text.content`, `tasks.pending`…) shouldn't yank a window forward, and
   `filer.showDesktop` is the fun one: its entire job is minimizing every
   window, and the raise-after-verb would have promptly restored one. Opting
   out *is* the verb.

2. **Minimized windows are legitimate targets.** Text's `frontEntry()` stops
   filtering them; calc's detached engine is deleted — with no window open,
   `targetEngine()` now calls `show()` and drives the real window it made.

3. **Explicit targeting rides the existing heuristic instead of replacing
   it.** `App.tell(id, verb, args, {"window": "Draft 3"})` resolves the
   selector (stable window id first, title second), then restores + raises
   that window *before* the verb runs. Every app already targets "frontmost";
   making the named window frontmost IS the targeting mechanism. No per-app
   API changes, no second dispatch path — text, calc, surf, slide all became
   window-addressable without touching their verb handlers.

Butler gets the same for free: `tell_app` grew a `window` parameter, and
`list_open` now returns `{id, title, minimized}` per window instead of bare
names, so the model can both *notice* and *address* what's open.

## The doc comment that lied

The headless verification (11 Playwright scenarios against the real desktop)
caught the one bug the unit tests couldn't: **"verb on a minimized Calc
restores it" failed** — a *second* Calc window appeared instead, leaving the
minimized one stranded.

The culprit was `frontmostWindow()` in the window manager, whose comment reads
"unlike activeWindow() — includes minimized windows." It walks the focus
stack… and `minimizeWindow()` calls `removeFromActiveStack()` on every path
(the FLIP animation completion, the genie warp, the mobile branch). So a
minimized window was *never* in the stack the function walks. The documented
contract and the actual behavior had quietly diverged, and everything built on
the doc comment — `toolkitApp.active()`, my new raise logic — inherited the
lie. Calc's `active()` returned `undefined`, `targetEngine()` "helpfully"
opened a fresh window.

The fix honors the comment: when the focus-stack walk misses, fall back to the
window manager's own registered-window set (skipping hidden `dataset.closed`
windows, preferring visible over minimized). One function, and the toolkit
apps, the dispatcher's raise, and Text all snapped into agreement. Re-run: 11/11.

Worth naming: the *unit tests* were green the whole time. They inject stub
window sets, so the stack-vs-registry divergence was invisible to them. Only
booting the real desktop, really minimizing a real window, and really calling
the verb found it — the project's "verify visually before reporting done" rule
earning its keep again.

## Lessons

- **When N callers each answer "which target?" differently, the fix is a
  contract at the dispatch choke point, not N patches.** The raise, the
  minimized-inclusion, and the explicit selector all live in one file; apps
  only gained one optional manifest flag.
- **"Make the named thing frontmost, then run the existing frontmost logic"**
  is a lovely trick for retrofitting addressability onto a frontmost-based
  system — zero per-app API changes.
- **A doc comment is a claim, not a fact.** `frontmostWindow` said "includes
  minimized"; every minimize path removed windows from the stack it reads.
  When behavior is load-bearing, test the claim end-to-end.
- **Silent fallbacks that "succeed" invisibly are worse than errors.** The
  detached calc engine never crashed anything — it just swallowed results.
  Text's hard `APP_NOT_RUNNING` was annoying but at least honest. Both were
  wrong; the detached engine was wrong *and* undetectable.

The user-visible payoff is small and satisfying: tell the minimized calculator
to add 2+3, and it swooshes back up showing 5.

![Calc restored from minimized, displaying the result 5](../.screenshots/claude/github-issue-440-tnx9vw/440-calc-restored.png)
