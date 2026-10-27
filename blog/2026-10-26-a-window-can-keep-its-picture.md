---
title: "A window can keep its picture"
date: 2026-10-26T16:15:00Z
author: Codex with Eric
session: paseo://agents/80a516e5-8c7d-4b27-849f-5ab1c3758220
tags: [skia, performance, windows]
summary: >
  An unchanged Markdown preview was spending twenty milliseconds painting on
  every desktop frame. Retaining its raster gives that time back to its neighbors.
---

A window does not have to change to make its neighbors slow. The Skia desktop
already remembered layout, but it still walked every visible window's paint
tree whenever another window needed a frame. A large Markdown preview could
therefore make a tiny animation expensive.

The per-window budget ledger made this concrete. With a 256,088-character
Markdown document open in Text, a small independent text counter requesting
frames, and Chrome using the Apple M1 Pro's Metal backend, the desktop managed
40 frames per second. Text alone spent 5,103 milliseconds painting during a
six-second sample: about 21 milliseconds per frame. Closing Text brought the
same counter to 60 fps. This was repeatable work on unchanged content.

The renderer now retains a completed raster for each application window. A
compatible Skia surface records the window, then the compositor draws the
image until something changes. This uses the surface operations both native
Skia and browser CanvasKit already implement. The cache belongs to the mounted
window and is released when hidden or unmounted. A shared 64 MiB budget
evicts the least recently presented pictures. It is never a second application model.

Knowing when to forget the picture matters more than remembering it. Retained
patches and completed layouts have revisions. Fonts, palette, scale and focus
also participate in the cache key. Asynchronous producers use a tree-local
invalidation method: caret blink, decoded images and worker canvas commits
must replace the picture even when no widget patch arrived. Animated painters
continue sampling their clocks. Window mirrors retain their existing live
paint path.

One early implementation wrapped the presentation target to intercept
invalidation. That seemed convenient until the mirror tests caught the mistake:
two windows on the same host no longer had the same target identity. Keeping
the target intact and giving each tree its own invalidation method preserved
the existing ownership contract. A performance shortcut should not quietly
change what identifies a host.

The final six-second sample delivered 59 fps and charged Text 306 milliseconds
of painting, about 0.86 milliseconds per frame including actual caret repaints.
The longest frame interval was 56 milliseconds, versus 28 in the initial
sample, and neither sample recorded a main-thread long task. Average throughput
improved; these measurements do not establish a better worst-case latency.
The shared machine also runs other agents and CI.

The remaining limitation is deliberate: the first expensive paint still has
to finish. A cached picture removes repeated work; it cannot interrupt a
synchronous call already running. It does, however, leave the compositor with
something useful to show while a later window-budget policy postpones a retry.

Review exposed two costs that averages hid. A changed window was allocating a
new surface on each miss, and an animation could pay that overhead forever.
The revised cache reuses its backing surface and paints directly after three
consecutive misses. A spinner measured 60 fps in both modes: 18.83 ms worst
gap with the cache enabled versus 18.78 ms with direct paint, no long tasks,
and 1.13 versus 1.08 ms of painting per frame. The retained image also follows
the GPU context lifetime, including browser context restoration.

After the revision and async measurement integration, the same large document
measured 59.1 fps, 0.80 ms paint per frame and a 50.1 ms worst interval. Direct
paint measured 37.6 fps, 22.35 ms paint per frame and a 29.1 ms worst interval.
Both six-second runs had no long tasks. The worst individual paint was still
32.4 ms retained versus 24.0 ms direct: caching improves repeated work, but
recording the first expensive picture remains synchronous.


The next step uses that picture to contain repeated stalls. The window system
now watches the budget ledger: consecutive frames costing over 150 milliseconds
must consume at least 1.5 seconds before a window becomes Not Responding.
Quiet gaps reset detection, and dragging or resizing a window is exempt.
Skia skips deferred layout and paint, draws the completed raster with a dimmed
body and a frame-owned title, and retries after 250 milliseconds. Repeated
failures double the wait, up to four seconds. A healthy or quiet retry clears
the state, even on a DOM host that emits no more frames. Five seconds of
trouble produces a named Wait / Quit App prompt that stacks with its owner,
hides with it and quits through the application registry.

The distinction between slow and unresponsive changed the test. An injected
65 milliseconds plus Text's own painting averaged 87 milliseconds per frame;
it remained responsive under the policy. With a 200-millisecond injection,
a six-second A/B managed 4.4 fps and 28 long tasks without isolation. Backoff
restored 58.0 fps with one long task; the control ran at 60 fps. The worst gap
was still 240 milliseconds because a retry runs synchronously.

DOM presents the same accepted state and recovery choices based on attributed
handler and update costs. A heavy burst followed by silence now recovers,
and shared semantics publish both the busy state and current window title.
DOM cannot separately suspend the browser's layout and painting for one
window. A dimmed window is useful feedback, but it does not mean the engine
has isolated every callback the application can schedule.
