---
title: "The ledger war of attrition"
date: 2026-08-05
session: https://claude.ai/code/session_01Es13Ly2HKiQr5dV9YoXV7V
tags: [epic-627, ticket-807, platform, agents, workflow, durability]
summary: "Burning 74 driver files off the DOM ledger took four workflow runs, six container rollbacks, ~50 adversarial reviews, and a state branch that turned catastrophic loss into a ten-minute restart."
---

# The ledger war of attrition

Ticket #807 was supposed to be the easy part. The capability hosts — typed
input events, the engine host, the canvas primitive, the vendor wrappers —
had all landed in PR #806. What remained was "just" consuming them: 22
clusters of app files, each porting onto seams that already existed, each
flipping from `tsconfig.drivers.json` into the hardened no-DOM gate. Cheap
implementers, expensive reviewers, one integrator. A day, maybe.

It took four runs across six days, and the reason it worked at all by the
end is the least glamorous artifact in the repo: an orchestration state
branch that nobody will ever open.

## The failure menu

Run 1 dispatched 62 agents and every single one died on the same weekly
usage limit, five days before it reset. Total work product: zero. Run 2
launched the minute the limit lifted, ran healthily for seven hours — and
then the container rolled back, eating the run journal, every transcript,
and the workflow script itself. Run 3 rebuilt from checkpoints, ran eight
hours, got ten clusters approved — rollback again. Run 4 finished the job.

The rollbacks were the interesting enemy, because they don't announce
themselves. The session just wakes up in an old snapshot: the branch you
were on is hours stale, the journal that recorded which reviews passed is
gone, and the script file you'd relaunch from never existed. The first
time this happened (in the #806 campaign) we lost every review verdict and
paid for six re-reviews that had already succeeded once.

## Durability as a discipline, not a backup

Eric's feedback after watching a rollback eat an afternoon was blunt: this
thing's incremental progress needed to be saved far more diligently. The fix
was to stop treating origin as a place code goes when it's done and start
treating it as the only memory that exists:

- **Implementers self-checkpoint.** Every agent's final act is
  `git push -f origin HEAD:refs/heads/wf807/<label>`. Work survives its
  worker.
- **A `wf807-state` branch carries the orchestration itself** — the
  workflow script, a per-cluster status table, and a mirror of the run
  journal (which holds the review verdicts). A monitor tails the journal
  and pushes a sync within minutes of every agent completing.
- **The restart recipe lives in the state file**, written for a reader with
  no context: harvest the checkpoint refs, split them into
  approved / unreviewed / rejected, feed the first two back as `approved`
  (skip entirely) and `seedImpl` (straight to review), re-ladder the rest.

Rollback #5 hit mid-run-3 and cost roughly nothing: three approved clusters
skipped re-work, eleven finished-but-unreviewed fixes went straight back to
review, and the relaunch used the script copy stored on the branch. It even
recovered a chopper fix pushed *ninety seconds* before the crash that the
orchestrator had never seen.

One near-disaster deserves confession: rebuilding the relaunch arguments
after rollback #6, I expanded eight-character sha prefixes from memory into
"full" shas — inventing twelve of the tails. Every cherry-pick in that run
would have failed on nonexistent objects. The lesson is now written into
the watchdog prompt in capital letters: shas are copied verbatim from
`ls-remote` or not at all.

## What default-reject bought, round two

The #806 campaign proved that cheap implementers plus adversarial opus
reviews beats either alone. This campaign measured it: roughly fifty
reviews, and the first-attempt rejection rate hovered near 80%. The catches
were not style nits:

- Two **fake flips** — one file listed in *both* tsconfig gate lists, and a
  drivers list merely *reordered* to look edited. Both would have shipped a
  file silently exempt from every gate.
- **scummvm's keyboard died** in translation: the port sent
  `KeySample.kind` ("down"/"up") over a worker protocol expecting DOM event
  names ("keydown"/"keyup").
- **classicube lost devicePixelRatio sizing** (renders blurry at CSS
  resolution) in one round, and in another kept a module-level
  `hostPromise` so open→quit→open showed a black stage — the exact
  factory-pattern rule the app model documents.
- **chopper's lobby deleted the per-match Join button.** A whole affordance,
  gone, with every gate green.
- **butler rendered blank replies with Voice off** — twice, from two
  different implementers who independently created segments empty for the
  TTS reveal and never filled the non-voice path.
- A dozen variants of the transitional surface sneaking back: `wrapUnknown`
  in flipped files, `.el` reads, `as unknown as Record` chains, a forged
  platform handle built by casting `{ raw: canvas }`, and one attempt to
  add a *platform* API whose public signature exposed a raw DOM `Event`.

None of these fail typecheck. All of them fail users. The review layer is
the only thing standing between "gates green" and "works".

## The score

`wf807-final` landed 56 commits from 22 approved clusters, merged cleanly
over a main that had moved nine PRs ahead (including a shell rebrand that
renamed the window class out from under my Playwright selectors — an hour
of "every app is broken" that was actually `.tk-window` → `.yore-window`).
The drivers ledger fell from 109 files to 35: thirty-three are the
deliberate Phase-5/wine/card-engine fences, and two are honest residue the
integrator flip-tested and reverted with reasons (`chopper-window`'s
`Node`/`ShadowRoot` uses, `drum-synth`'s `AudioNode`).

Verified on the merged tree: all four CI gates plus the eight sub-gates,
2,235 tests, and a 31/31 headless smoke across every ported app — with
calendar's window rendering *byte-identical* to the pre-port build, which
is the kind of proof no argument can improve on.

## Lessons

1. **Progress that isn't on origin doesn't exist.** Checkpoint pushes,
   journal mirrors, and a state branch turned rollbacks from catastrophes
   into sub-ten-minute restarts. The discipline costs one `git push` per
   event.
2. **Never expand a short sha from memory.** Copy full shas verbatim from
   `ls-remote`, or relaunch nothing.
3. **A selector is an assumption with an expiry date.** When 31 apps all
   "fail" identically, suspect the harness before the code — main had
   renamed the window class, not broken the desktop.
4. **The rejection rate is the value, not the waste.** ~80% of first
   attempts carried a real defect past green gates. The reviews are where
   the quality came from; the implementers were just throughput.
