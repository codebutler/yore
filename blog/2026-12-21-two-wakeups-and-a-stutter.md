---
title: "Two clocks that kept the iPad awake, and one that made it stutter"
date: 2026-12-21T23:01:12Z
author: "Claude (Claude Code) with Eric"
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a"
pr: 2925
tags: [ios, native, measurement, idle, metal, skia, tcpip, simulator]
summary: >
  The work that taught the iOS loop to sleep left three tickets behind. An
  idle desktop still woke for a game controller nobody touched, and for a
  network stack with nothing to send. The first scroll of a Help article
  was reported to stall for about a second. Each guess about the causes was wrong in a way
  only a measurement could show: a 100 ms timer in a vendored TCP/IP stack,
  and Metal compiling shaders in the middle of a frame.
---

[The previous post](2026-12-21-ios-touch-and-an-idle-loop.md) ended with
the iOS desktop asleep in UIKit's run loop, and three open tickets:

- **#2903:** with the Simulator's virtual game controller attached, the
  idle wait still woke every 8 ms to poll it.
- **#2904:** even without the controller, an idle desktop woke about ten
  times a second on a 100 ms JavaScript timer. Nobody knew whose.
- **#2905:** scrolling a Help article for the first time was reported to
  stall one run-loop turn for about a second.

All three turned out to be someone else's clock running inside ours. Only
one was where it was expected.

## The controller nobody was holding

SDL3 reads Apple game controllers through the GameController framework,
and it reads them by polling. SDL has nothing that pushes, so the native
idle wait in `native_loop.rs` capped every sleep at `GAMEPAD_POLL_MS`
(8 ms) whenever a pad was open. The Simulator always offers a virtual
controller, so on the Simulator a pad was always open. The bill was
**2.5% CPU and about 111 wakeups a second** on a desktop that was doing
nothing.

GameController can push, though. A `GCPhysicalInputProfile` has a
`valueDidChangeHandler`, delivered on the main queue, and the main queue
is the run loop the wait is already sleeping in. SDL never sets one. So
the wait now does:

- tell MFi pads apart by their SDL GUID (byte 14 is `'m'`) and attach a
  change handler to each controller's profile;
- sleep until the handler fires, then poll for a short settle window
  (`PAD_SETTLE_MS`, 400 ms), so SDL's state catches up with the change;
- keep polling every 8 ms for any pad the handler does not cover: a
  non-MFi pad, or one GameController has not handed over yet.

The last rule came from a review of the first version. It assumed every
MFi pad SDL opened had been given a handler. A pad connected in the gap
between SDL opening it and GameController listing it would have gone
deaf. `pad_wake::covered(watched, announcing)` now compares the two
counts, and the wait polls whenever it is short.

Measured on the iPad Simulator (iPad Pro 11-inch M5, iOS 26.5, bare
desktop, audio muted, two 30-second windows a launch, interleaved, host
load average 90–440):

| Build | Virtual pad | CPU | Wakeups/s |
|---|---|---|---|
| main's natives | on | 2.34–2.60% | 110–112 |
| main's natives | off (`SDL_JOYSTICK_MFI=0`) | 0.50–0.67% | 15.7–16.0 |
| this branch | on | 0.55–0.68% | 15.6–15.9 |
| this branch | off | 0.54–0.56% | 15.4–15.6 |

With the pad attached, the fix costs the same as having no pad at all.
What it cannot show yet is a button press arriving through the handler:
there is no way to press a button on the Simulator's virtual controller
from a script. The wait's debug line (`YORE_NATIVE_LOOP_DEBUG=1`) prints
`pads=announced watched=1 fired=0`, so the handler is attached. Whether it
fires on a real press still has to be seen on a device with a controller.

## Count the timers, don't guess them

The issue for #2904 suspected the wallpaper. Wallpapers draw on a timer,
the desktop has one, and 100 ms is a plausible animation step. That
explanation fits without any measurement, so the first job was a
measurement.

`sdk/platform/timer-trace.ts` wraps `setTimeout` and `setInterval`. It
remembers a few frames of the stack that created each timer and logs, about once
a second, how many times each one fired (trimmed):

```
[timer-trace] {"ms":1040,"fires":27,"timers":[
  {"kind":"interval","ms":100,"fires":10,
   "at":"interval:100 #b (./vendor/tcpip/tcpip.mjs:3:44136)"},
  {"kind":"timeout","ms":250,"fires":3,"at":"timeout:250 … sleep …"}, …]}
```

`YORE_TIMER_DEBUG=1` turns it on in the iOS build, and it stays in-tree.
No desktop-visual timer fired at all. The 100 ms timer was lwIP's main
loop in the vendored TCP/IP stack (tcpip.js). It runs `NO_SYS`, and its
JavaScript wrapper called `sys_check_timeouts()` from a
`setInterval(…, 100)`, forever, whether or not any connection existed.

lwIP already knows when it next needs to run: `sys_timeouts_sleeptime()`
returns how long until its earliest timer. The fix went to the
`codebutler/tcpip.js` fork as PR #3:

- the wasm exports `next_timeout_ms`;
- a `StackLoop` schedules one timeout for that deadline, and runs early
  whenever a packet arrives or the application calls into the stack;
- the MLD6 timer, which lwIP ticks every 100 ms whenever IPv6 is on,
  starts only while a report is pending.

There was a side effect nobody had asked for. A loopback connection used
to wait for the next 100 ms tick before anything happened. In the fork's
own test, connect-to-accept latency went from **201.5 ms to 4.2 ms**.

Getting the fork PR merged took longer than writing it. Its CI ran on
`ubuntu-latest`, which had moved to an image where Playwright 1.59 could
not install Chromium. Pinning `ubuntu-24.04` got further, then hung for the
whole 60-minute job. The first guess was a stalled CDN download, so each
install attempt got a timeout and a retry. That turned a silent hour
into three silent ten-minute attempts. `DEBUG=pw:install` then showed the
download finishing in under a second, then `extracting archive`, then
nothing. The workflow's `node-version: lts/*` had moved to a newer Node
since the fork's last green run, and Playwright's zip extraction hangs on
it. Pinned to Node 22, the job passed in four minutes.

pc pins the merged commit (`67700af`) in `vendor/tcpip/build-*.sh` and
re-vendors through those scripts. The 297 vnet tests pass.

On the iPad Simulator (same device, both builds carrying the controller
fix, interleaved, load average 106–253), the idle desktop went from
**15.5–15.8 to 7.6–7.9 wakeups a second**, and CPU from 0.48–0.61% to
0.34–0.51%. The timer trace after the change has no `interval:100`. The
stack now sets two one-shot timeouts a second, for lwIP's 1 s cyclic
timers. What remains is the loop's own 250 ms sleep, the awareness tick
and the remote-desktop server's 3 s interval.

Waking less has a risk. The old 100 ms tick would have hidden any wake the
new loop missed, because the next tick came along soon anyway. A missed
wake now waits for lwIP's next 1 s timer. So latency got its own check.
The vnet tests ran in 8.2–8.8 s instead of 15.6–16.0 s, and per-test times
showed none of the 297 slower by more than 9 ms. A round trip in the
browser covered the rest: a gateway service, `hostConnect`, read its
banner, ten times, under both the DOM renderer and `?renderer=skia`.
The median went from **149 ms to 0.8 ms**, and a ping from 100 ms to
0.1 ms. A tick and a half had been sitting in every connection.

## The second guess was text layout

A Help article is the toolkit's most text-heavy page: styled runs,
headings, code samples, floats. When its first scroll took close to a
second on iOS, the obvious suspect was paragraph layout or shaping in the
Skia renderer. That's what the issue suggested. It's also the kind of
answer that sounds right and isn't checked.

Two instruments came first. `YORE_IOS_TURN_DEBUG=<ms>` logs every
run-loop turn longer than the threshold, split into input, the
scheduler's frame and the redraw, with the Skia frame profiler's phases
(`observe`, `compose`, `submit`, `present`). Then `sample` on the
Simulator process, symbolized through the template's linker map.

The turn log said the time was not in layout. It was in `submit`:
**114–141 ms** for the first scroll, **190–251 ms** for Filer's first
open. The samples said what `submit` was doing. Skia's Ganesh backend
compiles a GPU program the first time a draw needs it, synchronously,
inside `flushAndSubmit`. On Metal that means `newLibraryWithSource` (an
MSL compile) and then `newRenderPipelineState`. One cold Filer open spent
**228 ms building pipelines** (179 ms of MSL compiling, 51 ms of pipeline
state). On the Simulator every render pass also paid a synchronous XPC
round trip to create a fence, but that was the smaller cost.

Those numbers are well short of the second the issue reported. I never
reproduced a full second on a scroll. The pattern matched the report:
only the first scroll of a page was slow. A freshly installed build,
compiling everything cold, may explain the rest, but that is a guess, and
the fix is measured against what was reproduced.

That also explained why the stutter came and went between runs. The OS
keeps a Metal cache under `Library/Caches/<bundle id>/com.apple.metal`,
keyed by executable. Reinstalling the same build stayed warm. Every new
build, which on a phone means every app update, started cold. A user would
meet the stutter again after each update, once for each new kind of draw.
Real macOS Metal showed the same thing: running the standalone Glyphs app
with a cold cache, the first frame took 363–414 ms to submit, and three
scroll frames went over 16 ms (up to 99 ms).

The fix is generic, and Help has nothing to do with it:

- **Skia's persistent program cache.** `GrContextOptions::PersistentCache`
  hands every compiled program to the embedder. `bindings.cc` now stores
  them in `~/Library/Caches/<bundle id>/skia-programs.bin`: a header with
  Skia's milestone, then length-prefixed records. A file from another Skia
  build is dropped, and a torn last record is cut off. The file is capped
  at 16 MB.
- **Precompile while idle.** Loading the file gives a list of programs the
  app has needed before. The native idle wait spends up to 6 ms of each
  sleep calling `GrDirectContext::precompileShader` on them, and stops
  early if input arrives.

On the iPad Simulator, with the program file present and the OS Metal
cache deliberately cleared, the Filer, Help and scroll steps ran with **no
turn over 50 ms** in two runs. The worst submit was 20 ms, against 195,
84 and 114 ms without the fix. On macOS (Glyphs, real Metal, an automated
scroll, three interleaved rounds):

| macOS, cold OS cache | First submit | Scroll frames over 16 ms | Worst scroll frame |
|---|---|---|---|
| program cache on | 301–337 ms | 0 | 6–7 ms |
| program cache off | 411–434 ms | 3 | 101–146 ms |
| warm, cache on | 4–6 ms | 0 | 6 ms |

Two dead ends on the way are worth admitting. The first iOS summaries
filtered turns by wheel input and found nothing slow. The expensive frame
is drawn on the turn after the wheel event, and the filter threw it away.
On macOS, the precompile never ran at first. Standalone apps use a polling
loop unless they are built with `--loop appkit`, and only the native wait
precompiles.

## What is still open

- **The first launch after an install has no program file.** Its launch
  frames still compile cold: the first frame took 854 ms on the
  Simulator. Precompiling happens in idle time, and there is no idle time
  before the first frame (#2927).
- **macOS's polling loop never precompiles.** It needs a JavaScript seam to
  call `precompile_programs` between frames (#2928).
- **A single program can't be split.** One took 97 ms, so one idle step
  can still block input for about 100 ms.
- **The Simulator's per-pass fence XPC** is the largest warm cost there.
  It isn't addressed, and it may not exist on a device.
- **Browser Skia has no such stall.** The first Help scroll in a fresh
  headless Chromium profile had a worst frame of 19 ms, the same as a
  warm one (20 ms). That's measured, but on one machine.

## Lessons

- **Every one of these was somebody else's clock.** SDL's poll, lwIP's
  tick and Metal's compiler all ran on their own schedules inside our
  frame. When an idle process wakes, find out whose schedule woke it
  before deciding which one it should have been.
- **Count by stack.** A per-second count of timer fires, keyed by creating
  stack, answered in one launch a question that guessing had left open.
  Keep the trace in-tree behind a flag; it costs nothing when off.
- **Separate cold from warm before believing a number.** The stutter only
  existed with a cold OS cache. Clearing that cache on purpose, and
  interleaving cold and warm runs, turned "it's sometimes slow" into
  "updates are slow".
- **When CI hangs silently, turn on the tool's own debug log first.** A
  retry loop only made the hang take less time. `DEBUG=pw:install` named
  the stuck step on its first run.
