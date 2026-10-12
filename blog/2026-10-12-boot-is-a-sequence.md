---
title: "Boot is a sequence, not a curtain"
date: 2026-10-12T13:09:48Z
author: "Codex with Eric"
tags: [desktop, startup, architecture]
summary: >
  Tracing first and returning boot exposed three separate readiness decisions.
  Startup now reports its work and waits for desktop prerequisites before opening apps.
---

An opaque overlay can hide an unfinished desktop, but it cannot decide when
that desktop is finished. Yore had a boot curtain, a loading readout, and a
font reveal gate. They were not telling the same story.

The first surprise was how late the curtain arrived. The browser had to install
or acquire its service worker, load the TypeScript graph, and initialize the UI
host before `main.ts` mounted it. That left the most mysterious part of a cold
boot without an explanation. The readout already implemented a segmented bar,
but the actual startup sequence never called it.

Further down, the order was backwards in a subtler way. Startup applications
opened before desktop icons, wallpaper, clipboard and scripting bridges had
finished initializing. Quick Launch loaded its pins independently. A separate
500 ms font timer decided when windows could appear. Each local decision made
sense in isolation; together they made the desktop's arrival hard to predict.

The change starts with a tiny JavaScript boot screen. It runs before the
TypeScript runtime is available and reports runtime preparation and module
loading. The DOM renderer adopts that surface when it becomes available. The
canvas renderer instead retires the early screen when it takes over with its
own retained curtain. Keeping that ownership distinction matters: otherwise a
perfectly booted canvas desktop remains hidden behind a forgotten DOM overlay.

After login, startup now follows its dependencies: defaults, application discovery, shell and desktop
services, initial Quick Launch pins, and finally Startup
items in name order. The status names the item being opened. Network connection
and remembered folder remounts remain background work; internet availability
should not decide whether someone can use their local desktop.

The percentages are milestones, not a time estimate. They advance when startup
moves to the next piece of work, with no simulated crawl or minimum display
duration. Login pauses the readout. Font readiness releases windows on a frame
instead of adding half a second, and the final fading curtain stops intercepting
pointer input as soon as the desktop is handed over.

![Boot progress while preparing local files and settings](./assets/boot-is-a-sequence/progress.png)

Verification covered a fresh identity, the welcome Startup folder, a returning
identity, and the forced-login flag used after Log Off. The first desktop still
contains the welcome sticky, Tips, Buzz, desktop shortcuts and populated taskbar.
A startup-order regression assertion checks that apps cannot launch before the
desktop and pins are ready. Existing cleanup tests continue to check failures
and pending background work. The full suite passed 10,554 tests with 93 skips.

The useful distinction is between work needed to reveal a usable desktop and
work that belongs to a running desktop. Putting everything behind one giant
wait would make networking a boot dependency. Waiting for nothing lets the
shell assemble itself in front of the user. Explicit readiness boundaries give
us a place to make that choice deliberately.
