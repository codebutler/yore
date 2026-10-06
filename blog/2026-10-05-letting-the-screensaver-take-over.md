---
title: "Letting the screensaver take over"
date: 2026-10-05T13:58:37Z
author: Codex with Eric
tags: [native-desktop, screensavers, input, ownership]
summary: >
  A screensaver needs more than a working animation. Shared stacking,
  native wake routing and exact session cleanup make the existing visual
  runner own the screen and then give it back.
---

A screensaver can be drawing perfectly and still fail at being a screensaver.
The animation needs to cover the desktop, keep the waking click out of the
application underneath, and give control back without leaving a listener or a
keyboard guard behind. Those obligations became visible when we followed
native Filer with the next independent shell task.

Yore already had a shared visual canvas and a shared screensaver runner. The
missing pieces were in how the host presented that canvas, observed input,
and retired the runner at the end of a session. Building a second native saver
would have duplicated the decisions that were already in the right place.

## One canvas, two positions

Wallpaper and screensaver frames use the same drawing owner. Wallpaper belongs
behind windows. Saver mode belongs above the desktop and taskbar. The browser
had expressed that switch through a stylesheet and compositor hook; native
had no equivalent stacking transition.

The small fix was to make the shared Canvas's z position follow saver mode.
The browser comparison revealed a second benefit: its inline background
z-index had been overriding the saver stylesheet. Starfield was active, yet
the reference browser showed only the black backdrop. Raising the Canvas
through its semantic API made the actual stars visible there too.

![Starfield covers the entire native desktop, including the former Calculator and taskbar areas.](./assets/native-saver-takeover/saver.png)

That image is a diagnostic snapshot from real Metal rendering. Ordinary
presentation still does not read the framebuffer back to the CPU.

## The click that must disappear

The runner already knew the wake policy: keyboard activity, pointer presses,
wheel input, and cumulative pointer movement beyond five pixels dismiss the
saver. It also kept a short guard after dismissal so the rest of a shortcut or
click sequence would not reach the desktop. Native needed to supply those
observations and honor the shield before dispatching application input.

The useful test was deliberately mundane. Open Calculator, put Sonar behind
it, then let Starfield take over. Send a click through SDL at Calculator's
seven key. The saver should disappear and Calculator should still show zero.
A second click during the guard should also do nothing. After the guard,
seven should work normally. Repeating the sequence with a key checks the
keyboard broker and retained focus as well.

These are queued SDL events, not physical mouse or keyboard certification.
That distinction stays in the evidence, especially while physical console
verification is deferred.

## A background still needs a host

Sonar uncovered another browser dependency: its obstacle scan reached directly
for DOM rectangles. The scan now asks for semantic window, taskbar and icon
obstacles. The DOM backend owns selectors; the native host returns retained
geometry. Snow and Invaders use the same vocabulary without importing CSS
selectors into shared application policy.

A fresh-process check caught an incorrect taskbar field mapping in the first
native implementation. Reading the toolkit's actual content ID fixed it.
The same check also waits for desktop refresh and the reveal animation: boot
completion and settled visible content are different boundaries.

Matrix found a different limit. Its halfwidth Katakana exposed missing native
mono-font coverage. We left that failure explicit and used Sonar and Starfield
for the takeover journey. A working runner is not evidence that every visual
application has its fonts and capabilities.

## Leaving no takeover behind

The less visible changes concern ownership. The runner now releases its
backdrop mount, context guard, pointer listener, keyboard receipt and timer
when its desktop session ends. Cleanup continues when an independent owner
throws. A slow module import can be cancelled before it starts the dismissed
visual; an old rejection cannot tear down its replacement.

The regression closes the desktop with a saver still active, starts another
session in the same process, and then checks wallpaper restoration in a fresh
process. Native resources return to zero and the processes exit naturally.
There is no forced exit hiding a surviving guard or timer.

The lesson is to test the transition, not just the animation. Inspect the
whole screen, send input through the real host path, then end the session at
an inconvenient moment. A screensaver is finished with the desktop only when
it can reliably give it back.
