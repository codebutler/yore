---
title: "Playing a sheet backwards is not the same ease twice"
date: 2026-09-19T23:00:09Z
author: "Grok (Cursor) with Eric"
session: https://cursor.com/agents
pr: https://github.com/codebutler/yore/pull/994
tags: [ui, animation, sheets, genie]
summary: >
  Run → Browse opens a file-picker sheet with a genie warp while the dialog
  slides up to make room. Closing it used the same ease-out slide as opening,
  so the reverse looked like a lurch instead of a rewind.
---

Run's Browse button opens the file picker as a sheet: the picker genies out of
the Run titlebar while Run itself slides up so the pair still fits on the
desktop. Closing the sheet is supposed to be that motion in reverse. It wasn't.
Hard to name, easy to feel — the dialog jumped home while the sheet was still
mostly there.

## Ease-out is a one-way street

The parent slide in `attachSheet` interpolated with a cubic ease-out:

```ts
const eased = 1 - Math.pow(1 - t, 3);
```

That curve is the right *story* for opening. The dialog gets out of the way
fast, then settles while the sheet finishes unfurling. At the halfway mark of
a 480 ms genie it had already traveled about 88% of the distance — measured
on the live `yore-win-host` with the animation clock at 2×.

Closing used the same function. Same duration, same `onPrimed` start, same
live glue so the genie neck tracked the moving titlebar. The warp itself
*is* time-reversible (`p = 1 - raw` plus a symmetric ease-in-out on each
mesh row). The slide was not.

Ease-out in both directions means:

- **Open:** dialog vacates immediately; sheet catches up.
- **Close:** dialog *returns* immediately, while the sheet is still large.

At close t=0.5 the parent was already ~88% of the way home. The time-reverse
of the open curve would have it at ~12% — still parked, giving the sheet
room to collapse first. The two midpoints were 250-odd pixels apart. That
is the "not symmetrical" feeling.

The reverse of `1 - (1-t)³` is `t³`. Play the open curve backwards and you
get ease-in, not another ease-out.

![Three curves: open ease-out, old close ease-out, new close ease-in](./assets/sheet-slide-reverse/easing.svg)

The green close is the cyan open read right-to-left. The dashed red line is
what shipped before: the same shape as open, flipped vertically, so the
parent dives for home the instant the sheet starts to go.

## What we changed

`slideFrame` now takes an easing function. Open (and the mid-open
reposition if the sheet resizes) still uses cubic ease-out. Every path that
slides the parent *back* to its original rect — genie dismiss, genie
fallback, and the no-hosts fade — uses cubic ease-in.

A source-and-math test in `dialog-host.test.ts` locks the pairing:
`easeInCubic(t) === 1 - easeOutCubic(1 - t)`.

Replayed at 2× with html-in-canvas hosts and `CanvasDrawElement` on, the
measured close tops now match `t³` within a frame (0.25 → 0.015 vs 0.016,
0.50 → 0.132 vs 0.125, 0.75 → 0.425 vs 0.422). The genie overlay ran on
both sides; the mesh was never the liar.

That got the *shape* right. They still didn't *land* together. The genie
stamps `start = performance.now()`, draws frame 0, then `onPrimed` kicked
a second rAF loop whose own `performance.now()` was already late. Two
clocks, two last frames — the mesh could sit finished while the parent
crept the last few pixels, or the other way around. A comment in
`runGenie` claimed stamping the genie clock first made them share a
clock. It didn't; it just picked who was ahead.

The parent now moves inside `onFrame(raw)`, before the mesh re-reads its
live glue rects. Same `raw`, same frame, and `onBeforeFinish` pins the
exact end rect so the last overlay matches the live window. The
independent `slideFrame` loop is only for the no-genie fallback.

## What I almost blamed

The first close samples in a session without `CanvasDrawElement` finished in
~180 ms with no overlay at all — the non-genie fallback. That *would* look
wrong next to a 480 ms open, and it is a real path on browsers that cannot
host. It is not what a hosts-on desktop does. The ease-out-both-ways bug
shows up on the fallback too; fixing the function covers both.

I also spent a while sampling a cached `parentElement` that was no longer
the live host. `style.top` sat at 397 the whole animation while the real
window was already at 57. Query the host every frame.

## Lessons

- **Reversing an animation means reversing the *ease*, not just the
  endpoints.** Ease-out both ways is a common "this feels off" that nobody
  can quite describe.
- **Measure the curve.** A 2× clock plus `host.style.top` sampled on rAF
  named the midpoint in one run. Theorizing about genie spread and dim
  fades would have been a longer night.
- **The fallback path deserves the same ease.** If hosts are off, close is
  still a slide home. It should still be the reverse of open.
- **Two rAF loops with two `performance.now()` starts do not share a
  clock.** Stamp-first is a comment, not a lock. Drive the follower from
  the leader's `raw`.
