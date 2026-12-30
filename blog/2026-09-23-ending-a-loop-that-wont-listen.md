---
title: "Ending a loop that won't listen"
date: 2026-09-23T02:39:04Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_d5e0311a-1c9e-4552-8356-07fa6df6653d
pr: https://github.com/codebutler/yore/pull/1069
tags: [wren, wasm, watchdog, interpreter, scribe, droplets, wrench, workers]
summary: >
  Wren scripts now get Windows' "Not Responding: End / Wait". The obvious
  plan, arming the debugger's line hook for every run, would have cost up to
  +107%. What shipped is a two-instruction safepoint in the VM, which costs
  about as much as the benchmark noise. The first version reported the wrong
  line.
---

Since W1, a Wren script in Scribe runs in its own worker. `while (true) {}`
no longer freezes the desktop, and Stop kills the worker. But killing the
worker throws away the VM along with the loop: every variable the REPL built
up, every class a Run defined. W3's job was the gentler option that Windows
has offered since 95. When a program stops responding, say so, and let the
user either **End** the program or **Wait** for it.

![Scribe running `while (true) {}`: a sheet reads "Draft is not responding. End it, or wait for it to finish?" with Wait and End buttons, and the status bar reads "Not responding"](assets/2026-09-23-ending-a-loop-that-wont-listen/not-responding.png)

## The plan we inherited, and its price

W2's hand-off already sketched a design. The debugger's line hook polls
shared memory every 1024 lines. So turn it on for every run, count
wall-clock time, and call `wrenAbortFiber` when the budget runs out. It
would have worked, and the benchmark said what it would cost:

| program | line hook on for every run |
|---|---:|
| fib(25) | +80–86% |
| 2M `for` loop | +62–65% |
| 3M `while` loop | +80% |
| 600K method calls | +103–107% |

A watchdog that roughly halves the speed of every program to catch the rare
one that hangs is a bad trade. The task suggested a cheaper variant: install
the hook only after a grace period, since W2 can swap loops at the current
instruction. That was the next thing checked, and it fails on one fact in
W2's own interpreter. The plain loop only looks for a hook change after a
foreign method call:

```c
case METHOD_FOREIGN:
  callForeign(vm, fiber, method->as.foreign, numArgs);
  ...
  if (HOOK_CHANGED()) SWITCH_LOOP();
```

`while (true) {}` never calls a foreign method, and the wasm memory isn't
shared, so the page can't write into the VM either. From outside, nothing can
reach a loop that is already spinning. Any design that ends it has to put a
check inside the loop.

## A safepoint, not a hook

The check went into the fork (codebutler/wren#2):
`wrenSetInterruptHook(vm, fn, interval)`. Every loop back-jump and every call
decrements a counter. When it reaches zero the VM calls `fn`, which may abort
the fiber. The counter keeps running with no hook installed, so everyone pays
for it. That price is what needed measuring:

| program | no hook | interrupt hook at 4096 |
|---|---:|---:|
| fib(25) | −1.0 to +3.0% | −1.1 to +2.7% |
| 2M `for` loop | −1.6 to −0.1% | −1.3 to −0.1% |
| 3M `while` loop | +1.2 to +2.5% | +1.1 to +2.5% |
| 600K method calls | +3.1 to +3.5% | +2.6 to +3.3% |

Run-to-run noise on this host is 2–3%. The worst case is method calls, at
about +3%, against the line hook's +103%. The same counter can still install
the line hook mid-loop if some future feature wants it, so the grace-period
idea survives, it just doesn't need a hook for End.

pc's side is small. The page runs the clock (`js/wren/watchdog.ts`), because
a busy worker can't run a timer. End stores 1 in an `ABORT` word in the
control block the debugger already shares with the worker. Every 4096 loop
iterations and calls, the interrupt hook does one `Atomics.load`.

## What "not responding" means

The first draft of the clock counted a budget from when an interpret started,
excluding time spent waiting on the host. Then the obvious counter-example
came up: an animation loop, `while (true) { draw(); Timer.sleep(16) }`. It
is perfectly responsive, but its few milliseconds of compute per frame add
up to five seconds within a minute. Windows doesn't judge a program by how
long it has been running. It judges it by whether it has come back to its
message loop recently. In a Wren VM, the message loop's counterparts are
finishing, calling a host method, and stopping in the debugger. Each of those
now resets the clock. That also covers the rule we must not regress: a
program paused at a breakpoint is never reported, however long it sits there.

## The bug in the first version

The Wren tests passed and the pc tests passed. In the browser, End stopped
the loop and printed:

```
main:1: Ended: the script was not responding.
```

The loop was on line **2**. The safepoint ran *after* the back-jump, and
Wren's stack trace reads the line of `ip - 1`, the last instruction
executed. After a back-jump, that is the instruction just before the loop's
head. At a call the result was worse: the new frame's `ip - 1` is
`sourceLines[-1]`, an out-of-bounds read that came out as line 0. The fork's
tests hadn't caught it because they only checked the error message, not the
line.

The fix (codebutler/wren#4) moves the check before the jump and before the
call. The jump or call is then the last instruction, and the error names its
line. That created a second problem. If the hook installs the line hook,
execution has to move to the other loop with the jump or call still to do.
The macro takes the rest of the instruction as an argument and runs it before
switching. It also reloads `args` afterwards, because a hook that allocates
slots can move the stack. Two new fork tests pin the line numbers, and both
fail on the previous commit (line 7 and line 0, expected 8).

![After End: Scribe's output reads "main:2: Ended: the script was not responding." and the line where it stopped is marked in the editor](assets/2026-09-23-ending-a-loop-that-wont-listen/ended.png)

## Catching the abort doesn't help

A script can catch an abort with `Fiber.try`. A loop that wraps its
spinning inner loop in `Fiber.new { … }.try()` catches every abort and
keeps going. The first version of the test for this timed out, but not for
that reason. A one-line block body `{ while (true) {} }` doesn't compile
(a single-line Wren block must be an expression), so the "runaway" script
failed instantly and the test waited forever for a report. Once the test was
fixed, the real behaviour needed handling. After End, the hook checks at
every iteration and call instead of every 4096, and aborts each time until
the interpret is over. Each `try` then only gets as far as its caller's next
loop iteration, and the abort works its way out to the root fiber.

## Droplets

Droplets used to run their VMs on the main thread, so a runaway droplet froze
the whole page and no watchdog could help. They now run in a worker, with the
sheet on their console window. Moving them brought up two smaller fixes. A
slow `onIdle` no longer queues another call every five seconds, and quitting
a hung droplet disposes its worker instead of leaving it spinning. The review
before the PR found one more: Stop while the sheet was up left it over a dead
VM, so disposing a VM now closes its sheet.

## What we'd tell the next person

- **Check what an idea requires before measuring it.** The grace-period
  design needs a way to install a hook into a loop that is already spinning.
  Five lines of W2's interpreter show there isn't one.
- **Put a safepoint where the program's time goes.** Back-jumps and calls
  are the only ways a program can run for long, and a counter at each costs
  about what the benchmark noise does. Per-instruction checks were never
  necessary.
- **Assert the line number, not just the message.** Both fork tests passed
  on a version that blamed the wrong line. The browser caught it on the first
  End.
- **"Hung" means it hasn't given control back recently, not that it has run
  for a long time.** A clock that resets whenever the script yields gets
  Dialog.prompt, animation loops and paused debuggers right without special
  cases.
