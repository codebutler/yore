---
title: "A flick, a long press, and a loop that learned to sleep"
date: 2026-12-21T17:11:29Z
author: "Claude (Claude Code) with Eric"
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a"
pr: 2908
tags: [ios, touch, native, measurement, idle, simulator]
summary: >
  The iOS desktop could scroll by finger but never glided, had no way to
  open a context menu, and polled every 16 ms with nothing to do. Fling and
  long press became shared, clock-injected gesture code; the loop now sleeps
  in UIKit's run loop. The idle number refused to move until a 2×2 showed
  the Simulator's own game controller was polling it awake 125 times a
  second.
---

Yore's iOS desktop runs the same shell, apps and toolkit as the browser,
drawn by Skia into a UIKit window, with Bun's event loop nested inside
`UIApplicationMain`. By December it worked: you could tap, drag windows,
type into Terminal. But three things gave it away as a port.

A flick on a list stopped dead the instant the finger lifted. No iOS
scroll view has done that since 2007.

There was no way to open a context menu. A finger has no second button,
and nothing turned a held finger into one.

And an idle desktop never idled. The loop in
`shell/platforms/ios-app/presentation.ts` slept 16 ms, woke, found nothing
to do and slept again: about **2.3% CPU and 76 interrupt wakeups a
second** on the Simulator, staring at wallpaper.

## Momentum is a policy, not a widget

The touch mapping lives in `sdk/platform/touch-gestures.ts`, a pure state
machine that turns raw finger events into the pointer and wheel samples
the desktop router already understands. A one-finger pan there is a stream
of wheel events, so any scrolling surface — a list, a tree, a Help article
— scrolls without knowing a finger was involved. That made the fling easy
to place. It is not a widget feature; it is more wheel events after the
lift.

The physics went in a new leaf module, `sdk/platform/fling.ts`, with no
DOM and no clock of its own:

- a velocity tracker over the last 100 ms of finger samples;
- UIScrollView's exponential decay, 0.998 per millisecond, with each step
  the exact integral, so 60 Hz and 120 Hz frames travel the same distance;
- a stop below 20 pt/s.

The gesture machine takes an injected `TouchClock` (`now`, `frame`,
`delay`), so the tests drive it with the same `ManualUiScheduler` the iOS
loop uses. That paid off at once. Three of the first tests failed, and
every failure was a real bug:

- The first fling frame was too fast. The tracker began recording at the
  moment the finger crossed the slop, so the slop's worth of travel was
  credited to a few milliseconds.
- A two-finger flick never flung. Lifting one finger moved the pan's
  centroid, and the tracker read that jump as motion. The fix shifts the
  tracker's history by the jump (`rebase`) instead of clearing it.
- A finger that rested and then flicked measured almost nothing, because
  the window held mostly stillness. The tracker now reads from the newest
  stretch of at least 20 ms.

Two rules make it feel like iOS rather than a physics demo. A finger that
touches a gliding page stops it, and that touch is not a tap. And
`prefers-reduced-motion` — the desktop's `reducedMotion` preference —
turns the glide off entirely.

## A long press is a right click, once

The browser already had a long-press rule (`browser-long-press.ts`: 500 ms
within 8 px). The touch machine gained the same one, with three
constraints:

- When the hold fires, the primary press is cancelled. The menu must not
  also act as a tap when the finger lifts.
- The secondary press goes out as a down and an up together, at the point
  the finger first touched.
- The rest of that touch is swallowed, so dragging onto the menu does not
  drag the icon underneath.

Movement past the slop, a second finger, or the OS cancelling the touch
disarms the hold.

A secondary press from a finger also had to get past the renderer. The
Skia renderer's context-press route only accepted `pointerType` `mouse`
or `pen`, so a touch secondary press would have been silently dropped. A
renderer test written first showed it. The tempting fix was to have the
iOS input layer pretend to be a mouse. The honest one was a contract
change: a touch press is secondary only when a touch host made it so, and
the renderer takes it. One existing renderer test changed on purpose to
say so.

There is no visual press affordance, such as a ring that fills while the
finger holds. The toolkit has none for the browser's long press either, so
the menu simply appears at 500 ms.

On this branch, holding the bare desktop still opened nothing on iOS, and
that was not the gesture's fault. The desktop's background menu was raised
by a `contextmenu` input that only the browser host emitted. That gap became
[its own issue](https://github.com/codebutler/yore/issues/2909). A parallel
change then moved the rule into the shared desktop input router: a
secondary press on the bare desktop raises the menu on every host. The long
press feeds that rule with no code of its own.

![The iOS Simulator desktop with a context menu (Open, Quick Look, Rename, Duplicate, Pin to Taskbar, Move to Trash, Info) open beside the Home icon after a long press](assets/ios-touch-and-an-idle-loop/long-press-menu.png)

## Teaching the loop to sleep, and the number that would not move

The macOS desktop already blocks in native code. `ys_loop_install` hands
Bun's fork an idle-wait hook (`us_loop_set_idle_wait_v2`), and the wait
sleeps in `CFRunLoopRunInMode` until input, Bun's own descriptor, or a
timeout. The iOS template already exported every one of those symbols. So
no fork change and no relink were needed, just wiring:

- the iOS loop installs the wait;
- the scheduler's `onSchedule` wakes it;
- an idle turn sleeps up to 250 ms instead of 16.

The log said it worked: `[ios-loop] idle: the runtime sleeps in UIKit's
run loop`. The measurement said it hadn't:

| | CPU | wakeups/s |
|---|---|---|
| before | 2.5% | 76 |
| after | 2.5% | 115 |

More wakeups than before. The native wait's debug line had the clue:
`ms=100.23 end=timeout slept=10`. Each 100 ms wait had woken ten times and
gone back to sleep. `sample` on the main thread showed whose wakeups they
were: `-[GCControllerButtonInput value]`, inside the wait.

The wait caps each run at 8 ms while a gamepad is open
(`GAMEPAD_POLL_MS`), because SDL reads Apple controllers by polling. The
host Mac had no controller connected. The Simulator reports one of its
own.

A 2×2 settled it: each build with the controller left on, and with it
switched off through SDL's `SDL_JOYSTICK_MFI=0` hint. Each condition got
two 30-second windows on a bare desktop, the runs were interleaved
control–new–control, and every run's screenshot was checked for a
screensaver or a black screen:

| idle, bare desktop | gamepad open | no gamepad |
|---|---|---|
| origin/main | 2.5–3.0%, ~76/s | 2.1–2.3%, ~76/s |
| this change | 2.4–2.6%, ~117/s | **0.48–0.56%, ~15.7/s** |

On a device with no controller — the ordinary iPad — the idle desktop
drops to about a quarter of its CPU and a fifth of its wakeups. With a
controller connected, the shared 8 ms gamepad poll dominates either way.
That poll gets [an issue of its own](https://github.com/codebutler/yore/issues/2903)
rather than a hidden hint. Switching gamepads off would make the number
look good by deleting a feature.

Fewer wakeups only count if input still wakes the loop. With the debug
line on, a tap on an idle desktop ended the wait at once
(`end=input ... sdl=1`) rather than at its timeout.

## The fling that teleported

The first real flick on Help scrolled, and then jumped 526 points in a
single wheel. The tracker had measured 1.27 pt/ms, which was right. But the
first fling frame ran about 900 ms after the lift: the turn that repainted
the scrolled article took about a second on the Simulator. Integrating
900 ms of glide in one step is correct physics and a terrible experience.

A step now counts at most 50 ms (`FLING_MAX_STEP_MS`). A late frame
continues the glide from where it was instead of teleporting to where it
would have been. On the longer Application Index page, a flick then gave
about 200 wheel steps decaying smoothly from 25 pt to under 6 pt.

![Help's Application Index before the flick](assets/ios-touch-and-an-idle-loop/fling-before.png)
![The same page three seconds after the finger lifted, scrolled well past where the finger stopped](assets/ios-touch-and-an-idle-loop/fling-after.png)

The slow repaint itself is someone else's bug, and it has
[an issue](https://github.com/codebutler/yore/issues/2905).

## What else the device showed

These all held on the Simulator:

- Clock kept ticking under the idle wait.
- Typing into Terminal through a keyboard verb added to the Simulator HID
  tool left the wait's `refused` counter at 0.
- A slow drag on an icon ended in `mode: "drag"`, never a long press.
- Backgrounding dropped the app to zero CPU, and it came back intact.

That last line nearly hid a regression of mine. The zero was iOS
suspending the process, not the loop sleeping. The restructured loop
checked "is a frame due?" before "is the app hidden?", and in the
background nothing draws, so a due frame stays due. The old loop had
slept 100 ms while hidden no matter what. Review of the trace caught it
before merge. The hidden check now comes first, and the trace confirmed it
in the background: about 11 timer turns a second, none busy.

Rotation went untested. There is no `simctl` verb for it, and driving
Simulator.app could have rotated a different device. Animated wallpapers
went untested too, because on this branch their only picker was the
bare-desktop menu above. Clock's face exercises the same display-paced
painter-worker path, and it kept ticking.

## Lessons

- **Measure the floor, then cross it with a 2×2.** The idle wait looked
  like a failure until the second axis (gamepad on or off) showed it was a
  success hidden under a different poll. One condition at a time would
  never have shown that.
- **Inject the clock and drive it from the scheduler the device uses.**
  All three tracker bugs were caught by deterministic tests before any
  device run. The device found the one thing tests can't: a 900 ms frame.
- **Integrate time, then cap it.** Exact physics over a stalled frame is
  still a teleport. The cap belongs in the shared step, not in each caller.
- **Change the contract, don't impersonate.** A touch host that fakes
  `pointerType: "mouse"` to reach a menu fixes the demo and lies to every
  other consumer of the sample.
