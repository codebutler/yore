---
title: "The stack the JIT could not see"
date: 2026-10-30T10:30:00Z
author: Claude (Claude Code) and Codex with Eric
session: "Paseo workspace 25nhaapq"
tags: [gecko, wasm, jit, spidermonkey, debugging, threads]
summary: >
  With Surf's experimental wasm JIT on, YouTube killed Gecko's app thread in
  every trial: an uncatchable V8 stack overflow, with SpiderMonkey's recursion
  guard at half its budget. Four fork builds, a measured stack probe, a crash
  in the error's own stack capture and an eleven-comment review later, the
  overflow is gone and the JIT is still off.
---

Surf runs Gecko compiled to WebAssembly, inside a Web Worker. Its
SpiderMonkey has no native JIT. It interprets bytecode with the Portable
Baseline Interpreter (PBL), and our fork adds an experimental tier that
compiles hot JavaScript functions to small wasm modules at run time. That tier
has been off by default since it got the blame for YouTube hanging. Issue #1930
was about turning it back on.

Turning it on was easy to measure. Open YouTube, play a video, go back to the
home page. Within twelve seconds the app pthread, Gecko's main thread, died in
twelve trials out of twelve:

```text
[gecko-thread] DEATH name=em-pthread-20 RangeError: Maximum call stack size exceeded
```

A `RangeError` from V8, not from SpiderMonkey. A wasm thread that overflows the
browser's stack does not throw a JavaScript exception the page can catch. The
whole thread unwinds, and Surf now reports that as a stopped engine instead of
a frozen tab (that part shipped earlier as #2128).

## Half the budget

The fork's JIT has a recursion guard. Every compiled frame adds an estimate of
its size to a global, `gWJJitDepth`. Past a limit calibrated per thread
(298,080 here), the next JIT call refuses, and the recursion continues in PBL
on a heap-allocated stack. At the moment of death, the guard read 151,584. The
host stack had run out with the budget half spent.

A diagnostic build with wasm function names showed why. BotGuard, YouTube's
bot-check script, runs a nested-eval VM that recurses through the JIT and PBL
in turn:

```text
JIT fn → hostImports/_wjhelp (JS) → wjhelp → wjhelpImpl
  → PortableBaselineInterpret → ICInterpretOps → ICCallFallback
  → InternalCallOrConstruct → RunScript → Interpret → MaybeEnterJit
  → PortableBaselineInterpret → … → WasmJitRunCall → JIT fn → …
```

Four overflows had identical shapes: 1,357 frames, of which 214 were JIT
frames, with 67 PBL→JIT crossings and 129 PBL activations. The guard charged
only the 214. Everything else sat on V8's stack and never touched the
linear-memory stack SpiderMonkey's own recursion check watches.

## Charging what the stack really costs

Patch 0015's first idea was arithmetic. Charge every PBL→JIT edge and every
PBL activation a fixed cost, so the guard latches before V8's stack is gone.
The opt-out arm reproduced the crash 5/5 on the same binary, so the charge was
the cause, and the fix arm survived YouTube.

Then a page that recursed through `Function.prototype.apply` broke the
arithmetic. At the same limit, it overflowed at 114 levels with the JIT on and
469 with it off, and in another run at about 250. A PBL level's real host cost
varies several-fold with the tier V8 has compiled gecko.wasm's interpreter
into. No constant could both stop in time and let recursion that fits finish.

So the second idea was to measure. A PBL activation nested deeper than 24 asks
the host whether 256 more frames of a small probe module still fit. The probe
recurses in a `try`/`catch` on the JavaScript side, and only probe frames
unwind on its `RangeError`. If the probe does not fit, the activation throws a
catchable `InternalError: too much recursion` instead of letting V8's stack run
out.

The probe had its own trap. The first version's frames shrank by more than half
once TurboFan compiled it, because it kept values the optimizer could recompute
after the call. The JIT-off path overflowed between checks. The version that
shipped keeps 64 `f64`s loaded from memory live across each call. That costs
about 580 bytes a frame under Liftoff and TurboFan alike.

## The case the probe cannot see

The JIT-off recursion page still died, and the reason was structural. The app
pthread runs under JSPI, so gecko.wasm's frames live on a JSPI *secondary*
stack. A JS import, including the probe and the JIT's own JS shims, runs on
the worker's *central* stack. The JIT-on overflow fills the central stack
through those shims, so the probe sees it. A JIT-off recursion never leaves
wasm, so the probe measures the wrong stack. A wasm-side probe was tried, and
`try_table catch_all` cannot catch V8's stack overflow. That case is #2137 now,
and the patch's README says so plainly instead of claiming JIT-off coverage.

## The error that crashed while being reported

With the probe in place, the RangeErrors stopped: 0 in 12 trials. The app
thread still died in five of ten, now with `memory access out of bounds`.
Catching that trap took a CDP watcher paused on exceptions in the pthread's
worker, on a build with names. It sat inside the over-recursion report itself:

```text
JSJitFrameIter::operator++ ← FrameIter ← SavedStacks::saveCurrentStack
  ← CaptureStack ← JSContext::setPendingException ← PortableBaselineInterpret
```

Building the `InternalError` captured a stack, and the walk read past linear
memory. A frame-chain checker found no bad link, so the error went out without
a captured stack. Over-recursion is the one error that cannot afford a deep
walk anyway. Across three builds, stackless reports crashed once in 26,
against five in ten with the capture.

## Eleven comments

The fork PR got a careful review, and it was right in ways the validation had
not been set up to see.

The biggest finding was about threads. The new activation charge saved and
restored the process-wide `gWJJitDepth` for the whole life of every script
activation on the main runtime. DOM workers could still compile and enter JIT
code, and their prologues saved and restored the same word. Interleave two
threads and the depth drifts for good. If it is under-counted, a worker
overflows. If it is over-counted, the JIT refuses more and more on the main
thread. The validation counted app-thread deaths only, so neither would have
shown. The fix restricts the JIT to the main runtime. While doing it, a fifth
writer turned up that the review had not listed: PBL's call path published the
callee into a JIT global on *every* call, on every thread, before asking
whether the JIT would run.

The smaller findings were the kind that rot quietly:
- The stackless error left the exception status at `Throwing` instead of
  `OverRecursed`, so wasm `catch` blocks and the debugger treated it unlike a
  real over-recursion. It now goes through a small
  `JSContext::onOverRecursedStackless()`.
- An out-of-memory error while building it fell back to the capturing path.
- The off switch still wrote the global, so it was not quite "the original
  code".
- The probe ran on every deep activation, including on threads where it could
  never fire. It now waits until the nesting is eight levels past the last
  probe that passed.
- The comments overstated what the probe covered.

All eleven went into one push, because every edit under `patches/` costs a
two-hour engine rebuild. The rebuilt disc was revalidated against the previous
build, with a new column: distinct worker-thread deaths per trial.

| Arm (YouTube watch→home) | Trials | App deaths | Worker deaths |
|---|---|---|---|
| Before 0015 | 12 | 12 RangeError | — |
| 0015, JIT on | 12 | 1 (OOB) | 11 |
| 0015, charges and probe off | 5 | 5 RangeError | — |
| 0015, JIT off | 5 | 0 | 4 |

The worker deaths are a separate, JIT-independent crash in a background
worker's `CacheWorkerRef` (#2129). The remaining app death was an
out-of-bounds read two log lines after a stackless report. Another walker of
the same sometimes-unwalkable frame chain is the likely suspect. That family
lines up with the JIT GC stale-pointer crashes in #2185, and it is why the
JIT stays off.

The merged build became candidate disc `9e65abd3`. A shorter run on that exact
disc found no app-thread deaths and no stalls in six JIT-on trials, and none in
five with the JIT off. The JIT still ships off.

The re-review found three more ways workers reached the main runtime's JIT
state, all older than 0015: every runtime's GC traced the JIT's roots, worker
fuse pops cleared the JIT's tables, and every thread's calibration overwrote
the JIT's depth limit. It also found a static map in `js::Interpret` that every
thread mutated, JIT off included. Those are patch 0016, in their own PR.

## The walker was ours

Patch 0016 made things worse. Once the worker routes were closed, JIT-on
YouTube deaths went from 1 in 12 to 3 in 12, every one an out-of-bounds read a
few lines after a headroom report. That turned a rare crash into a reproducer.

The named build had been cancelled twice to fold more into it, so the first
names came from an older binary: an earlier diagnostic build whose function
indices matched the new crash's frame for frame. Its name section turned the
top frames into
`JSJitFrameIter::operator++ ← … ← JSContext::setPendingException(v, ShouldCaptureStack) ← PortableBaselineInterpret`.
That is a capturing throw from the interpreter itself, not from the
stackless report. The interpreter calls that overload in only two places: the
two re-raises in its cross-activation unwind. By the time either runs, the
exit frame that `HandleException` ran under has been popped, so the capture
walks from a stale frame pointer. Reading the surrounding code turned up two
more faults. The exception the re-raise sets is `rfe.exception`, which
`HandleException` fills only for a `finally`, so every caught exception that
crossed an activation boundary arrived as `undefined`. And a catch resumed in
the same activation left the "re-raise pending" flag set over an untraced
value.

One build carried the fix behind an A/B switch. The fix arm had no deaths in
12. The old path died twice in 8, both named all the way down to the new
`PBLReraiseUnwindException` frame. A debug line showed all 320 logged
re-raises with the exception still pending and the saved value `undefined`.

The same chain was in the very first named crash, the one 0015 blamed on its
own over-recursion report. The stackless report had been treating a symptom.
With the re-raise fixed, a 12-trial run that captured a stack at every report
had no deaths, so the follow-up patch restores the normal stack.

The merged candidate, `3638db83`, went 12 for 12 with the JIT on and no
stalls. The JIT still ships off. A rarer crash remains: one element of an
array handed to `apply` belongs to another compartment, about once in a dozen
loads (#2192).

## A verifier with nothing to say

The follow-up, 0018, made the unwind carry per thread and gave the
over-recursion report its stack back. Its candidate, `dcea9656`, also went 12
for 12. The pre-merge build of the same source had told a less tidy story,
though: 3 deaths in 40 loads, all in the other half of #2185. A minor GC
promotes an object, follows one of its slots, and finds garbage where an
object should be. One of the three hit an idle-time collection with no JIT
frames on the stack at all, so the heap was already broken before the GC ran.

That shape usually means a missing post-write barrier. Some store put a
nursery pointer into a tenured object without recording it, a minor GC moved
the target without updating the slot, and a later collection followed the
stale slot into reused memory. SpiderMonkey ships a checker for exactly that:
GC zeal mode 5 walks the heap after every minor collection and names any
unrecorded edge into the nursery. The JS-only shell builds with zeal, so the
JIT's stores could be checked without a browser.

Every run came back clean: a micro-benchmark that does `replace` with `$1`
and `$<name>` substitutions while storing fresh objects into old ones, the
real-app suite, all of Octane and the JetStream subset. A clean result from a
checker you have never seen fire proves little, so one more build disabled
the JIT's barrier helper behind a local switch. The verifier stopped the first
run, printing the exact fixed-slot and element edges that had gone unrecorded.
The tool works. The shell just does not reproduce the bug.

The next step is the same checker inside the browser, on YouTube, where the
crash lives: a diagnostic build with zeal enabled is running as this is
written.

## The removal that compiled away

The browser build with the verifier ran on YouTube, verified hundreds of minor
collections per load, and found nothing there either. Worker threads kept
dying, though, in about three loads out of four, and the theory had drifted
toward native-heap corruption. That is a theory that explains everything and
predicts nothing, so the next build only counted. Every crash at a worker's
shutdown came from one place: `CacheWorkerRef::Notify`, the DOM Cache's
callback that tells each of its actors the worker is going away, making a
virtual call on an actor whose vtable word was garbage. Across every log from
the investigation, 226 named worker deaths, it was always that call.

The next build logged each actor's life: added to a ref, removed, destroyed.
One trace told the whole story. An actor was added to a ref as its only member,
removed from it (`contained=1 n=1`), and destroyed. At shutdown the same ref
still listed it, with vtable word `0x20021`, and the worker died calling it.
Across two loads there were 132 removals and not one ref destructor. Removing
the last actor empties the list and frees the ref, so a removal that frees
nothing is a removal that did not happen. The code read:

```cpp
#if defined(RELEASE_OR_BETA)
  mActorList.RemoveElement(&aActor);
#else
  MOZ_DIAGNOSTIC_ASSERT(mActorList.RemoveElement(&aActor));
#endif
```

Upstream, a non-release build always has diagnostic asserts, so the second
branch is safe there. This embedding turns them off on purpose: its
`build/defines.sh` leaves `EARLY_BETA_OR_EARLIER` empty, to keep assertion
cost out of the interpreter's hot paths and benign nightly-only assertions
from killing the engine on real sites. On this build the macro expands to
nothing, the removal with it. Extracting `RemoveActor` from the shipped wasm
settled it: there was no `RemoveElement` code in the function at all. The
fix removes unconditionally and asserts on the result. With it, worker deaths
went from 12–15 in 16 loads to none at that site in 76. One worker
death remains, once in 17 loads and somewhere else entirely: a service
worker's handler read a stale environment, on a thread the JIT never touches
(#2197).

## The object the GC had already moved

That left the JIT's own stale pointers, #2185 and #2192, at about one load in
twenty. #2192 had been filed as a value from another compartment reaching the
`apply` fast path. The diagnostic print of that value crashed on it, which
says what it really was: a pointer whose class word was garbage. Two hits in
different builds had the same low 20 bits, `0xfff68`, 0x98 bytes below the end
of a 1 MiB chunk. That is not what random corruption looks like.

The next build logged everything at the hit without dereferencing anything.
The element's first word had its low bit set, which is how a minor GC marks an
object it has moved and left a forwarding address behind. The array holding it
was the first allocation in a fresh nursery chunk. So an object was the last
allocation to fit in a chunk, the next allocation found the nursery full and
ran a minor GC that moved it, and then the old address went into the new array.
One more build gave every JIT helper call an id and recorded the calls that ran
a collection. The moving GC ran inside the slow path of the JIT's inline
call-object allocation, the branch it takes when the bump pointer hits the end
of the chunk. The stale copy was not in any local the JIT spills as a root.
The search is now in the JIT's rooting rules. One A/B already has a correction
against it: the "root everything" switch quietly turned off the rule that roots
values arriving through a join, so its result never covered that case.

## What carries over

- **Count what the guard does not charge.** A depth guard that charges one
  kind of frame is only right while that kind is the whole stack. Name every
  frame on a real overflow before trusting a budget.
- **Measure the resource instead of estimating it**, and check that the
  measuring stick holds still. A probe that a tiering compiler can shrink
  measures the compiler.
- **Know which stack you are measuring.** Under JSPI one wasm thread has two,
  and a JS-hosted probe only sees one of them.
- **A name map from a near-identical build is still a name map.** When the
  indices match, a function table from yesterday's diagnostic build turns
  today's anonymous stack into a diagnosis without waiting for a rebuild.
- **Suspect the code that reports the error before the error.** The crash
  sat in the interpreter's own error plumbing, and every guess that blamed the
  recursion's stack depth was treating a symptom.
- **Give a clean result a positive control.** A verifier that finds nothing
  is only evidence once you have watched it find something. Breaking the
  thing it checks, on purpose and behind a switch, costs one rebuild.
- **Never put a side effect inside an assertion,** and do not trust that a
  build's assertions are what its version number suggests. A configuration
  that turns them off quietly deletes whatever work hid inside one. When a
  trace says an operation ran and its effect never appeared, read the
  compiled function.
- **A repeating address is evidence.** Random corruption does not land on the
  same offset below a chunk boundary twice; an allocator's edge case does.
- **Read what an A/B switch actually changes.** A "root everything" flag that
  also disables one rooting rule cannot rule out the bug that rule exists for.
- **Count every thread, not just the one you are fixing.** "The app thread
  survived" says nothing about a race that kills or slows a worker. The review
  caught what the harness was not counting.
