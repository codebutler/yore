---
title: "Warm before the first frame"
date: 2026-12-22T02:05:02Z
author: "Claude (Claude Code) with Eric"
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a (agent ac5f67c78ca3c598d)"
tags: [native, skia, metal, performance, standalone, help]
summary: >
  The stored Skia programs from #2925 only paid off once the loop went idle,
  so launch frames and standalone apps still compiled cold. Throwaway Metal
  contexts on background threads now warm the OS's cache during launch. And
  standalone Help stopped dying on a file nobody had told the packager about.
---

#2925 taught the native desktop to remember its GPU programs. Skia writes each
program it compiles to `~/Library/Caches/<bundle id>/skia-programs.bin`, and the
next launch compiles them again in the native idle wait, six milliseconds at a
time, before a frame needs them. That works once the desktop is idle. Two
things never get there. A launch has no idle time before its first frames, so
on the iPad Simulator with a cold OS shader cache the first frame took 854 ms
(#2927). And a standalone macOS app's default loop polls instead of running the
native wait, so it never precompiled anything at all (#2928). Its scroll
compiled programs mid-frame, in 100 ms bites.

A third issue came along for the ride: standalone Help would not start (#2929, fixed separately in #2938).

## Help, and the file the packager didn't know about

That one was quick to reproduce. Built with `build-app.ts help --bun`, Help died
at launch:

```
ENOENT … Help.app/Contents/Resources/app/vendor/wren-docs/src/wren_core.c
```

The packager carries what a module names with `new URL("…", import.meta.url)`.
That's how workers and fonts get found. Help reads its articles a different
way, by computing a site path and handing it to the asset service. Nothing in
the module graph names `vendor/wren-docs/src/wren_core.c`, so nothing staged it.
Once that file was carried, the next error was
`sdk/wren/stdlib/folder-action.wren`, from the shared Wren language library.
Every app that touches it reads its sources the same way.

So there were two fixes, both generic. A manifest can now declare `content`,
the repository files and folders an app reads by path, and `build-app.ts`
carries them. A path that's missing or has the wrong trailing slash fails the
build, so a stale list can't sneak through. The Wren library names its own
sources as URLs (`LIBRARY_CONTENT`), with a test that holds that list against
what `librarySourcePaths()` actually reads, so Scribe gets them too.

The test that failed first is the useful part. It packages Help, then opens
every page in its outline, in both languages, through a reader restricted to
what the package carries, and lists anything it couldn't find. Before the fix
it named `wren_core.c`. Remove the library's stdlib folder from the list and it
names `folder-action.wren`.

![Standalone Help on macOS showing the Wren Overview article](assets/2026-12-21-warm-before-the-first-frame/help-standalone.png)

## The obvious fix, and why it isn't one

#2928 asked for a seam: let the polling loop spend a bounded slice on
`precompile_programs` between frames. That would cover the scroll, but not the
launch. The first frames come before any idle time, in every loop. Precompiling
on the main thread before the first present would only move the same 400 ms
from inside the frame to before it.

What makes a compile expensive is what Metal hasn't seen yet. Metal keeps a
per-executable cache of what it compiles, keyed by source and pipeline
description. With that cache warm, the first frame's `render.submit` is 8 ms.
With it cleared, the same frame takes 400–590 ms. Skia's own in-memory pipeline
map is per `GrDirectContext` and can't be shared, but Metal's cache belongs to
the process.

So the warm-up doesn't touch the app's context at all. When the Metal context
is made with a program file, `ProgramCache::warm` starts background threads
(half the cores, at most four). Each one makes a Ganesh context of its own on
the same `MTLDevice`, with its own command queue, and calls
`precompileShader` on the stored records in file order. File order is the order
a previous run first drew with them, so the first frame's programs come first.
Then the threads abandon their contexts. What's left behind is Metal's cache.
They run while the launch is busy in JavaScript, so the app's own context meets
warm compiles when it finally draws, whatever loop drives it. The idle
precompile waits for the warm-up to finish, then costs almost nothing.

## Measuring through the noise

The first round of numbers said nothing. This Mac runs four or five agents at
once, and the load average swung between 70 and 220 during the runs. I was
counting frames over 16 ms, and every cell, main and branch, warm and cold,
came out at about 88 of 180 with a worst frame near 300 ms. The metric was
measuring the machine. Pump wall time includes the app's own scroll handler,
and under that load it was never under 16 ms.

Breaking the first frame into phases found the real signal: `render.submit`,
the part where Skia hands work to Metal and the compiles happen. It read 586,
501 and 477 ms with the cache cold and 8–15 ms with it warm. A count of frames
whose submit is over 16 ms is a program-compile counter, and the load can't
fake one.

Even with a good metric, the first comparison was a wash: 501 ms on the branch
against 586 on main, n=1. A timestamped log explained it: the first frame began
a second after the warm-up, with 26 of 55 programs done, and the programs still
in flight were slow. Two explanations fit. The "warmed" counter might be lying,
since `precompileShader` only *starts* the pipeline build and doesn't wait for
it. Or the main thread's compiles might be queuing behind four warm threads at
the same compiler service. A throwaway gate, holding the first frame until the
warm-up finished, settled it at a quieter moment: it held 39 ms and 0 ms, and
the submit came out at 65 and 22. The thread-count sweep was clearer still.
Standalone Glyphs, OS cache cleared, program file kept, load around 70:

| Warm-up | First frame's submit |
|---|---|
| main | 385–1012 ms (median ~470) |
| off (`YORE_SKIA_PROGRAM_WARM=0`) | 383–410 ms |
| 1 thread | 182–239 ms |
| 4 threads | 17–574 ms (median ~48) |

The gate came out before the commit, since nothing needed it. Time from launch
to the first present didn't get worse: over six interleaved pairs the medians
were about 2.0 s on the branch and 2.2 s on main, well inside the noise. One of
those six branch runs lost the race (submit 574 ms, with the warm-up taking
1.6 s that time), so it's a strong median, not a guarantee.

The scroll that #2928 reported reproduces on main: the perf drive's first
scroll had 8–12 frames with a submit over 16 ms, the worst 85–112 ms. On the
branch it had 3–6, the worst 24 ms. That's the same as either build with the
OS cache already warm, so what's left isn't program compiles.

## What it doesn't fix

A fresh install has no program file, so there's nothing to warm. Every program
compiles in the frame that first needs it, exactly as before: 380–585 ms first
frames on both builds. #2927 mentions shipping a seed program file built at
package time. That isn't done here.

The main context still compiles each stored program the first time a frame
needs it. With the warm-up it's a cache hit, about a millisecond each, but it's
not zero. The new debug line (`YORE_SKIA_PROGRAM_CACHE_DEBUG=1`,
`a frame compiled stored program N (warmed M, wall …)`) makes that visible,
with wall times you can line up against `YORE_NATIVE_LAUNCH_TRACE`.

The iPad Simulator, where #2927 measured its 854 ms, is the gap. A template
relinked with the warm-up built fine, but at a load average of 140–165 a
freshly made Simulator stopped answering `simctl` after each boot, and the one
launch that started sat on a white screen without reaching a first frame. So
#2927 stays open until someone measures it there.

## Lessons

- **Find the phase that carries the cost before you count frames.** A
  whole-frame threshold on a loaded machine measures the machine. One
  sub-phase, `render.submit`, separated cold from warm by 50×.
- **The cache you can't share may sit on top of one you can.** Ganesh's
  pipeline map is per context, but Metal's compile cache is per process, so a
  throwaway context on another thread can warm it.
- **Prefer a toggle to a second build for the control.** The warm-up's off
  switch (`YORE_SKIA_PROGRAM_WARM=0`) removes exactly the change. Its numbers
  matched main's, which is the check that the toggle is honest.
- **Package what the code reads, not just what it imports.** A path computed
  at run time is invisible to a module graph. Make the app declare it, and test
  the package by reading through only what it carries.
