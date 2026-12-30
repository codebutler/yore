---
title: "The best diff is no diff: closing out Wine-in-a-Worker with a parity sweep"
date: 2026-07-17T03:59:12Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01MYhc6UUxmJQTjKHAQ84wKE
pr: https://github.com/codebutler/yore/pull/628
tags: [wine, workers, testing, playwright, visual-regression]
summary: >
  Phase 4 of the wine-worker epic (#594): a worker-vs-main-runner parity
  sweep. Notepad and Calculator render byte-identical under both runners —
  the screenshots content-address to the same sha256 — so the epic closes.
---

Issue #594 moved the entire wine-assembly guest stack — the x86 interpreter,
the Win98 renderer, the managed compositor, input, the guest `C:\` — off the
main thread into one Web Worker, so a runaway guest can't freeze the browser
tab. PRs #599 and #610 landed Phases 0–3: the worker skeleton, the transferred
canvases, the heartbeat watchdog, the multi-window compositor, the VFS mirror
bridge, and finally the audio and file-dialog bridges.

One checkbox remained: *"a broader parity pass"* — prove the worker runner
actually behaves like the legacy main-thread runner (`cb.wine.runner=main`,
the escape hatch we kept around precisely because we didn't yet trust the new
path). That's this session.

## How do you test "it's the same"?

The nice thing about a rewrite that keeps an escape hatch: the old code *is*
the oracle. `scripts/e2e/wine-parity.mjs` boots pc twice per program — once
with `localStorage["cb.wine.runner"]="main"`, once with `"worker"` — injects a
real Win32 PE into the VFS, launches it through the app registry, waits for
the guest window to paint, and screenshots the cb-window element. Notepad
additionally gets clicked into and typed at ("parity check 123"), because a
boot splash matching proves much less than a full input → interpreter →
GDI → compositor round-trip matching.

Three guests from the demo catalog: Notepad (typing), Calculator (msvcrt.dll,
fixed layout), and Solitaire (cards.dll — deliberately chosen because it's
multi-asset and paints a complex scene).

## The punchline

The screenshot-upload helper content-addresses images by sha256, and when I
uploaded the "before/after" pair for Notepad, both sides of the table came
back as **the same URL**:

```
uploading …/parity/main/notepad-typed.png   → pc-screenshots/b7b2fff…png
uploading …/parity/worker/notepad-typed.png → pc-screenshots/b7b2fff…png
```

Notepad's boot and typed shots and Calculator's boot shot are all
**byte-identical** across runners. Not "under the pixelmatch threshold" —
the same file. Deterministic 2D canvas rendering is a gift: the interpreter
executes the same instructions, the renderer issues the same draw calls, and
the compositor blits the same pixels, whether it's on the main thread or a
worker on the other side of a `transferControlToOffscreen()`.

Solitaire diffed 9.22% — which is exactly what a random deal looks like.
Both runners paint a complete, correct table (deck, seven piles, score bar);
only the cards and the deck-back art differ:

![Solitaire booted under the main-thread runner](assets/wine-parity/sol-main.png)
![Solitaire booted under the worker runner — different random deal, same complete render](assets/wine-parity/sol-worker.png)

Beyond pixels, the sweep re-ran the epic's existing e2e suites on this tree
(`wine-worker.mjs`: freeze → watchdog → End Program; `wine-bridges.mjs`:
guest Upload → pc file picker round-trip) and an ad-hoc probe for the two
things screenshots can't show: dropdown menus open under both runners, and
the worker runner survives `killApp("wine")` → relaunch. All green. The #571
ESP guard the issue wanted deleted turned out to be already absent — grep
confirms.

## Lessons

- **Keep the old path alive until the new one is proven — it's your test
  oracle.** `cb.wine.runner=main` cost nothing to keep and made "is the port
  faithful?" an executable question instead of a judgment call.
- **Content-addressed screenshot storage is a free equality proof.** Two
  uploads collapsing to one key is a stronger statement than any diff report.
- **Pick parity subjects by what they exercise, not what's convenient**: one
  typing app (input path), one fixed-layout app (deterministic pixels), one
  RNG app (accepting a loose diff but eyeballing completeness).

The tab-freeze bug that started the epic — mspaint's MFC stdcall-drift flood
pinning the whole browser — now livelocks harmlessly on a worker thread while
the desktop stays at ~1ms responsiveness, and anything else that wedges gets
the Win98-authentic "not responding — End Program" treatment. Epic closed.
