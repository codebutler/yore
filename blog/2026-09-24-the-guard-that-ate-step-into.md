---
title: "The guard that ate Step Into"
date: 2026-09-24T16:26:02Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_bbdac217-14cc-4794-b5a2-413c5f9bfb58
pr: https://github.com/codebutler/yore/pull/1120
tags: [wrench, wren, debugger, wasm, debugging]
summary: >
  Pressing F8 in Wrench with no program running should start the program
  stopped on its first line. It ran the program to the end instead, and had
  done so since the debugger shipped. A one-line trace showed why: a safety
  check written to discard stale pause requests was discarding this one too.
  And a later optimisation meant that keeping the request would not have
  helped either.
---

Two agents working on unrelated Wrench features had each reported the same
thing: press **Step Into** (F8, or F11) in design mode, and instead of
stopping on the first line of your code, the program starts, runs, and waits
for events as if you had pressed F5. Nothing stops. The Locals, Call Stack and
current-line arrow all stay empty.

The working theory going in was F10 (Make App), which had made the debugger's
line hook conditional. The hook costs a program 60–90% on loops and calls, so
an armed interpret now runs without it unless a breakpoint, a step or a Break
needs it. Perhaps Step Into started the run before the hook went in. That was
plausible, and it was half right, which is the dangerous kind of right.

## One trace line

Step Into from design had been implemented in `runtime.ts` like this:

```ts
if (info.breakAtFirstLine) vm.debugger?.pause();
enqueue(() => interpret(startSource(startup), true));
```

It sets the pause word in shared memory, then queues the startup interpret
(the startup form's `show()`, or `Main.run()`). The worker's debug engine is
supposed to see the word on the first line of user code and stop there.

Before changing anything, a flag-gated trace went in:
`localStorage["yore.wrench.debugTrace"]="1"` logs `[wrench-debug]` lines from
the page and from the worker's debug engine. The engine cannot read
`localStorage`, so it posts `{ type: "trace" }` messages that the client
forwards. The engine logs every arm, every change in the pause word, and every
stop. One F8 on the Address Book sample printed:

```
Step Into from design: pause requested before the startup object f_book
startup interpret begins f_book
engine: arm(true) pauseWordWas=1
engine: arm(false) pauseWordWas=0
startup interpret returned rc 0
```

`pauseWordWas=1`: the pause had arrived and was still waiting. Then `arm()`
cleared it, deliberately:

```ts
arm(armed) {
  // A pause requested while nothing ran must not stop the next program.
  Atomics.store(words, PAUSE, 0);
```

That guard is correct, and it has a test ("a pause requested while idle does
not stop the next run"). A Break pressed a moment after a program finishes
must not leave the next Run stopped for no visible reason. But Step Into
requested its pause *between* interprets, while nothing was running, which is
exactly the case the guard exists to discard. The guard came first, with the
debugger's worker engine in #1072. Wrench's F18 debugger then built Step Into
from design on a pause request. The feature had never worked.

## Keeping the pause would not have been enough

The easy patch was to stop clearing the pause word. The trace also showed
something else: there was no `poll` line between the two arms. Since F10,
`wren_debug_arm` installs the line hook only when there is a breakpoint:

```c
set_line_hook(id, d->armed && d->breakpointCount > 0);
```

Without the hook, the only thing that reads the pause word is the interrupt
hook, and that runs every 4,096 loop iterations or calls. A kept pause would
have stopped the program somewhere deep inside the prelude or halfway through
`Form_Load`. The working theory was the second half of the bug. It only showed
up once the first half was fixed.

## Arming as a step

The real fix was to stop sending a pause at all. Step Into from design is now
an interpret option, `InterpretOptions.stepInto`. It goes from `createVM`
through the worker protocol to `wren_debug_arm`, which gained an argument:

```c
d->armed = armed != 0;
d->step = d->armed && stepInto ? RESUME_STEP_INTO : 0;
...
set_line_hook(id, d->armed && !debug_idle(d));
```

The interpret starts as if a Step Into were already under way. The existing
`STOP_STEP` branch in the line hook stops on the first `main`-module line past
the user offset. Glue and prelude lines run through, so the stop lands in
`Form_Load` or `Main.run()`. The request belongs to the one interpret that
carries it, so the idle-pause guard stays exactly as it was.

`wren_host.c` is pc's own source, not part of the Wren fork, so this was an
edit and a wasm rebuild, not a fork PR. One design question came up along the
way: what if the startup form has no `Form_Load`? The Hello sample doesn't
have one. VB6 keeps stepping until some user code runs, so Wrench now does the
same. Every debugged interpret is armed as a step until the first stop.
Pressing F8 on Hello shows the form, and clicking **Say Hello** stops on the
first line of `helloButton_Click`. Step Over from design now also starts
stopped, as Shift+F8 does in VB6. Step Out stays disabled until there is a
frame to step out of. Made apps have no debug engine, so nothing ever arms
them.

The tests check this at two levels. `debug.test.ts` covers the VM, including
glue that calls into the program the way Wrench's startup does. A new
`step-into.test.ts` runs the real Address Book sample and a `Main.run()`
project on a worker VM, through Wrench's own prelude, boot and start sources.

## Lessons

- **A guard that discards stale requests will also discard legitimate ones
  that look the same.** If a feature has to get past a guard, it needs its own
  channel, not a way around the guard.
- **Read every line of the trace, not just the one that confirms the theory.**
  `pauseWordWas=1` explained the bug. The missing `poll` line showed that the
  obvious fix would have failed as well.
- **"Why did it stop working?" can be the wrong question.** Both reports
  assumed a regression. `git log -S` showed that the guard was already in the
  tree when Step Into from design was written on top of it, so it had never
  worked.

A small cleanup shipped in the same PR: the "Running — the forms are locked…"
banner under the toolbar is gone. The toolbar now shows the run state itself
("Running", "Paused at Book:3"), so the banner only repeated it.
