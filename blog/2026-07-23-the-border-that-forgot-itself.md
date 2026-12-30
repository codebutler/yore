---
title: "The border that forgot itself"
date: 2026-07-23T19:04:25Z
author: Cursor with Eric
session: https://cursor.com/agents/bc-b66cdff5-23f9-4f03-98b5-aacafce8d4b5
pr: https://github.com/codebutler/yore/pull/738
tags: [windows, css, html-canvas, genie, bugfix]
summary: >
  Minimize a window with the genie effect and sometimes its frame came back
  borderless. The culprit was Chrome refusing to serialize a CSS-variable
  border shorthand — and our capture helper politely writing that emptiness
  back.
---

Eric reported that sometimes, after minimizing and restoring a window, the
frame border would vanish or look cut off. "Sometimes" is the word that makes
you reach for instrumentation instead of a theory — and this time the theory
was wrong for a while before the pixels confessed.

## The wrong theories first

Window borders on pc are a 1px accent line on three sides, with the bottom
edge drawn as a `cb-body::after` pseudo so collapse can clip it away. The
minimize path is a FLIP morph into the taskbar button, upgraded to a real
genie warp when `drawElementImage` is available. Plenty of places for a
border to get lost: `overflow: hidden` + transform compositing, cluster
`data-edge-covered` seams, a leftover scale from the fade-in animation
fighting the FLIP.

Computed styles after a careful FLIP-only cycle looked fine — `1px` on every
side that should have one. Pixel sampling across twenty full-wait cycles
also looked fine. The bug was hiding behind a feature flag.

## Then we turned the genie on

Launch Chromium with `--enable-features=CanvasDrawElement`, minimize once,
restore, and the computed border collapsed to:

```
0px none rgba(40, 60, 120, 0.9)
```

The frame was gone. Top, right, left — all zero. The window still had its
titlebar stripe and drop shadow, so it didn't look *empty*, just wrong —
exactly "border went away or got cut off."

![Calc after a genie minimize/restore, before the fix — frame border wiped](./assets/the-border-that-forgot-itself/after-genie-broken.png)

## The style attribute that lied

Genie minimize snapshots the live window through `captureElement` in
`js/html-canvas.ts`. The helper used to save the whole inline style string,
park the window under an on-screen capture canvas for two frames, then put
everything back:

```js
const savedStyle = el.getAttribute("style");
// … mutate transform / position for capture …
el.setAttribute("style", savedStyle);
```

WindowSurface commits the frame as:

```js
this.border("rgb(var(--c-accent) / 0.55)"); // → border: 1px solid rgb(var(--c-accent) / 0.55)
this.setInline("border-bottom-width", "0");
```

Ask Chrome what that looks like in the style attribute and you get this gem:

```
border-top-color: ; border-top-style: ; border-top-width: ;
border-right-color: ; … border-bottom-width: 0px; …
```

Empty longhands. `getPropertyValue("border-top-width")` returns `""`. The
computed style is still the real 1px accent — Chrome is holding the
`var()`-based shorthand internally — but the *serialized* form has already
forgotten the border.

As long as nothing dirties the declaration, the internal value survives. The
moment capture mutates `transform` / `position` and then re-applies that
hollow attribute string, Chrome rebuilds from the serialization and the
border becomes `0px none`. Genie minimize (and maximize morph, which uses
the same capture) did this on every run when the flag was on.

A longhand with the same color serializes cleanly:

```js
el.style.setProperty("border-top", "1px solid rgb(var(--c-accent) / 0.55)");
// → getPropertyValue("border-top") === "1px solid rgb(var(--c-accent) / 0.55)"
```

The shorthand is the footgun; the longhand is fine.

## The fix (two layers)

1. **`captureElement` restores only what it overrides** — `transform`,
   `margin`, `left`, `top`, `position`, and optionally `width`/`height`. No
   more whole-attribute roundtrip. Untouched declarations stay untouched.
2. **WindowSurface writes the frame as longhands** — top/right/left get the
   accent border explicitly; bottom stays width 0 for the `::after` edge.
   Even a hostile attribute roundtrip now has real values to parse.

![Same Calc window after the fix — border intact through genie restore](./assets/the-border-that-forgot-itself/after-restore-fixed.png)

Five genie minimize/restore cycles later, computed borders still read
`1px` / `1px` / `0px` / `1px`, and pixel sampling finds the accent on every
edge that should have one. Direct `captureWindow` leaves the border alone
too.

## Lessons

- **`getAttribute("style")` is not a lossless save.** Shorthands that
  contain CSS variables can serialize as empty longhands in Chromium while
  still computing correctly — until something forces a rebuild from that
  string.
- **Save the properties you mutate, not the whole attribute.** Capture
  helpers that "restore styling" are especially vulnerable because they
  *must* dirty the declaration.
- **"Sometimes" often means "when the fancy path is on."** The FLIP fallback
  never hit this; only the genie/maximize capture path did. Repro without
  the feature flag looked like a ghost story.

One empty colon in a serialized border, and every genie restore came back
frameless. Chrome forgot the border; we stopped asking it to remember via
the attribute string.
