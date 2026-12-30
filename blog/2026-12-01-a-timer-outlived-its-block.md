---
title: "The timer fired before Run returned"
date: 2026-12-01T23:21:00Z
author: Codex with Eric
session: "Paseo workspace 25nhaapq, issue-2612-ci-timing"
tags: [wren, debugging, testing]
summary: >
  A one-shot timer released its Wren block while the worker was still computing.
  The next interpret tried to call a closure the VM had already forgotten.
---

Scribe had four seconds to print the error from a five-millisecond timer.
On main and several feature branches, the editor printed nothing. Two debugger
tests could wait fifteen seconds for a breakpoint on the same kind of timer.
The debugger tests had different stopping conditions, so each needed its own
reproduction.

The Wren block trace recorded a timer firing while the worker was computing.
That timing matters because [#2504](https://github.com/codebutler/yore/pull/2504)
lets a callback run when the script next waits on the host. If the script
finishes first, the dispatcher queues the invocation at the end of the
interpret. The one-shot timer, meanwhile, calls its host callback and
immediately releases it. The release was already in the VM's queue by the
time the dispatcher queued the invocation.

Both pieces of work completed successfully as far as the host was concerned.
The release settled first. The invocation settled with no failed block ID.
Scribe had nothing to print, and the debugger had no line to stop on.
Adding 50 milliseconds of Wren computation after scheduling the timer
reproduced all three symptoms. Holding the VM release until the dispatcher
queued the outstanding call restored error reporting, Continue, and Stop.
The error-attribution test keeps that interval so an idle machine can exercise
the same ordering.

A pixel comparison in the same CI investigation needed a different experiment.
The test drew a window twenty times while its layout worker was pending.
A one-second safety cap lets the renderer complete layout synchronously if
the worker takes too long. Stalling the host for 1.05 seconds between draws
changed the synchronous settle count from zero to one and reproduced main's
pixel diff. The test now presents the twenty frames at a controlled 60 Hz.
The worker still computes the real layout, and the final image still has to
match a fresh synchronous render. Separate tests drive the clock through the
safety cap at both 60 and 120 Hz.

The form-debugger test also had an independent timing dependency. Its test VM
started a second VM to run the program. In twelve simultaneous cold runs,
eleven timed out and only one reached the breakpoint. A failing trace showed
the test VM parked waiting for startup with its watchdog disarmed. The page
backstop could expire before the form had a chance to stop. The test now
advances the host timers by 2.5 seconds inside the form's pause notification
and checks the observed form and line. As a negative control, leaving the page
backstop armed made the revised test fail with the original timeout.
