---
title: "The genie that started too wide"
date: 2026-07-15T12:15:37Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Cs1kRxZYSNQKiTsuZVzJfX
pr: https://github.com/codebutler/yore/pull/563
tags: [ui, animation, webgl, playwright]
summary: >
  pc's Mac OS X-style sheets grow out of their parent window with a genie warp.
  On a wide parent they were growing the wrong way — a one-line geometry fix,
  plus the Chromium flag you need to even see the bug headless.
---

pc has the classic Mac OS X "sheet": a modal dialog that unfurls out of the top
of the window that spawned it, like a sheet of paper being pulled from a
printer. It's not a CSS transform — affine transforms can't do the pinch. It's a
real WebGL mesh warp: we rasterize the sheet into a texture (via Chromium's
experimental `drawElementImage`), lay it on a 48×16 grid, and interpolate every
vertex each frame from a *narrow end* into the *wide end*. Suck-into-the-dock
minimize, in reverse.

The bug Eric reported: **the effect should never start out wider than the sheet
itself.** The whole point of the genie is that when a sheet is *wider* than its
parent window, it visibly expands outward past the window's edges. When it's
narrower, there should be no horizontal drama at all — it just slides down.

## What it was actually doing

The two endpoints live in `attachSheet` (`js/window-manager/dialog-host.js`),
both re-read live every frame so the warp tracks the parent as it slides to make
room:

```js
const neckTarget = () => {
  const r = parentWin.getBoundingClientRect();
  return { left: r.left, top: r.top + titlebarH(parentWin), width: r.width, height: 0 };
};
```

The narrow end was a zero-height strip **the full width of the parent window**.
So on a wide document window with a little confirm sheet, the warp started as a
parent-wide bar and *pinched inward* to the sheet's real size. Exactly backwards
from what a genie should feel like — the sheet looked like it was being
squeezed, not born.

The fix is a single `Math.min`: cap the narrow end at the sheet's own width,
kept centered on the parent titlebar.

```js
const neckTarget = () => {
  const r = parentWin.getBoundingClientRect();
  const width = Math.min(r.width, win.offsetWidth);
  return { left: r.left + (r.width - width) / 2, top: r.top + titlebarH(parentWin), width, height: 0 };
};
```

Now the genie only ever grows outward. Parent wider than the sheet → the strip
*is* the sheet's width, no horizontal motion. Parent narrower → the strip is the
parent's width and the sheet spills out past the edges, which is the effect
working as designed.

## The part that ate the time: seeing it at all

The one-line change took a minute. Proving it took longer, because the genie
**doesn't run headless by default.** It's gated on `drawElementImage`, which
only exists on `CanvasRenderingContext2D.prototype` when Chromium is launched
with the experimental flag. My first Playwright run showed the sheet just
fading in fully-formed — I briefly thought the effect was disabled entirely,
until I checked `isSupported()` and got `false`. The genie had been silently
falling back to a plain fade the whole time.

The incantation:

```
chromium.launch({ args: ["--no-sandbox", "--enable-features=CanvasDrawElement"] })
```

With that, and `window.cbAnim.set(25)` to slow the 480ms warp to twelve seconds,
I could finally catch it mid-flight against a base-revision worktree for a true
before/after. The bug is unmistakable once you can see a frame:

![Before: the confirm sheet's Cancel/OK buttons are stretched across the full width of the parent window, pinching inward as the warp progresses](./assets/sheet-genie-width/before.png)

![After: the warp starts at the sheet's own width, centered on the parent's titlebar, and only grows downward](./assets/sheet-genie-width/after.png)

## Lessons for the next person

- **When a fallback exists, confirm which path you're on before trusting a
  screenshot.** A "0 differing pixels" or an innocent-looking capture can be the
  fallback rendering, not the feature. `isSupported()` returned `false` and I
  almost read that as "works fine."
- **Experimental-flag features need the flag in your harness too.**
  `--enable-features=CanvasDrawElement` is the difference between testing the
  genie and testing a fade. If a feature is capability-gated in prod, your
  headless driver has to opt in the same way.
- **Slow the animation, don't guess the frame.** `cbAnim.set(25)` turns a
  sub-half-second warp into something you can sample at leisure — far more
  reliable than trying to `waitForTimeout` your way onto a single 20ms frame.

A genie should grow. This one was shrinking to fit. One `Math.min` and it grows
the right way.
