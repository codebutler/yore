---
title: "The sheet that measured nothing"
date: 2026-11-03T21:28:20Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [wrench, windows, sheets, genie, refactor, debugging]
summary: >
  Porthole's Connect sheet flickered on the way in and vanished on the way
  out. The cause was the Wrench runtime running a second window system of
  its own: it mounted every form minimized, so a sheet was centred on zero
  pixels and its genie capture failed six times. The fix moved Wrench forms
  onto the same Form.show / showDialog / close path every window uses, and
  filled the gaps that path had: modals, close animations, pre-reveal
  placement and remembered places.
---

Porthole asks for a desktop address in a sheet: a small dialog that drops
out of the window's titlebar and blocks it until you answer. On the desktop
it flickered when it appeared and was simply gone when you pressed Cancel.
A sheet from the system's own Dialog service, on the same window, looked
fine. So the question was not really about Porthole. It was why a Wrench
app's sheet should behave any differently from anyone else's.

## Measuring a flicker

A flicker is too quick to see in a screenshot, so the first instrument was
a requestAnimationFrame sampler that logged every frame in which any
window's opacity, class, transform or rectangle changed. On the Connect
sheet it printed this:

```
5955  …onnect  op=0.00  disp=none  cls=… minimized yore-dialog-sheet  r=0,0,0x0
5976  …onnect  op=0.00  disp=flex  cls=… yore-dialog-sheet visible    r=641,80,472x153
5994  …onnect  op=0.00  disp=flex  cls=… yore-dialog-sheet visible    r=405,80,472x153
```

The sheet's first visible frame was at x=641, and the next one was at
x=405. The parent window spans 210 to 1072, so 641 is its exact midpoint,
and 641 − 472/2 = 405. The window system had centred the sheet using a
width of zero, then centred it again once it had a real width. The sheet
jumped 236 pixels in its first two frames.

It had no width because the window was minimized. The Wrench runtime
built every run form with `minimized: true`, so that a form it was about
to position would not flash at the cascade spot first. It then mounted the
window, set its geometry itself, and called `showWindowGroup` to bring it
back. A minimized frame is `display: none`, so the sheet presenter, which
centres a sheet as soon as it mounts, measured an element with no box.

Pressing Cancel showed the other half. The system dialog faded out over
about 180 ms; the Wrench sheet went in one frame. The runtime removed form
windows with `destroyWindowGroup`, and that function's own comment calls it
the forced path: a window that has a presentation is disposed on the spot,
because "normal dialog answers use closeWindowPresentation and await the
host's dismissal effect". The runtime never did.

## The first fix, and why it was the wrong size

The first patch was small. The presenter un-minimized a transient window
before measuring it, the runtime stopped calling `showWindowGroup` for
dialogs, and dialogs closed through `closeWindowPresentation`. The sampler
then showed the sheet at 405 from its first frame and a full fade-out.

It worked, but it was a patch inside a second window system. The runtime's
`showForm` and `dropWindow` had their own placement (a minimized mount,
then a geometry write), their own geometry memory (a private
`loadGeom`/`saveGeom` for Remember Position), their own cascade, their own
show call and their own teardown. Each was a small piece of presentation
policy that the desktop already had, written again with slightly different
timing. That duplication was where the bug came from. So the work changed
direction: run forms would show through the toolkit `Form`'s own lifecycle
(`show`, `showDialog`, `close`), the way a `Form.new()` in a Wren script
does, and the runtime would keep only its own policy (which form is
current, the VM's parked call for a dialog, held keys, the tray Store's
history).

## What the generic path could not say

Moving the runtime onto `Form` showed what that path was missing. Each gap
was a generic bug that code-built windows already had.

- **An ownerless dialog was not modal.** `Form.showDialog()` with no owner
  window asked for `sheet: false` and nothing else, so it opened as an
  ordinary window. `WindowShowRequest` gained `modal`, and the desktop maps
  it to a screen modal.
- **`Form.close()` disposed at once.** `sdk/gui` cannot call the window
  system's close, so `WindowHost` gained a `close(win)` member. On the
  desktop it plays the sheet or modal's dismissal, or the animated close
  for any other window, and disposes the window when that has finished.
  `Form.isClosed()` now answers true from `close()` on, while the window may
  still be fading.
- **A position was applied after the mount.** The desktop's present called
  `setGeometry` once the mount promise resolved, which races the deferred
  reveal. That race is the same problem the runtime's `minimized: true` was
  hiding. The manifest gained `position`, and placement applies it before
  the window ever reveals.
- **`Window.setGeometryPersistenceKey()` only ever saved.** The key was
  public, but placement loaded a remembered place from the manifest's key,
  never from the window's own. A built window could write where it had been
  and never read it back. Placement now reads one key for both the load and
  the save, so Remember Position became that one call.
- **A sheet had a task button.** Porthole's sheet put a second "CONNECT TO
  DESKTOP" button on the taskbar. `prepareSheet` now sets `noTaskButton`
  along with `noTitlebar`.
- **Document windows** need a `DocumentCfg`, which `sdk/gui` cannot name.
  They use a typed side table, `setDocumentWindowConfig(win, cfg)`, which
  the desktop's present reads. This is the same pattern as
  `setWindowHistory` and `setWindowRevert`.

With those in place, `showForm` comes down to attaching the view, setting
the persistence key or a cascade position, and calling `win.show(...)` or
`win.showDialog(...)`. Then it awaits a new internal `opened()` promise,
because Wren code after `show()` expects to find its controls mounted. The
runtime's diff is 61 lines added and 95 removed, and `lastFrame`,
`presentToolkitWindow`, `loadGeom` and `saveGeom` are gone from it.

## The app that quit too early

One probe case still lost its animation. A Wrench project whose `Main.run()`
shows a dialog and then ends: the modal took 10 ms to disappear, against
150 ms for the system's. Here the dismissal itself was fine. When the
program ended, its app record saw no open windows (the dialog already
reported itself closed), quit, and the quit sweep disposed every window the
app owned, including the one that was fading out. Any window already
leaving when its app's last keep-alive ended would have been cut off the
same way. A small departure registry (`window-departures.ts`), filled by
both the sheet/modal teardown and the animated close, now lets the sweep
wait for a departing window instead of disposing it.

## The genie nobody saw

Partway through, the question came up whether the sheet ought to be using
the genie effect. Every trace so far had shown a plain fade, including the
one for the system dialog. Headless Chromium hides the reason: the genie is
drawn by the html-in-canvas effects host, which a stock agent-browser
session does not enable. With `--enable-features=CanvasDrawElement` and
`localStorage["yore.sheets.debug"]="1"` set before boot (the flag is read
once per page), the old code's trace was:

```
[sheets] hold invisible {"left":0,"top":0,"width":0,"height":0}
[sheets] appear capture {"attempt":0,"opaqueRatio":0,…}
  … attempts 1–5, every one opaqueRatio 0 …
```

The genie tried to snapshot a 0×0 minimized frame six times and gave up.
The runtime's `showWindowGroup` then played a reveal fade over it, and that
fade was the flicker. After the refactor, the Wrench sheet's trace matched
the system sheet's: `appear genie {"warped":true}` on the way in and
`dismiss {"useGenie":true}` on the way out. On the old path, a Wrench sheet
could not play its genie at all.

![Before: the Connect sheet with a stray CONNECT TO DESKTOP task button](assets/wrench-sheets-stop-being-special/before.png)

![After: the same sheet, attached to Porthole, with only Porthole on the taskbar](assets/wrench-sheets-stop-being-special/after.png)

## Lessons

- **Do the arithmetic on a wrong coordinate.** 641 was the parent's
  midpoint, which pointed straight at a zero-width element. A position
  that's off by an amount that comes from somewhere is a clue to that
  somewhere.
- **A second copy of a layer is where its bugs collect.** Every gap this
  refactor filled was already broken for code-built windows. The Wrench
  copy had hidden them by working around each one differently.
- **Check what the test environment can't draw.** Without its effects
  host, a headless browser can never show a genie, so "it fades, like the
  control" was true and still told me nothing about what users see. The
  feature-specific debug flag answered in one run.
- **A quit that runs while a window is closing will cut it off.** If
  teardown can happen during an animation, the teardown has to know the
  animation is running.
