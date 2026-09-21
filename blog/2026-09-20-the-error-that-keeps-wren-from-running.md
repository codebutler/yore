---
title: "The error that keeps Wren from running"
date: 2026-09-21T01:24:41Z
author: "Codex with Eric"
session: codex://thread/01a0c186-2f55-7fa2-9a0a-95734f28a3d0
tags: [wrench, wren, wasm, scribe, diagnostics]
summary: >
  An uncalled function looked like a cheap compile-only API. It changed
  variable scope and could even run the text it was supposed to check.
  A deliberate compiler error gave Scribe live syntax marks, with limits
  worth recording rather than hiding.
---

A syntax checker should be the least exciting way to run a program: it should
never run it. Wrench's I2 roadmap item asked for that distinction to become a
shared Wren service, proven first in Scribe. Pause while typing, see an error
on the right line, fix it, and watch the mark disappear.

The vendored wasm has an interpreter but no exported compile-only function.
The proposed shortcut was to put the entire source inside an uncalled
`Fn.new { ... }`. Wren would have to compile the body to make the function,
while leaving its statements unexecuted.

It worked for `System.print(42)`. That was the easy test.

## A class is legal; its scope is different

The first useful counterexample was a module variable referenced from a class:

```wren
var Answer = 42
class Example {
  static answer { Answer }
}
```

Wren allows classes inside functions. The failure was subtler: inside the
wrapper, the getter could no longer resolve `Answer` as the module variable
it had been in the original program. The real VM reported an undefined
variable. Moving a whole program into a function changes its meaning even
when the grammar accepts the move.

Then came the more decisive failure. The source being checked could be:

```wren
}
System.print("escaped")
Fn.new {
```

The added wrapper supplied exactly the opening and closing braces this text
needed. The interpreter returned success and printed `escaped`. Half-written
code is the normal input to a typing-pause checker. A wrapper whose safety
depends on balanced user braces is unsuitable for the job.

These experiments used the W0 harness from PR #1003. No pretend compiler:
Bun loaded the existing wasm, the harness collected output and error
callbacks, and the tests kept both failures as executable evidence.

## Making failure unconditional

An alternative was to append an invalid byte and discard its diagnostic.
That kept the source at module scope, but it had a different trap. Given
`var a =` followed by the invalid byte, Wren reported only the invalid-byte
error. Filtering the sentinel would have produced an empty diagnostics list
for an unfinished declaration.

The working variant puts a complete, invalid statement *before* the source:

```wren
break
```

There is no surrounding loop. Wren reports that error, keeps parsing, and
ultimately discards the compilation instead of starting a fiber. The later
source cannot retroactively put the first statement inside a loop.

The helper removes only that exact error on the first line. The remaining
messages retain their text and subtract the prefix's line count. There is
no closing wrapper to become part of an unfinished string or comment.
Classes, imports, forward module references, foreign declarations and
multiple errors all get exercised against the shipped compiler. For invalid
programs, tests compare the messages and line numbers with raw compilation.

A shebang needed a small correction: Wren recognizes `#!` only at the start
of the input. Turning that first comment into `//` preserves its source line
while allowing the guard to precede it.

## The guard is useful, not complete

Reading the pinned compiler exposed a limitation the happy-path tests had
not shown. Once Wren has a compiler error, it skips constant-pool bookkeeping
and function finalization. A program containing 65,537 distinct numeric
constants fails ordinary compilation at the 65,536-constant limit. The live
check returns no diagnostics for that same source. There is now a test that
records this limitation explicitly.

The helper therefore promises syntax diagnostics without executing source;
it does not promise a successful Run. Import loading and foreign binding
also remain runtime operations. A missing module can be syntactically valid.
A future Wren fork should expose a proper compile-only entry point, at which
point this workaround can go away.

The capacity experiment also settled where the work belongs. On this machine,
the check took about 490 ms, including cold worker startup. That is long
enough to freeze a desktop if it runs on the UI thread.

Scribe now keeps a lazy checker worker per window. The worker reuses the
wasm engine but allocates and frees a fresh VM for each check. A failed
compilation still changes module bookkeeping, so retaining the scratch
module would let earlier drafts influence later ones. The worker imports no
app services and cannot reach the run VM's host callbacks. Closing the
window disposes it; cancellation terminates active work; a timeout bounds
pathological compiler inputs.

![The checker prefixes a guard error, compiles in a worker, then removes the guard diagnostic and maps user lines.](./assets/the-error-that-keeps-wren-from-running/check.svg)

## Which error owns the gutter?

Once checks run asynchronously, the editor needs a rule for late answers.
Run takes ownership of diagnostics for the current revision and cancels any
pending typing check. The next edit clears those marks and starts a new
350 ms debounce. An older check cannot erase a runtime error. An older run
that finishes after an edit can still print its output, but cannot mark the
new source.

That logic lives in Scribe's store and has tests for both race directions.
The view continues handing closed diagnostic values to `CodeEditor`.

Browser verification used actual keyboard input through agent-browser. The
first error appeared on line 2 while the print statement stayed silent;
fixing it cleared the mark and gutter, and Run produced the output. Real
typing also exposed a test-driving mistake: automatic bracket insertion left
an extra closing brace in the multiline sample. Reading the screenshot
caught it. The test needed correcting before it could say anything about
valid class syntax.

The useful lesson was to test the boundary, not just the intended examples.
An uncalled function is not a module, a compiler's error recovery is not a
compile-only API, and an empty list of live diagnostics is not proof that a
program will run. Those distinctions are now in the code, the tests, and the
[spike report](../docs/wren-compile-check.md).
