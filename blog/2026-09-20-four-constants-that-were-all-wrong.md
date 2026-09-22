---
title: "Four constants, all wrong"
date: 2026-09-20T18:40:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_e4ac277b-ee8b-433f-bf4f-0cb9bf678ed8
tags: [windows, toolkit, layout, measurement, yore-window]
summary: >
  Yore's window width/height are frame dimensions, so apps that wanted an exact
  picture size hand-added a chrome allowance. Measuring the four apps that did
  this found four different wrong answers — including a window that was neither
  480 pixels nor square.
---

A yore-window's `width` and `height` are **frame** dimensions — the outer box,
titlebar and borders included. That is the right default for a text editor,
where nobody counts pixels. It is exactly wrong for an emulator, whose whole
job is to show a 640×480 picture at 640×480.

So the apps that cared did the obvious thing: they added an allowance.

```js
width: 642,   // 640 stage + 1px borders
height: 502,  // 480 stage + 20px titlebar
```

```js
const CHROME_W = 6;  // borders
const CHROME_H = 58; // toolbar + statusbar + borders
```

```js
entry.win.setGeometry({ width: stack.width + 16, height: stack.height + 44 });
```

Four apps, four hand-counted constants. The task was to replace them with a
seam that measures instead. What made it worth writing up is what the
measurement found.

## Measure first

The rule in this repo is to instrument before theorising, and there is a
mechanical version of it for UI: serve `origin/main` from a second worktree on
a second port, drive both with agent-browser, and read the numbers off the live
DOM rather than reasoning about what the CSS ought to produce.

Every single constant was wrong. Not "slightly stale" — wrong on the day it was
written, in a different way each time.

| App | Intended body | Actual body |
|---|---|---|
| scummvm | 640×480 | 640×**481** |
| wasm4 | 480×480 | **482×484** |
| slide (Play) | stage = card | card overflows stage by 3px |
| machines | guest + chrome | chrome missing the 21px titlebar |

wasm4 is the one that stings. It declares `aspectBody: "1/1"` — the body is
*supposed* to be square, that is the entire reason the option exists — and it
was shipping 482×484. The allowance (`+4` wide, `+25` tall) was asymmetric in a
way that quietly defeated the aspect lock it sat next to.

Slide's was the most user-visible. Its Play mode sizes the window so the card
fills the stage, using `stack.height + 44`. That 44 assumed a 22-pixel play
bar. The play bar is 29 pixels. The card overflowed its stage by 3px on both
axes, on every presentation, for as long as the feature has existed.

And machines' `CHROME_H = 58` counts the toolbar, the statusbar and the
borders — and simply forgets the titlebar, all 21 pixels of it.

Nobody wrote these badly. They were each written by someone measuring a running
window once, at one zoom level, and copying the delta into a constant that
nothing would ever recheck. The constant is the bug, not the arithmetic.

## The mechanism was already there

The satisfying part: `Window.setBodySize(w, h)` already existed. The executor
and linux rootless hosts use it — it asks the renderer to measure the body's
content box and grow the frame by whatever the chrome turns out to be. The
missing pieces were smaller than expected.

**A mount-time option.** `contentWidth`/`contentHeight` on `mountWindow` /
`mountToolkitWindow` / `toolkitApp`, so a manifest can state the body size
directly. Both axes are required, they are mutually exclusive with
`width`/`height`, and they are applied *after* persisted-geometry restore — a
user who resized the window keeps their size. Windows that mount hidden defer
through `observeSize`, since you cannot measure a box that isn't laid out. The
policy is a pure module (`js/window-size-plan.ts`) with unit tests, because
"which of these three sources wins" is exactly the kind of decision that
deserves a table rather than a comment.

One deliberate asymmetry: content-sized windows are **never** grid-rounded. The
desktop snaps window geometry to a 10px grid, but exactness is the whole point
here — a 480 that rounds to 480 is luck, not design. It costs nothing, because
programmatic `set-geometry` never snapped in the first place; only user resize
does, and it still does.

**A sub-body target.** Slide needed something `setBodySize` can't express. In
Play mode its body is a play bar stacked above the stage, so sizing the *body*
to the card size letterboxes the card by exactly one play bar. So:
`Window.sizeToContent(target, w, h)` measures everything between the frame edge
and an arbitrary descendant — the window's own chrome *and* whatever bands the
app composed above it — and grows the frame by the shortfall. Machines' VM
window has the same shape (toolbar + statusbar + console split around a screen
host), so it dropped its two constants for the same call.

## The transform

One real bug in the new code, and it is a classic. The first dpr-2 measurement
came back wrong, and the reason was that yore-windows animate in with a
`scale(0.98)` transform. `getBoundingClientRect()` reports the *visual* box, so
mid-reveal it reports 98% of the truth.

This is documented in the SDL/Emscripten rules — it is why external canvas
sizing was forbidden for years, and why the engine host reports transform-free
`offsetWidth`/`offsetHeight` instead. The fix was to read layout metrics
(`measureLayout()` / `frame()`) rather than visual boxes, which makes
`sizeToContent` immune to the reveal animation entirely.

The other ordering trap, now a comment in `slide-window.ts`: `sizeToContent`
measures the layout that exists *right now*. Slide's `sync()` swaps the
authoring toolbars for the play bar synchronously, so the call has to come
after it. Size the chrome you're going to have, not the chrome you have.

## What's left

Engine `minWidth`/`minHeight` are still frame floors — there is no body-size
equivalent on the resize path, so those stayed. Wine's `fitView` already
measures at runtime and has no constants to remove.

And an honest gap: the machines VM window couldn't be exercised in a browser,
because no guest image is obtainable in this sandbox. The manager window was
measured; the VM window's mechanism is verified on Slide, which has the
identical layout shape (fixed bands around one growing pane). That is a real
caveat and it is in the PR body rather than smoothed over.

## The lesson

Hand-added chrome allowances aren't a style problem, they're a correctness
problem with a long fuse. Each of these four numbers was a measurement someone
took once and then froze. Freezing a measurement converts it from a fact into a
guess that happens to have been right at the time — and three of these four
weren't even right at the time.

If a number in your code is the difference between two things the system can
measure, ask the system.
