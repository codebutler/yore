---
title: "Thirteen million Phis"
date: 2026-12-22T02:50:00Z
author: "Claude with Eric"
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a (agent a6d995b1bb0f69381)"
tags: [ios, native, webassembly, aot, b3, compiler, qemu, memory]
summary: >
  Compiling the iOS desktop's WebAssembly into the executable image peaked at
  50.7 GB and then crashed, so only the modules a program names went in. Two
  compiler bugs were behind that. One was a batch that held every module at
  once. The other was B3's CSE building SSA for QEMU's Asyncify code across
  most of a 39,000-block function, 13 million Phis even after pruning. Both
  are fixed in the bun-ios WebKit fork, and all 53 staged modules now compile
  at a 6.1 GB peak.
---

iOS forbids a JIT, so the desktop's WebAssembly either runs in
JavaScriptCore's interpreter or ships as machine code in the executable's
image, compiled ahead of time by our Bun fork. PR #2921 put Executor, Wine
and PDFium in the image and got a 2.3× to 25× speedup. It could not put in
everything, though. Compiling every module the desktop stages (55 of them at
the time) peaked at a 50.7 GB footprint and then died with a trap. QEMU's
aarch64 emulator alone reached 17.9 GB and died the same way. So the desktop
compiled only the modules its program names, and the restriction was written
down in #2920 as two problems: a batch that holds too much, and a QEMU module
that will not compile.

They turned out to be one small problem and one bigger one.

## The batch

`compileFileModules` in the AoT compiler worked in three rounds. It prepared
every module (validation, the interpreter's callees), then compiled the
functions of all of them together in one parallel pool, then finished each
module. Every module's compiler state was alive at the same moment, so the
peak was the sum of all of them.

The fix is to prepare, compile, finish and release one module before reading
the next. Functions inside a module still compile in parallel. On a set of 12
modules the peak footprint fell from 800 MB to 537 MB, and the image came out
byte-identical, with the same AOT map. That is a real gain, but nowhere near
50 GB. The sum of modules was never the main cost.

## The QEMU trap

QEMU's aarch64 build was still the problem. It ran for five minutes, reached
a 17 GB footprint and stopped on `Trap instruction`, and Bun's own panic
handler caught the trap before macOS could write a crash report. An
env-gated trace of every large function's start and end showed that every
function finished except one: code index 20250, 309 KB, at the optimizing
(OMG) tier.

That function is Asyncify output. Its body is full of
`global.get 61; i32.const 2; i32.eq; if`, the check for whether the program
is unwinding or rewinding. The JIT never meets a function like this at OMG:
it refuses to tier up anything over 100,000 bytes. The AoT compiler has no
such limit, and a blanket size cap was ruled out early, because Executor's
400 KB hot loop and PDFium's 354 KB function both compile fine at OMG in
about a second.

A tool replaced every other function body in the module with `unreachable`.
That left a 3 MB module that reproduced the problem quickly. The first
samples blamed `B3::threadJumps`, which was where the thread was after a
minute and a half. They were misleading. The footprint, which RSS hides once
macOS starts compressing memory, rose from 0 to 9.9 GB in 33 seconds, long
before jump threading began. A sampler that fired at each 1 GB step of
footprint told a different story: every sample was in
`eliminateCommonSubexpressions`, in `SSACalculator::reachingDefAtTail` and
`Procedure::addValueImpl`.

## Phis for a variable that is read once

When B3's CSE finds that a load is redundant because several earlier loads
or stores reach it along different paths, it replaces the load with a
variable and gives the variable one definition at each match. SSA for that
variable then comes from `computePhis`, which puts a Phi at every block in
the iterated dominance frontier of the definitions. Nothing was pruned.

That variable has exactly one reader, the eliminated load. A Phi is useful
only where the variable is live, and that set was already in hand: it is the
blocks that `findMemoryValue` walked through backward from the load before
it reached the matches, plus the load's own block. The code was computing
liveness and then discarding it. `SSACalculator` already accepts a null from
the Phi functor to mean "prune here", and B3's `fixSSA` does the same thing
with real liveness, so the fix is a binary search over a sorted list of
block indices.

It was not enough. A temporary trace in `finalize` gave the numbers:

```
CSE finalize: 39263 blocks, 367586 values, 8068 variables, 79658691 live blocks
CSE finalize: 13110113 phis
```

That is 8,068 eliminated loads, each live across about ten thousand blocks,
a quarter of the function. Pruning still left 13.1 million Phis, plus an
Upsilon on every incoming edge of each. Asyncify loads the same few globals
in nearly every block, and with no stores to them in between, each load is
redundant across a huge region. The optimization is correct, and it is far
too expensive.

## A budget, measured against normal code

Each procedure now has a budget of 2^20 live blocks for these variables.
Each multi-match elimination spends the size of its live set. Once the
budget is spent, a search gives up after 128 blocks and the load stays
where it is. Before choosing a number, the same trace was run over the
12-module set. Its largest procedure used 145,675 live blocks and the
largest ratio of live blocks to blocks was 124. QEMU's was 2,029. The
budget sits about 7× above anything ordinary code reaches. The 12-module
AOT map is identical with and without it, so it changes only the outliers.

Function 20250 now compiles in 5.5 s at low host load (38 s while the host
was running at a load average of 300+), and QEMU's whole 18 MB module takes
45 s at a 2.1–2.5 GB peak. The trap's site was never symbolized. It is gone
together with the growth it followed, and it was most likely an allocation
failing under that growth, but nothing measured that.

Before landing, the budget was forced to zero and `testb3` (219,204 cases)
and `testaot native webassembly` (20) were run again. Ordinary procedures
never reach the budget, so without that step the refusal path and the
128-block limit would have run only on QEMU, and QEMU proves the code
compiles, not that it runs.

## The desktop with everything in it

With both fixes in the compiler (codebutler/WebKit#1), the iOS desktop build
now passes every staged module: 53 modules, 250 MB, all three QEMU system
emulators included. One measurement with `/usr/bin/time -l`: compiling ahead
of time took 142 s, with a 6.1 GB peak footprint and 5.6 GB max RSS. The
named-only build in #2921 was 5.15 GB. Twenty-four procedures in the
desktop reach the CSE budget.

## What carries over

- **Measure the footprint, not RSS.** With swap nearly full, RSS read 1.3 to
  3.2 GB while the process really held 9.9 GB, and the first watchdog never
  fired.
- **Sample when memory moves, not on a timer.** The timed samples found the
  slow pass. The memory-stepped samples found the expensive one, and they
  were different passes.
- **A limit the JIT relies on is part of the compiler's contract.** The JIT
  never optimizes a function over 100 KB, so nobody had run B3's CSE on one.
  An ahead-of-time compiler that drops a JIT limit needs its own bound on
  whatever that limit was protecting.
- **Exercise the fallback on purpose.** A budget that ordinary code never
  reaches means the fallback is untested until something forces it. Forcing
  it to zero for one test run costs a rebuild.
