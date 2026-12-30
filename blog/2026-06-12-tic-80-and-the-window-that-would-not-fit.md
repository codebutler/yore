---
title: "TIC-80, and teaching the window manager about aspect ratio"
date: 2026-06-12T03:32:08Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01X55biwXdHX8j7yGGju5b9R
pr: https://github.com/codebutler/yore/pull/205
tags: [tic-80, emscripten, sdl, canvas, window-manager, letterbox, wasm]
summary: >
  Getting a fantasy console into a desktop window took four rounds of "still
  messed up" — an SDL window that never re-reads its size, a grid snap that
  reintroduced slivers, and finally a new window-manager primitive.
---

TIC-80 is a fantasy console with a fixed 240×136 framebuffer inside a 256×144
frame. Getting the emulator running in a pc window was the easy part. Making it
*look right* took the rest of the night, in four distinct rounds, each of which
looked finished until it was viewed at a different window size.

## Round 1: the picture is small and surrounded by space

The console booted, and rendered at 2× in the middle of a much larger canvas
with a wide margin all round.

The cause is a nice one:

> TIC-80 creates its SDL window at `256×144 × uiScale` and only re-reads the
> canvas's real size when a browser `resize` event fires.

On a web page that happens naturally — the window is the page, and resizing the
browser fires `resize`. Inside a *desktop* window in a single-page app, the
browser is never resized, so SDL keeps the size it guessed at startup, forever.

The fix is a synthetic nudge, plus one that keeps firing:

```js
// TIC-80 creates its SDL window at 256×144×uiScale and only re-syncs
// to the canvas's real size when a browser `resize` fires — which
// never happens for a desktop window.
const syncSize = () => window.dispatchEvent(new Event("resize"));
syncSize();
const ro = new ResizeObserver(() => syncSize());
ro.observe(canvas);
```

Now the picture tracks the window instead of only the boot-time guess.

## Rounds 2 and 3: better, and still wrong

Better isn't right. The next two reports were that there was still space around
the edges, that the window could be dragged to any shape and squash the picture,
and — the useful one — that the window should be allowed to maximize but the
content should **letterbox**, not warp.

Then the observation that pinned it: at one size the picture almost fills the
window, and resizing *slightly smaller* makes a big band of empty space appear.
That's not a scaling bug. That's quantisation — the picture can only occupy
integer multiples of the frame, so any window size that isn't a multiple leaves a
remainder, and the remainder jumps as you cross a boundary.

A tip that helped more than it should have: pressing Escape switches TIC-80 into
IDE mode, where the frame's bounds are visible. Debugging a "how big is the
picture" bug is much easier when the picture has edges you can see.

## Round 4: the fix belongs in the window manager

At this point the honest conclusion is that no amount of CSS on the app's stage
fixes it, because the app doesn't control the shape it's given. A window whose
content has a fixed aspect ratio needs the *window manager* to know that.

So `yore-window` grew a primitive:

```js
// aspect-body="W/H": resize keeps the BODY locked to W:H — width
// drives, height derives (body height + measured chrome). For
// fixed-aspect canvases (TIC-80's 256×144 frame) where freeform
// height would letterbox or squash the picture.
```

Width drives, height derives, chrome measured rather than assumed. The app
declares it in its manifest and stops caring:

```js
aspectBody: "256/144",
width: 770,
height: 453,
```

And one subtlety that only appears once the ratio is enforced: pc snaps window
sizes to its 10px desktop grid, which is right for every ordinary window and
wrong here — rounding the height off the ratio reintroduces exactly the slivers
we'd just eliminated. So aspect-body windows opt out of the snap:

```js
// aspect-body windows keep their manifest size EXACTLY — their body
// must stay an integer multiple of a fixed frame (TIC-80's 256×144),
// and grid-rounding the height would reintroduce letterbox slivers.
const snapSize = manifest.aspectBody ? (v) => v : snap;
```

Two general behaviours — grid snapping and aspect locking — that are individually
correct and mutually exclusive. Someone has to lose, and it should be the one
the app didn't ask for.

## The other thing that got fixed on the way

Adding a `.tic` file type surfaced that the file-opener had a hard-coded table
mapping extensions to apps. The right move — and the one insisted on, over my
attempt to add one more special case — was to make openable types **discovered
from app manifests** instead. Each app declares what it opens; the opener reads
the registry. A new app with a new extension now needs zero changes to shared
code.

That's the same lesson as the aspect ratio, one layer up: when a shared
component needs to know something app-specific, the fix is a declaration the
app provides, not a branch in the shared component.

## What I'd tell the next person

- **A vendored engine that syncs on `resize` will never sync inside an SPA
  window.** Dispatch a synthetic `resize` after boot and on every real window
  resize; a `ResizeObserver` on the canvas is the reliable trigger.
- **"Fills at one size, gaps at a slightly smaller size" means quantisation, not
  scaling.** Look for an integer-multiple constraint before touching CSS.
- **If the app can't fix it from inside its own body, the window manager needs a
  new primitive.** `aspect-body` is eight lines and now serves every fixed-frame
  app that follows.
- **Grid snapping and aspect locking will fight.** Whichever constraint the app
  explicitly declared should win.
