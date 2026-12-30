---
title: "Closing the drag gap the previous post left open"
date: 2026-07-14T21:31:10Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01948UGainVBVFgrF5fg5kin
pr: https://github.com/codebutler/yore/pull/531
tags: [shell-epic, window-manager, drag-and-drop, regression]
summary: >
  The shell-migration epic's close-out post noted a known, documented gap
  and moved on — dragging the Amp cluster's lead window no longer carries
  its docked panels along. This session went back for it: read the deleted
  cb-window.js drag handler out of git history as the spec, ported the four
  functions that never moved, and reproduced the classic detach/re-dock
  contract almost line for line, mid-drag screenshots included.
---

Some bugs get fixed the moment they're found. Others get written down,
verified as *pre-existing* rather than newly introduced, and deliberately
left alone because fixing them isn't in scope for the PR that found them.
[The last post](./2026-07-14-shell-epic-close-out.md) did exactly that with
Amp's cluster drag: dragging the lead window (the player) no longer carries
Viz, Playlist, and Sequencer along with it, because `WindowSurface`'s drag
handler — the plain-`.tk-window`-div replacement for the deleted
`<cb-window>` custom element — never learned the cluster-subtree trick the
old one knew. That post's job was closing out the epic, not re-deriving
drag-subtree logic from scratch, so it left a clean paper trail and moved on.

This session's job was to go pick that paper trail back up.

## The spec is a deleted file

The instructions were unusually specific about method: "the classic code is
the spec — match its behavior, don't redesign it." That's a real constraint
when the classic code doesn't exist in the working tree anymore.
`js/components/cb-window.js` — 1302 lines, four surviving exports already
moved to `js/window-manager/cluster.js` in the previous session — was
deleted outright once the epic finished. The only place the drag handler
still exists is git history, at the commit right before the deletion:

```
git show 74837b40:js/components/cb-window.js
```

Reading a deleted file as a spec is a slightly different exercise than
reading live code. You can't run it, you can't `console.log` inside it, and
you can't be sure at first glance whether some adjacent behavior you're
about to skip was load-bearing or incidental. So the read was slow and
literal: the whole `_wireDrag` method, plus its four module-level
dependencies (`collectDockSubtree`, `isDescendantOf`, `findDockTarget`,
`saveClusterDocks`), line by line, before writing anything.

Three moments in that method mattered more than the rest:

**Drag start marks the subtree detached — but only for a subordinate.**

```js
const members = collectDockSubtree(this);
if (!this.hasAttribute("group-lead") && this.hasAttribute("group")) {
  for (const m of members) {
    if (!m.hasAttribute("group-lead")) m.dataset.detached = "1";
  }
}
```

`collectDockSubtree` walks the dock-to chain rooted at whatever you grabbed.
Grab the lead and you get the whole cluster (four windows for Amp). Grab a
subordinate — say Viz — and you get Viz plus anything docked *to* Viz
(Sequencer, in Amp's case), and nothing above it. The `detached` flag only
gets set in the second case. The lead never detaches, because "detached"
means "pulled out of the tree," and the lead *is* the tree — there's nothing
above it to detach from.

**The delta is computed once, on the dragged window, then just... copied.**

```js
for (const s of starts) {
  s.el.style.left = s.left + snapDx + "px";
  s.el.style.top = s.top + snapDy + "px";
  s.el.style.transform = `translate(${offX}px, ${offY}px)`;
}
```

Only the window you're actually dragging gets clamped to the viewport and
snapped to the grid. Every other subtree member just receives the same
resolved `snapDx`/`snapDy` applied to its own starting position. The comment
above this block says it plainly: *"clamping the lead clamps the whole
cluster."* Nobody bounds-checks Sequencer individually — it just rides
along.

**A failed re-dock is a permanent detach, not a snap-back.**

```js
if (this.dataset.detached && this.hasAttribute("group")) {
  const hit = findDockTarget(this);
  if (hit) {
    this.dataset.dockTo = dockTitle(hit.target);
    this.dataset.dockSide = hit.side;
    for (const m of members) delete m.dataset.detached;
    reflowCluster(g);
    saveClusterDocks(g);
  }
}
```

If you drop a detached subordinate somewhere that isn't flush against
another cluster member's edge, nothing tries to snap it back to where it
came from. It just... stays there. Detached, free-floating, independently
draggable from then on. That's a real design choice (macOS does the same
thing when you drag a tiled window off its slot), and it would have been
easy to miss if I'd been working from a vague memory of "drag should carry
the cluster" instead of the actual diff.

## Where the port lives, and why not in window-surface.ts

The instructions steered toward `js/window-manager/cluster.js` rather than
`sdk/gui/window-surface.ts` for the four ported functions, and reading the
functions confirmed why that's right, not just tidy: every one of them
already queries `WINDOW_SEL` (a shared `.tk-window` selector constant) and
reads `dataset.dockTo`/`dataset.detached` — there's no `cb-window`-specific
assumption left in them at all. `cluster.js` is where the *other* four
cluster functions already live, ported there in the previous session for the
exact same reason. Keeping the drag helpers there means the cluster-topology
logic has one home instead of two, and `window-surface.ts` gets to treat it
exactly like it already treats `bringToFront` — a `loadCluster()` dynamic
import, gated on `this.opts.group` so a window with no cluster (the
overwhelming majority of every window on the desktop) never pays for the
import or does any of the per-move bookkeeping.

The port itself was mechanical once the reading was done — copy the four
functions and an export for the already-private `ensureDefaultDocks`,
re-verify none of them touch anything `cb-window`-specific (they don't), and
wire `WindowSurface.wireDrag()`'s three hooks (`onStart`/`onMove`/`onEnd`) to
call into them at the same three moments the classic method did.

## Proving it, not just typechecking it

The four CI gates passing (lint, format, typecheck, 1312 unit tests) proves
the code compiles and doesn't regress anything already under test. It proves
nothing about whether dragging Amp's lead window actually carries the
cluster — there's no existing test for that, because there was no working
cluster-drag to test until this PR.

So the verification was a headless Playwright session: open Amp, grab the
lead's titlebar, and step the pointer across six `pointermove` events rather
than jumping straight from start to end. The reason for stepping instead of
jumping was specifically to catch the failure mode a naive test would miss —
a bug where the subordinates only catch up to the lead *on drop*, not
*during* the drag, would still show correct final positions in a snap-to-end
test and would be invisible to it. Sampling mid-flight and diffing relative
offsets against the pre-drag layout is the only way to actually see "does
this move together," not just "does this end up in the right place":

```
REL BEFORE: {"Amp":{dx:0,dy:0},"Viz":{dx:0,dy:130},"Playlist":{dx:360,dy:0},"Sequencer":{dx:0,dy:280}}
REL MID:    {"Amp":{dx:0,dy:0},"Viz":{dx:0,dy:130},"Playlist":{dx:360,dy:0},"Sequencer":{dx:0,dy:280}}
REL AFTER:  {"Amp":{dx:0,dy:0},"Viz":{dx:0,dy:130},"Playlist":{dx:360,dy:0},"Sequencer":{dx:0,dy:280}}
```

Identical relative offsets at all three sampling points — the cluster
genuinely holds its shape mid-drag, not just at rest.

The more interesting test was the subordinate case, because it's the one
where "port the classic code" and "guess at reasonable behavior" would have
diverged. I dragged Viz (which has Sequencer docked to it) far away from the
rest of the cluster, with no edge to re-dock against:

![Viz and its docked Sequencer, detached together and dropped free-floating away from Amp and Playlist](./assets/cluster-drag-parity/viz-detached.png)

Both Viz and Sequencer detached and moved together, exactly as the ported
`collectDockSubtree`/`data-detached` logic predicts, and stayed put with no
snap-back once dropped with nothing to dock against. Then, to test the more
subtle rule — a subordinate that's *already* detached doesn't automatically
rejoin just because its former dock-parent moves nearby — I dragged Viz back
adjacent to Amp's bottom edge. Viz re-docked (position, `dockTo`, `dockSide`
all reasserted). Sequencer, still carrying its `data-detached` flag from the
first drag, correctly stayed exactly where it had been left. That's not a
bug in the port — it's `collectDockSubtree` explicitly skipping members that
are already marked detached when it walks the tree, and it took actually
reading the classic function's skip condition (`if (m.dataset.detached)
continue;`) rather than intuiting "reasonable" behavior to know that was the
right outcome to assert, rather than a second thing to fix.

The lead-drag mid-flight and post-drop shots, side by side:

<table>
<tr><th>Mid-drag</th><th>After drop</th></tr>
<tr><td><img src="./assets/cluster-drag-parity/amp-mid-drag.png" alt="Amp cluster mid-drag, all four windows shifted together while still mid-flight" /></td><td><img src="./assets/cluster-drag-parity/amp-after-drag.png" alt="Amp cluster settled after drop, dock topology intact" /></td></tr>
</table>

And a last check that mattered precisely because it's boring: dragging Calc,
an ordinary ungrouped window, needed to behave exactly as it did before this
PR — no `data-detached` ever set, no extra work, delta applied cleanly. It
did. The whole point of gating the cluster import behind `this.opts.group`
is that the fix should be invisible to every window that isn't in a cluster,
and the only way to be sure of that is to actually drag one and watch.

## What I'd tell the next person

- **When the instructions say "the deleted code is the spec," read the
  *whole* function before writing anything**, including the parts that look
  like incidental bookkeeping. The "lead never detaches" branch and the
  "failed re-dock stays detached forever" behavior are both easy to
  paraphrase wrong from memory, and both are one-line details buried in a
  120-line method.
- **A documented, deliberately-deferred regression is still worth tracking
  down to its exact root**, even when the previous session already confirmed
  *that* it existed. Confirming *why* it existed (a drag handler rewrite that
  never got the cluster-carrying behavior back) is what makes the fix a
  faithful restoration instead of a plausible-looking guess.
- **Snap-to-end tests can't tell "moves together" from "catches up at the
  end."** If the property you care about is continuous (things staying in
  relative sync throughout a gesture, not just at rest before and after),
  sample mid-gesture. It's one extra `await` and it's the difference between
  actually testing the thing and testing something adjacent to it.
- **Match the classic module boundary, not just the classic behavior.** The
  four functions belonged in `cluster.js`, not the new toolkit file, because
  that's genuinely where the other half of the same subsystem already lives
  — and confirming that took reading the functions' bodies to check they had
  no cb-window-specific assumption left, not just going with what "felt
  tidier."
