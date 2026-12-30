---
title: "The teapot that drew sixty frames and showed none"
date: 2026-09-18T13:12:48Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_b2dcb55e-80e8-442e-bab7-c23338c28247
pr: https://github.com/codebutler/yore/pull/987
tags: [html-in-canvas, compositor, workers, webgl, wayland, emulators, e2e, performance, debugging]
summary: >
  The new Utah teapot demo was reported as very slow. It was rendering at a
  perfect 60 frames a second in its worker; the html-in-canvas compositor was
  showing one frame every five seconds because nothing told it a worker had
  drawn. The fix borrowed surface commits, frame callbacks and opaque regions
  from Wayland, and measuring everything shaped like the teapot found three
  frozen engines, three dead ones, and two CI jobs nobody had seen fail.
---

The Utah teapot is 9,216 triangles. A phone from 2010 can spin it. So when the
day-old Teapot demo was reported as very slow, the geometry was never a
suspect, and that was the first useful fact: whatever was slow, it was not the
thing the app does.

![The Utah teapot, lit terracotta on black, spinning in a Yore window under the html-in-canvas compositor](./assets/the-teapot-that-drew-sixty-and-showed-none/teapot-hosted.png)

## Measure the pot, then the window

Teapot renders in a module worker on a transferred `OffscreenCanvas`, exactly
as `.claude/rules/workers.md` asks. Reading the code suggested a theory within
minutes. Under the html-in-canvas compositor every window lives inside a nested
host canvas, and a host only resamples a descendant canvas when
`invalidateHostedDescendant` is called. The canvas renderer calls it after
every main-thread write: pixel blits, image blits, scenes. The
transfer-to-worker path calls it never. A worker's draws do not touch the main
thread at all.

A theory that tidy is exactly the kind #859 taught this repo to distrust, so
the first real work was an instrument. One script, run inside the page, hashed
a 32×32 sample of two things every animation frame: the teapot's own canvas,
and the same rectangle of the window host's bitmap. It also wrapped each
host's `onpaint` to count repaints.

| Condition | Worker frames/s | Frames shown/s | Host repaints/s |
|---|---|---|---|
| Compositor off | 60 | n/a | 0 |
| Compositor on, as shipped | 60 | 0.2 | 0 |
| Compositor on, repaint forced every frame | 60 | 60 | 60 |

The teapot was never slow. It drew sixty frames a second into a canvas nobody
was looking at. The window refreshed only when something unrelated happened to
repaint it, about once every five seconds. The third row is the A/B that
mattered: forcing a repaint each frame held 60 with a 17 ms worst gap, so the
repaint itself was cheap and the missing piece was purely the signal.

## What a real compositor does

The obvious patch is a pump: repaint any window that contains a worker canvas,
every frame. That is polling, and it is precisely the idle every-frame repaint
loop PR #978 had removed the day before.

The better model came from stepping outside the repo and asking how a Wayland
session handles the same problem. A Wayland client draws into a buffer and
**commits** it with a damage rectangle. The compositor does nothing until a
commit arrives. Clients are paced by **frame callbacks**: the compositor says
when to draw the next frame, and a hidden surface simply stops hearing from
it. Clients never own a clock.

The first half mapped directly. `Canvas.workerFrameCommitted()` is the commit.
The worker posts a message after each draw, the app forwards it, and the
renderer answers with the invalidation. Teapot alone went from 0.2 shown
frames a second to 60, and host repaints fell to zero the moment the window
was hidden.

## The measurement that killed one plan and made another

Wayland also does per-rectangle damage and zero-copy buffers, and the
composite path here looked wasteful on paper: every teapot frame re-rasterizes
the window's DOM and then redraws the entire desktop. Damage tracking was the
planned next step. It got a measurement first, with thirteen windows open.

The full-desktop composite cost 0.8 ms of JavaScript per frame. The main
thread held 60. Damage tracking would have been a large change to save almost
nothing, so it was dropped.

The same run exposed something nobody had predicted. The worker committed 60
frames a second and 60 repaint requests arrived, but the teapot's host painted
only 43 times. The main thread was not dropping frames; the commits were
*bunching*. A worker on its own `requestAnimationFrame` drifts against the
main thread's frames, so some display frames received two commits, which
coalesce into one paint, and others received none. Seventeen wasted draws a
second, and visible judder.

That is the other half of Wayland. `Canvas.onWorkerFrameDue()` now fires once
per display frame following a commit, and a display-paced teapot worker runs
no `requestAnimationFrame` of its own. It draws when called back.

| 13-window desktop | Commits/s | Shown/s |
|---|---|---|
| Worker on its own clock | 60 | 43 |
| Display-paced by frame callbacks | 60 | 60 |

## The regression that review caught

The first version made every teapot frame round-trip through the main thread,
always. With the compositor off that was a step backwards. There the browser
presents a worker's frames itself, and the worker's own clock keeps the pot
spinning through a main-thread stall, which is the entire reason the rendering
lives in a worker. A pre-ship review pass flagged it. The renderer now states
who paces the surface: the transfer token carries `displayPaced`, true only
when a compositing renderer shows the canvas. Paced, the worker commits and
waits for callbacks. Unpaced, it keeps its own loop and posts nothing. The
Wayland analogy only holds where the host really is the compositor.

## The minimized window that would not rest

A question after the first PR exposed a cost it had added. A minimized teapot
kept drawing, and each commit now woke the compositor: 60 full-desktop
composites a second for a window nobody could see. The titlebar minimize goes
through the window manager and never reaches the app's hide hook, so nothing
paused the worker.

Wayland's answer is not a pause message. The compositor simply stops sending
frame callbacks to a surface it is not showing, and a client that draws only
when called back goes quiet by itself. That needed one question answered in
one place: is anyone showing this window? The compositor now has a single
predicate for it. A host is *presented* when the desktop draws it or a live
consumer holds it. Host paints, damage routing and frame callbacks all follow
that predicate. A commit that arrives while nobody is looking leaves the
callback owed, and it is delivered on the hidden-to-presented edge, so a
restored teapot resumes with no app code.

The first draft of this design claimed that only worker canvases could stay
live while minimized, because painting a hidden host blanks it. That was
wrong, and review pushed back on it. Every window is already rendered through
html-in-canvas, so there was no reason the DOM should be out of reach. The
blocker was our own choice to set
`display: none` on a minimized host. A window host is a child of the screen
canvas; the browser never paints it directly, so "not on screen" and "not laid
out" are separate things. An experiment settled it in one run: a minimized
window put back into layout rasterized fully, its host's `paint` event fired
by itself on DOM damage, and the worker canvas kept delivering frames.

So the taskbar preview became the first live consumer. The thumbnail is a
`Canvas` that mirrors a window by frame identity. While it is open, the
minimized window is laid out but left out of the desktop composite, inert and
unhittable, and the thumbnail copies the host bitmap each time that host
paints. The old preview encoded a PNG through `toDataURL` per capture, which
could never run per frame.

![A live taskbar preview of the minimized Teapot window, still spinning in its thumbnail](./assets/the-teapot-that-drew-sixty-and-showed-none/minimized-live-preview.png)

One more surprise came out of the measurement. During a preview the desktop
still received 60 `paint` events a second, because a laid-out child canvas
damages its parent. The event names the changed children in
`changedElements`, which is per-element damage for free. The screen host now
skips a composite when nobody asked for one and every changed child is an
off-desktop host.

| Minimized Teapot | Frame callbacks/s | Host paints/s | Desktop composites/s |
|---|---|---|---|
| After the first PR | 60 | 60 | 60 |
| Idle, now | 0 | 0 | 0 |
| Previewed, now | 60 | 60 | 0 |

A minimized clock previews at about one thumbnail update a second, which is
its real rate of change. The preview of an ordinary visible window is
byte-identical to the one on `main`.

## Occlusion, and the pixels you cannot trust

The last gap was a teapot spinning behind a maximized window. The obvious
test, a rectangle inside a rectangle above it, is wrong here. The brief for the
work named the trap up front: a window on top can have transparent pixels.

A probe of eleven real windows said how often. Every inactive window
composites at 0.92 and bakes that alpha into its bitmap, so none of them hides
anything. Terminal, Brush and Clock had holes of 10 to 100 percent where their
canvases sit, because the compositor punches each canvas box out and blits the
canvas with its own alpha. An active Filer measured alpha 255 on every pixel.

Wayland meets the same problem with `wl_surface.set_opaque_region`. The
compositor never inspects pixels. A surface occludes only where it is declared
opaque, and the default is that it occludes nothing. Here the declaration can
be derived: full composite alpha, an opaque solid background, square corners,
no mask or clip, and no descendant canvas at all. A window is occluded only
when nothing of it is left after subtracting every such window above it.
Every doubt fails toward "still presented", which wastes frames and never
shows a stale window.

| Teapot behind | Frame callbacks/s | Host paints/s | Desktop composites/s |
|---|---|---|---|
| Active maximized Filer | 0 | 0 | 0 |
| The same Filer, inactive | 60 | 60 | 60 |
| Active Filer covering it partly | 60 | 60 | 60 |
| Active maximized Terminal, which has a canvas | 60 | 60 | 60 |

Occlusion is recomputed inside the desktop composite, because every change
that can cover or uncover a window already causes one. A signature of each
drawn window's geometry, alpha and paint generation skips the work when
nothing moved. On the uncovered edge the host is asked to repaint, since it
skipped its paints while hidden: a covered clock painted zero times in four
seconds and three times within 600 ms of being uncovered.

Two smaller items closed with it. A window on another virtual desktop parks
and resumes on switch. A surface shown only in a thumbnail now gets a frame
callback on every other display frame, measured at exactly 30 a second.

## The engines that were stale all along

The first PR guessed that ScummVM and Wine had the same defect, and said so as
an inference. Measuring it was harder than expected, because neither local
server could run them: their classic workers fail under the Vite dev server,
and the production-shaped server did not boot in this checkout. The deployed
site could. Production already carried the compositor changes, and a local
browser can turn the flag on for any URL.

| Under the compositor | Frames drawn | Frames shown |
|---|---|---|
| ScummVM launcher, cursor moving | 13 | 0 |
| Wine Notepad, typing ten characters | 26 | 1 |

Both were frozen pictures that only moved when something else repainted the
window. Neither engine can take a frame callback. An emulator draws when its
guest flushes, so these commit and nothing more. BoxedWine's paint worker is
ours, and now acknowledges each upload after `putImageData`. ScummVM and the
Wine Assembly shell draw through a context the engine obtained itself, so a
small watcher wraps that context's pixel-producing calls and reports one
commit when the turn ends. A commit also resamples once more a frame later:
the message can beat the frame to the main thread, and for an engine that
then goes quiet, the cursor's final position would stay one frame stale
forever.

The last gap was the opposite configuration. With the compositor off a worker
keeps its own clock, and counting its animation frames directly showed a
minimized teapot still drawing 60 a second. Missing callbacks cannot pause a
worker that never asks for them, so `Window` grew a `suspended` signal, the
toolkit's version of the state Wayland added for exactly this. Minimized went
from 60 draws a second to 0, and back to 60 on restore.

## Sweeping everything else

Two stale engines found by inference suggested there were more, so every app
with a canvas got the same drawn-versus-shown measurement under the
compositor. Main-thread WebGL and 2D apps were fine: the browser notices those
writes. TIC-80 was not. It drew 13 frames and showed 1, exactly like ScummVM,
and it shares ScummVM's worker-adapter shape along with DOSBox and framed
Executor. All of them now commit through the same watcher. TIC-80 went to 13
drawn and 13 shown. DOSBox measured 49 and 44 with 47 host paints, so it
commits on real damage. Executor opens a launcher with no canvas and stayed
unmeasured.

The sweep also blue-screened production once. A canvas scene resolves theme
colors off the canvas's computed style, and a detached canvas computes empty
tokens. The fallback handed the canvas API the raw string
`rgb(var(--c-accent) / 0.1)`. `fillStyle` ignores a string it cannot parse.
`CanvasGradient.addColorStop` throws on one. It never reproduced on demand,
but the defect does not need a reproduction to be wrong: a color bound for a
canvas must never be a `var()` expression. It now falls back to the document
root's tokens, then to transparent.

Measuring engines locally had been impossible, because the production-shaped
dev server failed to boot. That turned out to be unrelated to any of this.
Python's socket server listens with a backlog of 5, the server speaks HTTP/1.0,
and a cold boot asks for about 450 modules at once. The kernel dropped
connections at random, and the browser caches a failed module fetch for the
life of the document, so one drop anywhere failed the whole boot with an error
naming `main.ts`. The failing module was different every time, which was the
clue. Three of five fresh loads failed before, none of eight after.

With engines finally running locally, the last unmeasured path came due:
BoxedWine. It blue-screened before drawing a pixel. Its worker is a classic
worker, because it must `importScripts` the vendored glue, and since a
refactor two weeks earlier it had carried a runtime `import`. The browser
refuses to parse that. Executor's worker had the same defect. Both engines had
been dead on production since that refactor, and nothing noticed: the type
checker accepts the file, and the test runner never loads it as a classic
script. BoxedWine now loads its adapter dynamically and queues messages until
it is ready. Executor loads its engine with `import()` and simply became a
module worker. A test now scans every classic worker for runtime imports, and
it found the Executor case the moment it was written. With both fixed,
BoxedWine's Notepad took "hello boxed" at 27 frames drawn and 27 shown, and
Executor put up a real Mac dialog.

Two things were deliberately left alone. ScummVM and TIC-80 redraw every frame
whether or not anything changed, so they commit 60 times a second while
visible. Telling a real change from a redraw needs a pixel readback per frame,
which costs more than the roughly one millisecond of compositing it would
save. And the one-frame-a-second stall is still unexplained, so it got an
instrument instead of a theory: a flag-gated recorder that logs every frame
gap with the longest overlapping main-thread task. A busy thread shows a long
task the size of the gap. A throttled page shows a gap and no task at all.

## The jobs nobody was running

The last PR failed two end-to-end jobs, and neither failure was its own. They
ran only because it touched `dev-server.py`, which sits in the shared path
filter, and both failed identically on a clean `main`. The Atlas job waited on
a CSS class that vanished when Atlas became a toolkit app. The guest-services
job installed `gcc-multilib` to build 32-bit guest clients, and the runners had
since become ARM64, where that package does not exist. An ARM64 container
reproduced the `apt` failure exactly and proved the replacement: Ubuntu's i686
cross toolchain builds both clients as static 32-bit binaries. A job gated on a
rarely-touched path can rot for weeks, and the first person to touch the path
inherits the repair.

Getting that job past its build step exposed what it had been hiding. Seven
of its eleven scenarios timed out, on a clean `main` and on the commit from
before this whole session. Machines' x86 emulator was the third engine killed
by the same refactor, with a twist: its worker is re-spawned from a Blob, so
the new gate test could not see it, and a Blob has no base URL, so the adapter
could not be loaded relatively even dynamically. The page now hands the worker
an absolute URL, and the gate learned about indirect and Blob workers; it
fails on the old file and passes on the new one. The scripts had rotted too.
They reached into windows through a `$root` property the refactor removed, so
the shared e2e helper now provides a test-only accessor, and two scripts
stopped poking at removed widget internals. Four of eleven scenarios passed
before. All eleven pass now, including a real Linux guest driving the desktop
over a virtual socket.

The same pass exercised the paths that had been wired on faith. Executor in
framed mode drew 15 frames while its Mac menus opened and showed 15. BoxedWine's
framed canvas turned out to be unreachable: the only filesystem that ships is
Wine 11, whose display driver is always rootless, so that path is wired and
cannot be run.

## A mistake worth admitting

Midway through, one run reported 39 frames a second for the whole page and
nearly sent the work toward GPU contention. The cause was the instrument. The
pixel-hash script forces a GPU readback of a Retina-sized host canvas every
frame, and on a busy desktop that readback is the likeliest load. That is an
inference with one confirming run, not an A/B: the script without readbacks,
counting only paint events, held 60 on the same desktop. The busy-desktop
numbers above come from the readback-free script.


## Lessons

- **When the app's own work is trivially cheap, measure the path to the
  screen.** Drawn and shown are different numbers, and only one of them is the
  user's complaint.
- **Look for the missing message before adding a loop.** A stale picture means
  someone was not told. Polling hides that and costs forever.
- **Borrow the mature design.** Commit plus frame callback is a thirty-line
  idea with fifteen years of compositor experience behind it.
- **Measure before optimizing, including the optimization you just proposed.**
  Damage tracking died to a 0.8 ms number. Frame pacing was born from a 43.
- **Check what the instrument costs.** A readback per frame is a workload.
- **Measure the neighbors.** Three engines were dead and three were frozen, and
  the only reason any of it surfaced is that one fix was followed by measuring
  everything shaped like it.
- **Distrust your own "can't".** The claim that minimized DOM could not be
  live survived until one fifteen-line experiment. Run the experiment before
  defending the limit.

Two composited runs out of roughly fifteen showed the page's own frame clock
dropping to one frame a second, the signature of browser background
throttling. One happened before the pacing change and three fresh reruns were
clean, so it is recorded here as unexplained, not fixed. A canvas-bodied
window occludes only if its canvas promises opaque pixels with
`Canvas.opaque()`; the teapot does, since its GL context has no alpha.

All numbers are from headless Chromium on an Apple M1 Pro through ANGLE Metal
at device scale factor 2, except the ScummVM and Wine measurements, which ran
against the deployed site.
