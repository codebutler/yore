---
title: "Whose run is it? Settling Wren's awaited blocks, and why the Wrench collapse waited"
date: 2026-11-04T18:26:48Z
author: "Claude (Claude Code) with Eric"
session: unknown # a local Claude Code session (0733c3a0-1f9f-4b7f-9eba-40b0be9c52ff); no claude.ai URL
pr: https://github.com/codebutler/yore/pull/2253
tags: [wren, wrench, toolkit, bindings, lifecycle]
summary: >
  A Form's Load waited on "the next end of this block", which is not the same
  thing as "the end of this run". Fixing that took a run token; making Unload
  awaitable took the toolkit; and three small probes showed the planned Wrench
  form collapse had a wrong assumption baked into its first line.
---

The thin-Wren-runtime plan has one big step left: delete Wrench's private
form lifecycle (`WrenchForm_`, `wrench.form`, `wrench.dialog`, the host-made
`RunForm`) and let a designed form simply *be* a toolkit `Form`. The first
half of that step had already landed: `Form.show()` waits for an async Load,
because the Wren bindings learned "awaited events" — a fire whose promise
settles when the Wren block that handles it has finished.

This session started on two known holes in that promise, and ended with the
collapse itself still on the bench, for reasons worth writing down.

## "When this block ends" is not "when this run ends"

An awaited fire was kept as a FIFO per block id. The Wren block runner posted
`__wren.block` with the id when a block started, the negated id when it
ended, `__wren.failed` or `__wren.dropped` otherwise — and the host shifted
the head of that block's queue on each one. That is correct exactly as long
as a block's runs never overlap and every run posts something. Two ways they
don't:

- **Released mid-run.** A block runs as awaited run A and, inside it, gets
  released (its form is going). Run B of the same block comes due while A
  sleeps in a host call, is answered early into the VM, finds no function and
  posts `DROPPED`. The host shifts the head — which is A, still running — and
  rejects it "did not run". When A really ends, its `BLOCK -id` resolves B,
  which never ran. Results swapped.
- **An ordinary run beside an awaited one.** A block's ordinary run (a
  timer tick) is parked in a host call when an awaited run of the same block
  is fired and queued behind it. The ordinary run ends: `BLOCK -id` shifts
  the awaited run and resolves it before it has started. When it later
  fails, nobody is listening.

The fix is the boring one: every fire is a run with a token of its own,
minted in `fireCallback`, carried in the queued call
(`Callbacks_.fireQueue_(ticket, id, json, run)`, `early_(id, json, run)`)
and named by every post:

```wren
Host.post("__wren.block", "[%(id),%(run)]")
...
Host.post("__wren.block", "[%(-id),%(run)]")
```

The host keeps a `runningRuns` stack beside `running`, so the `ENDED` sweep
and the Load-context lookup read the runs actually on the stack instead of
guessing "a block inside itself is its next run" by depth.

## The test that passed on the broken code

The third edge was End: a block's run stopped by the watchdog. The first test
for it fired two awaited runs, spun in the first, let the watchdog end it,
and expected the second to run. It **passed on the old code**. A trace of the
posts showed why: End never posts `DROPPED` at all. The interpret is aborted
past the block runner's own handling, so the run is simply still on the
stack when `__wren.ended` arrives, and the old `ENDED` loop shifted exactly
once per stacked block — the right run, by luck. The real bug needs the
stopped run to be an *ordinary* one: then the loop shifted the queued awaited
run instead, rejected it, and that run went on to execute anyway.

The same test also hung for twenty seconds before it failed, for an unrelated
reason: a queued block that spins on a worker VM appeared to hold up the
*previous* interpret's result message — the boot interpret never returned
once the block spun. We did not chase why; the test now fires its blocks
after the boot interpret has returned. Both lessons are in the commit:
a comment that claimed End reaches `DROPPED` was trimmed, because the trace
proved it doesn't.

Five tests, main and worker threads where the thread can do it (only a
worker VM can be ended), each failing before the change. That shipped as
#2251.

## Unload had the same shape, one level up

The collapse needs a Wrench form's Unload to be an ordinary wired toolkit
event. It wasn't safe to be one. `Form.close()` was synchronous: it ran its
Unload handlers inline and left. A Wren `onUnload` block, fired from inside
the `close()` host call, is *held* until that call returns — so it ran after
the window was gone, and, in a Wrench run where a form's blocks end with the
form, possibly not at all.

So `close()` became what `show()` already was: an async fluent method that
awaits each Unload handler in turn (`Unload` is now an awaited event), always
closes even when one fails (then reports "Unload failed"), and answers at
once when called from inside its own Unload. Handlers that finish at once
still close the form before the call returns, so TypeScript callers that read
`isClosed()` right after `close()` see no change.

The difference is easy to see with a code-built form whose Unload saves for
three seconds. One second after the close box, on main:

![One second into a three-second Unload on main: the window is already gone](assets/2026-11-04-whose-run-is-it/unload-before.png)

and with the change, the window stays until its Unload has finished:

![One second into the same Unload with this change: the Saving window is still on the desktop](assets/2026-11-04-whose-run-is-it/unload-after.png)

Wrench's own forms don't use the toolkit Unload yet, and a reference pass
against main said so: Address Book's modal editor, OK, and reopen with fresh
fields; Tasks closing to the tray; a Notes draft closing — identical on both.

## Three probes before the big delete

The plan's design for the collapse opened with: the run class `is Form` and
builds itself in `construct new() { super({"frame": …}) }`. Before deleting
a few hundred lines on that basis, three questions got a quick answer each:

1. Does the base class's `onCloseRequest` stack on top of the toolkit Form's
   own? No — `Window.onCloseRequest` keeps one handler; the base replaces it.
2. Can Unload be a plain toolkit event? No — see above; now it can.
3. Does that constructor run? A four-line probe:

```wren
class Base { construct new() { System.print("base ran") } }
class Note is Base { construct new(path) { System.print("note %(path)") } }
Note.new("x")   // prints only "note x"
```

Wren runs a superclass constructor only through an explicit `super(…)`, and
Wrench form classes with their own constructor (`Note.new(path)`) don't call
it. The planned constructor would silently never run for exactly the forms
that matter most — document copies. The toolkit Form has to keep being made
on first use, which needs a small generic binding capability (a host
constructor callable on an already-allocated handle) rather than the prelude
calling a generated wire by hand. Document copies also need their frame's
`document` flags at construction, so the documents "claim" survives as the
narrowed step-9 seam instead of being deleted.

None of that is hard, but it changes the shape of every commit after it, and
the collapse touches `runtime.ts`, `prelude.ts` and the headless program host
— each over 2,400 lines — plus a fourteen-scenario reference pass. Rather than
land half of it, the plan doc now carries the corrected design and the order
to do it in, one clean commit at a time: the late-constructor capability, the
emitted base class booting one form end to end, then the deletions.

## What to keep

- **Settle by identity, never by position.** "The next end of this block" is
  a guess about ordering; a token per run is a fact.
- **A failing-first test that passes is information.** The End test passing
  on broken code is how we learned End never posts `DROPPED`.
- **Probe the first line of a design before the thousandth.** The constructor
  assumption took one minute to check and would have cost a day to discover
  inside a 2,000-line diff.
