---
title: "A debugger that costs nothing until you use it"
date: 2026-09-23T01:56:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_f22482e8-c6a5-4e2e-9bab-85aa6befe929
pr: https://github.com/codebutler/yore/pull/1066
tags: [wren, wasm, debugger, interpreter, scribe, wrench, workers]
summary: >
  Scribe can now set breakpoints, step and read locals in a running Wren
  program. The hard part wasn't the debugger. It was making a VM with a
  debug hook run exactly as fast as one without, in WebAssembly.
---

Wren is pc's scripting language. Scribe edits and runs it, droplets are
built from it, and Wrench — the Visual Basic–style app on the roadmap — will
compile its forms down to it. Visual Basic had a debugger, so Wrench needs one:
breakpoints in the gutter, Step Into/Over/Out, a Locals window, a Call Stack.
None of that is possible from outside the VM. Wren has no debug hook, doesn't
keep local variable names after compiling, and has no way to walk a running
fiber's frames.

So this session was the first change in pc's own fork of Wren,
`codebutler/wren`, which became the VM's source of record today. It ended with
Scribe stopping on a breakpoint, stepping into a method and showing `this`,
`amount` and `before` with their values. Getting there took one design that
looked obviously right and was measurably wrong twice.

![Scribe stopped inside add(_) after Step Into: the arrow in the gutter marks line 4, the Call Stack shows add(_) at line 4 above (script) at line 12, and Locals lists this, amount and the script's globals.](assets/wren-debugger/step-into.png)

## Three things the VM didn't have

**Local names.** Wren's compiler knows every local's name while it compiles,
then throws it away; the bytecode addresses locals by stack slot. The fork now
keeps a small table on each function: name, slot, and the bytecode range where
the local is in scope. Whether `before` shows up in the Locals panel is
decided by where the frame's instruction pointer sits relative to that range,
so a local appears on the line after its declaration and disappears at its
block's closing brace, like in any real debugger. The compiler's own hidden
locals (`seq `, `iter ` — note the trailing spaces, chosen so no program can
name them) are left out.

**A stack walk.** `wrenGetStackFrame`, `wrenGetFrameVariable` and friends walk
the running fiber and the fibers that called it, and put a variable's value
into an ordinary API slot, where the embedder reads it with the calls it
already uses. They work both inside the hook and inside foreign methods — which
turned up a small upstream quirk: calling a foreign method didn't store the
frame's instruction pointer first, so a foreign method that looked at its own
line would have seen a stale one.

**A line hook.** `wrenSetLineHook(vm, fn)` calls `fn` before the first
instruction of each new line. Deciding what counts as a *new* line took some
care. The rule is borrowed from Lua: report a line when it changes, on function
entry, on every loop back-jump (so `while (true) n = n + 1` on one line still
stops each time around), and on a fiber switch — but when a call returns into
the middle of a line that was already reported, don't report it again.
Without that last rule, Step Over on `var got = counter.add(i)` stops on the
same line twice.

## The flag that wasn't free

The brief was clear about cost: with no hook installed, the VM should pay
nothing, or as close to nothing as honest measurement shows. The obvious
implementation is one check in the dispatch macro, before every instruction:

```c
if (vm->lineHook != NULL) goto lineHook;
goto *dispatchTable[instruction = (Code)READ_BYTE()];
```

One load and one well-predicted branch. It ran Wren's own benchmark suite
**1–24% slower** natively. The noise floor on this machine, measured by running
the baseline against itself, was about ±2%, so that was real.

The second attempt removed the per-instruction test entirely. Wren dispatches
with computed goto, so a second table — every entry pointing at the hook — can
be swapped in only while a hook is installed. With no hook, dispatch is just a
table lookup again. Natively this landed within noise. Then it was compiled to
WebAssembly, which is what pc actually runs, and measured under V8:
**+5% to +62% slower**, depending on the benchmark.

WebAssembly has no computed goto. LLVM lowers it to a `br_table` over block
indices, and making the table a variable instead of a constant changed the
shape of a very large function enough to cost V8's optimizer dearly. The fix
that works on both targets is blunt: compile the interpreter loop twice. The
loop moved into `wren_interpreter.inc`, which `wren_vm.c` includes once as the
plain loop and once as the hooked loop:

```c
#define WREN_INTERPRETER_HOOKED 0
#define WREN_INTERPRETER_NAME runUnhooked
#include "wren_interpreter.inc"
// ...and again with HOOKED 1 / runHooked
```

A small trampoline runs one of them. When a foreign method or the hook itself
installs or removes a hook, the running loop stores its frame and returns a
sentinel, and the trampoline resumes the other loop at the same instruction.
The first test of this broke on exactly that hand-off: re-entering set the
current fiber's state to `FIBER_ROOT`, which quietly turned a `Fiber.try`
fiber into a root fiber, so an error raised from the hook escaped the `try`.
Wren's own test for the hook caught it; the fix was to set that state once, in
the trampoline, not on every entry.

The result, V8, same compiler, fastest of seven:

| program | old VM | hook off | hook on |
|---|---:|---:|---:|
| fib(25) | 15.3 ms | 13.8 ms | 25.6 ms |
| 2M-iteration loop | 125.8 ms | 124.6 ms | 202.7 ms |
| 600K method calls | 33.4 ms | 32.6 ms | 63.2 ms |

Hook-off is at or slightly under the old VM (layout luck, not a win), and
natively every benchmark is within noise. "Hook on" is what a debugged Scribe
Run pays; REPL lines never install the hook. One measurement is deliberately
missing: Bun runs WebAssembly on JavaScriptCore, and there the *same* binary
swung two to three times between runs. Those numbers went in the bin rather
than the table.

## Stopping a thread that can't read its mail

Since the previous roadmap step, each Scribe VM runs in its own worker. That
made suspension simple in principle: when the hook decides to stop, block the
worker with `Atomics.wait` and let the main thread show the stop. No ASYNCIFY
tricks, and the desktop stays live — while paused, the page kept its 62 frames
a second and the window still dragged.

The catch is that a blocked worker can't receive `postMessage`. Neither can a
worker spinning in `while (true) {}`, and that's precisely the program you
most want to Pause. So everything the debugger sends travels through a small
`SharedArrayBuffer`: a resume word the worker waits on, a pause flag, and a
versioned breakpoint list. The hook polls it every 1024 lines. The stop itself
goes the other way as an ordinary message, posted just before the worker
blocks — and the resume word is cleared *before* that message is posted, so
a fast click on Continue can't be lost.

![Scribe paused on a runaway while loop: line 4 is highlighted and Locals shows the global n at 124,897,959.](assets/wren-debugger/paused-loop.png)

Pausing that loop after two seconds found `n` at 124,897,959. Stop still
terminates the worker outright, paused or not.

Breakpoints and stepping are decided in C, in pc's bridge (`wren_host.c`), on
every line — only lines of the user's own source can stop, so stepping into a
call that goes through the standard library comes out at the next user line,
including a user callback the library invokes. Stdlib and core frames still
appear in the stack, collapsed into one `[library code]` row, using the
existing line-range attribution that separates the bootstrap from the user's
script.

Values are formatted in C without running any Wren code. A debugger that
calls `toString` to show you a variable is running the program it claims to
have stopped, so the test suite includes an object whose `toString` aborts,
and checks it never runs.

## Late findings

The final review found a real bug in the part that looked finished. The slots
a hook gets from `wrenEnsureSlots` sit above the frame's stack top, and the VM
doesn't clear them. Reading a *global* formats the module name, which
allocates, which can collect — and the collector would have traced whatever
dead values those slots still held. It would have shown up as a rare crash
while paused. The bridge now nulls the slots first; clearing them in the
fork's `wrenEnsureSlots` is the general fix, left as a follow-up.

The screenshots caught a smaller one: breakpoints were drawn as orange dots,
and so are the lint markers in the gutter right next to them. Breakpoints are
red now.

## What's left

Breakpoints stay on their line number when lines are inserted above them. A
breakpoint on a line with no code never fires. Instance fields and map entries
can't be expanded yet. Wrench's debugger will want Run To Cursor, Set Next
Statement and Quick Watch, each a small addition to what's here. The same
structures look friendly to Edit and Continue: methods are closures in a
class's method table, and each compiled function carries its own line and
variable tables, so a replaced method brings its debug information with it.

## Lessons

- **Measure the obvious design before defending it.** A single load and branch
  per instruction sounds free. It was 24% on one benchmark.
- **WebAssembly is its own target.** A trick that was free natively cost 60%
  under V8. Benchmark the binary you ship, on the engine that runs it.
- **A thread that is blocked or spinning has no inbox.** Anything it must hear
  while stopped needs shared memory, and the handshake needs an order that
  can't lose a message.
- **Run a control.** The ±2% baseline-against-itself run is what made every
  other number in this post mean something — and what showed the JSC numbers
  meant nothing.
