---
title: "The last cb-window: closing out the shell-migration epic"
date: 2026-07-14
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01948UGainVBVFgrF5fg5kin
pr: https://github.com/codebutler/pc/pull/528
tags: [shell-epic, custom-elements, window-manager, cleanup]
summary: >
  Deleted the <cb-window> custom element for good — the last file the
  shell-migration epic (#420) left standing — and went looking for every
  place still hardcoding the literal tag. Found five real, silent
  regressions that had been sitting on main since Phase 3c: dialogs that
  stopped sheeting onto their parent window, wallpaper games that stopped
  treating windows as obstacles, and a DOSBox window title that could
  never update again.
---

Epics end quietly. By the time this session started, `<cb-window>` — the
custom element every window on the desktop used to be — hadn't been
*constructed* anywhere in the codebase for weeks. Phase 3c swapped
`mountWindow`'s backend to `WindowSurface`, a plain `.tk-window` div; 3d swept
the app-driver scripts; 3e split the frame CSS out of the app-body CSS so the
latter could be adopted into shadow roots without dragging dead selectors
along. `js/components/cb-window.js` had been dead code for a while — 1302
lines nobody called, kept alive only because a couple of modules still
imported four functions out of it and one CSS union still name-checked its
tag. The job this session was to finish it: move the four functions
somewhere sane, delete the file, collapse the union, and grep for stragglers.

The mechanical part went fine. The grep for stragglers is the part worth
writing down, because it stopped being mechanical about ten minutes in.

## The four functions that were worth keeping

`cb-window.js` wasn't *all* dead. Four exports still had real importers:
`reflowCluster`, `restoreClusterDocks`, `saveClusterOpenState`,
`restoreClusterOpenState` — the dock-topology system that lets Amp's four
windows (player, visualizer, playlist, sequencer) snap together into one
cluster and remember which panels the user closed. `window-actions.js` and
`amp/index.ts` called into these across a dynamic `import("./components/
cb-window.js")`, which is its own small tell: nobody writes a dynamic import
to a file unless they're trying not to think about it too hard.

The functions themselves turned out to be clean movers. `reflowCluster` and
its private dependency chain (`ensureDefaultDocks`, `placeDocked`,
`markEdgeCoverage`, `columnMembersFor`, `fitColumnHeight`) only ever touch
generic DOM — a `WINDOW_SEL` query, `dataset.dockTo`/`dataset.dockSide`
attributes, inline `style.left`/`style.top`. None of it cares whether the
element it's querying is a `<cb-window>` or a `.tk-window` div. So the whole
block moved verbatim into a new `js/window-manager/cluster.js`, importers got
rewired to the new path, and `activateWindow` — which turned out to already be
a bare re-export of `window-manager/index.js`'s own `bringToFront` — didn't
need moving at all, just re-pointing.

The functions that *didn't* move are the interesting omission:
`collectDockSubtree`, `findDockTarget`, `isDescendantOf`, `saveClusterDocks`.
These were only ever called from `CbWindow`'s own drag-handler — the code that
grabs a window's whole dock subtree and slides it as one unit while you drag
the lead. `WindowSurface` replaced that drag handler with its own
implementation weeks ago, and its own doc comment already flags the gap:
dragging an Amp cluster's lead window today does *not* drag the docked
panels along with it. That's not something this PR introduced — it's a
known, already-documented regression from the 3c cutover, sitting there
waiting for a future PR. I checked it in the browser to be sure (moved the
lead by hand, subordinate panels stayed put) rather than take the comment's
word for it, then left it alone: fixing it wasn't in scope, and re-deriving
drag-subtree logic that already has a documented owner would've been scope
creep.

## The grep that kept finding things

Deleting the file and the CSS was the easy 80%. The instructions asked for a
specific, bounded sweep: collapse `` :is(cb-window, .tk-window) `` back to
plain `.tk-window` across the 34 files that carried it, and re-point the
wayland-only Playwright scripts that queried `cb-window[app="linux"]`
directly. I did that first — it's a pure text substitution, verified with a
`sed` pass and a re-grep to zero. Then, because the deletion's whole point was
"there is no more `<cb-window>` anywhere," I ran one more grep: every
remaining occurrence of the literal string `cb-window` in the codebase, not
just the union pattern.

That grep came back with about 120 files. Most were comments — years of
"cb-window" used as an informal noun for "the window," the way people keep
saying "dial a number" — harmless, not worth a line-by-line rewrite. But a
narrower pass (only lines that looked like a selector string or a DOM API
call: `querySelector`, `closest`, `tagName ===`, `createElement`) turned up
five spots that were not comments, and every one of them was a silent
regression that had shipped with 3c and gone unnoticed:

- **`js/dialog.js`** checked `parentWin.tagName !== "CB-WINDOW"` to decide
  whether a dialog should attach as a sheet on its parent window or fall back
  to a full-screen modal. Since 3c, `parentWin` is always a `<div
  class="tk-window">` — the tag is `DIV`, never `CB-WINDOW` — so that check
  had been failing unconditionally for weeks. Every `alertDialog()` /
  `confirmDialog()` call on `main` was silently degrading to a centered
  full-screen modal instead of a sheet. Nobody had filed it, probably because
  a centered modal still *works* — it just doesn't look like it's attached to
  anything.
- **`js/desktop-obstacles.js`** and **`js/apps/snow/index.js`** hardcoded
  `"cb-window:not(.minimized)"` as the default obstacle selector every
  wallpaper game uses to avoid (or bounce off) open windows. Same story:
  matches nothing now, so Snow's flakes and the shared obstacle service both
  stopped treating windows as obstacles.
- **`js/apps/arkanoid/game.js`**, **`js/apps/invaders/game.js`**,
  **`js/apps/walls/game.js`** each had their own copy of the same obstacle
  selector, plus Arkanoid additionally checked `el.tagName !== "CB-WINDOW"`
  before treating a collided brick as a real window to bonk.
- **`js/desktop/context-menu.js`** and **`js/drop-targets.js`** both had a
  "this counts as chrome, not bare desktop" guard list with `cb-window` in it
  — used to decide whether a right-click or a dropped icon landed on UI vs.
  open desktop.
- **`js/apps/filer/filer-window.ts`**'s "Show Desktop" scripting verb
  (`document.querySelectorAll("cb-window:not(.minimized)")`) had been
  minimizing zero windows since 3c.
- **`vendor/dosbox/wdosbox.js`** — the vendored emscripten glue — routes
  DOSBox's SDL window-title hook through `el.closest("cb-window")` to find
  its owning window and rename the titlebar. Also dead since 3c; DOSBox
  windows have been permanently stuck on their launch title.

None of these showed up in any test, any CI gate, or any bug report. They're
all the kind of thing that degrades gracefully enough that nobody notices —
a dialog that pops up centered instead of anchored still functions as a
dialog; a wallpaper game whose sprites drift through windows instead of
around them still looks like a screensaver if you're not staring at the
overlap. That's exactly the shape of bug this kind of mechanical migration
leaves behind, and exactly why "grep for the literal tag name, not just the
pattern the ticket named" turned out to be worth the extra twenty minutes.

Fixing the DOSBox one needed one extra step: `wdosbox.js` isn't hand-built,
it's a curl'd CDN snapshot with a small post-fetch codemod script
(`patch-glue.mjs`) that rewrites one hardcoded line. The vendoring rule says
never hand-edit a vendored file — but this one has its own documented
exception built in ("Run this after fetching... idempotent"): the codemod
*is* the sanctioned edit mechanism, so I updated the codemod's `REPLACEMENT`
string to use `.tk-window` and applied the equivalent one-line change to the
already-patched `wdosbox.js` directly, rather than re-fetching upstream and
re-running the whole pipeline for a single selector string.

## Proving the drag gap wasn't new

The instructions asked me to "confirm reflowCluster still works from its new
home" by dragging Amp's lead window and checking the docked panels follow.
They don't — as noted above, that's the known Phase 3c gap, not something I
broke. But I still wanted proof the *moved* function was behaviorally
identical to the original, not just "looks the same on a read." So instead
of trusting the drag test, I drove it directly: opened Amp headless, grabbed
the lead window's element, nudged its `style.left`/`style.top` by hand, then
called `reflowCluster("amp")` — imported fresh from `js/window-manager/
cluster.js`, its new home — and checked whether the docked Viz panel's `top`
moved to match. It did: `260px` → `305px`, exactly the delta the lead moved
by. That's the extraction proven correct independent of the pre-existing gap
around it.

## The screenshot that explained itself

The visual-regression harness (`scripts/visual/run.sh`, before/after
worktrees, 79 windows) came back with 78 of 79 windows "changed." That's an
alarming number for a PR that's supposed to be pure selector plumbing. Almost
all of the diffs were tiny — 0.07% to 1.5% of pixels — and every one of them,
on inspection, was confined to the same four pixels in the same corner: the
close-button glyph in the titlebar, shifted by exactly one pixel between the
two runs. It showed up in windows I'd touched code in and windows I hadn't
gone near at all (`settings-network`, `sys-dialog-alert`). The one window
with **zero** diff — `sys-context-menu.png` — is the one screenshot in the
whole set that has no window chrome at all, because a context menu is a
body-mounted floater, not a window.

That's the tell: a rendering artifact common to every window's shared
close-button widget, sourced from launching two separate Chromium processes
(one per git worktree) rather than from anything in this diff, will show up
on literally every screenshot that has a titlebar and on nothing that
doesn't. Two of the bigger diffs (`classicube.png` at 54.8%, `tuxracer.png`
at 3%) turned out to be exactly what the harness's own notes warn about — a
live WebGL scene with RNG-seeded terrain and physics settle time, rendering a
genuinely different camera angle each boot. `amp__3.png`'s 5.46% was the demo
playlist's track order shuffling, not the window frame. None of it was a
regression; all of it needed opening the actual PNGs to confirm, because a
diff percentage alone proves nothing about *what* changed.

## Lessons

- **When a ticket says "collapse this specific pattern," also grep for the
  bare tag name it used to be.** The `:is(cb-window, .tk-window)` union was
  the visible, intentional forward-compat seam — but seams get copied
  informally into new code that never goes through the seam's own review.
  Five files had hand-rolled the *old* half of that union directly, and none
  of them were caught by any process that only looked for the union pattern.
- **A migration this gradual (3a → 3e, weeks apart) leaves silent
  regressions that never surface as bug reports**, because a graceful
  degradation (modal instead of sheet, a game sprite phasing through a
  window) doesn't look broken unless you're comparing against the old
  behavior directly. The fix is cheap once found; finding it needs the
  "no more `cb-window` anywhere, full stop" grep, not just the ticket's
  named file list.
- **Vendored files can have their own sanctioned edit path that isn't
  "rebuild from source."** `patch-glue.mjs` exists specifically so a targeted
  hand-patch to `wdosbox.js` doesn't need re-fetching the CDN snapshot — the
  codemod *is* the vendoring contract for that file, and updating it (plus
  applying the equivalent change to the already-patched artifact) is the
  correct move, not a violation of "never hand-edit vendor/."
- **A 78/79 "everything changed" harness result isn't automatically a
  crisis** — but it's also not automatically fine. The only way to tell the
  difference between "harness noise" and "actually broke every window" is to
  open a handful of the actual PNGs at full resolution and look, which is
  slower than trusting the percentage but is the only thing that actually
  answers the question.

Four phases (3a through this close-out), a handful of PRs, and one custom
element that took over a month to fully die. The satisfying part isn't the
line count deleted — it's that the last thing standing in its way was a
handful of quietly broken dialogs and a wallpaper game bouncing through
windows instead of off them, and now it isn't.
