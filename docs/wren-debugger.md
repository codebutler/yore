# Wren debugger (Wrench W2)

Breakpoints, stepping, a call stack and locals for Wren programs running in a
worker VM (`docs/wren-workers.md`). Scribe is the first consumer; Wrench's F18
debugger builds on the same pieces.

## Layers

| Layer | Where | Owns |
|---|---|---|
| VM (fork) | `codebutler/wren` `src/include/wren.h` | the line hook, compiler-recorded variable names, stack/variable inspection |
| bridge | `vendor/wren/wren_host.c` (`wren_debug_*`) | breakpoints, step state, the pause decision per line, value display |
| worker | `js/wren/debug-engine.ts` | snapshot of a stop, blocking on `Atomics.wait`, breakpoint sync |
| client | `js/wren/worker-client.ts`, `debug-protocol.ts` | the shared control block, the `WrenDebugger` handle |
| API | `js/wren/index.ts` | `attributePause`: caller line numbers, library frames |

### The fork's C API

```c
typedef void (*WrenLineHookFn)(WrenVM* vm, const char* module, int line);
void wrenSetLineHook(WrenVM* vm, WrenLineHookFn hook);   // NULL = off

int  wrenGetStackFrameCount(WrenVM* vm);
bool wrenGetStackFrame(WrenVM* vm, int frame, WrenStackFrame* out); // module, function, line
int  wrenGetFrameVariableCount(WrenVM* vm, int frame);
const char* wrenGetFrameVariable(WrenVM* vm, int frame, int index, int slot);
int  wrenGetModuleVariableCount(WrenVM* vm, const char* module);
const char* wrenGetModuleVariableAt(WrenVM* vm, const char* module, int index, int slot);
const char* wrenGetSlotClassName(WrenVM* vm, int slot);
```

The hook fires before the first instruction of a new line, on function entry,
on every loop back-jump, and on a fiber switch. Returning to the rest of a line
that already fired does not fire it again (Lua's rule), which is what makes
Step Over and Step Out land on the next line rather than the call's own. The
hook may `wrenAbortFiber`. Frame and
variable reads work inside the hook and inside foreign methods.

Local names are recorded per `ObjFn` in `FnDebug.variables`: name, stack slot
and the bytecode range where the local is in scope, plus captured-variable
names. Visibility is computed from the frame's instruction offset, so a local
appears from the line after its declaration and disappears at its block's end.

### No hook, no cost

The interpreter loop lives in `src/vm/wren_interpreter.inc` and is compiled
twice: the plain loop (identical to the old one) and a hooked loop. The
trampoline picks one; installing or removing a hook from a foreign method or
from the hook itself hands execution to the other at the current instruction.
Two cheaper-looking designs were measured first and rejected: a per-instruction
`vm->lineHook` test (natively +1–24%) and a swapped computed-goto table (fine
natively, +5–60% in wasm under V8).

Measured with `node scripts/bench-wren-hook.mjs <baseline wren.mjs>` (node 26 /
V8, fastest of 7, baseline = the pre-hook VM built with the same emcc 6.0.9):

| program | baseline | hook off | hook on (no breakpoints) |
|---|---:|---:|---:|
| fib(25) | 15.3 ms | 13.8 ms (−10%) | 25.6 ms (+67%) |
| 2M-iteration loop | 125.8 ms | 124.6 ms (−1%) | 202.7 ms (+61%) |
| 600K method calls | 33.4 ms | 32.6 ms (−2%) | 63.2 ms (+89%) |
| strings (toString/join/split) | 55.7 ms | 56.2 ms (+1%) | 56.7 ms (+2%) |

Natively (the fork's `test/benchmark` suite, same method) every benchmark is
within ±2% of `main` except map_numeric at −5%; run-to-run noise on this host
is about ±2%. "Hook off" being slightly faster is code layout, not a win.
Bun (JavaScriptCore) timings swing 2–3× between runs of the *same* wasm, so
they are not usable for this comparison. "Hook on" is the cost of a debugged
Scribe Run; REPL lines and library dispatch never install the hook.

## Stops, pause and stepping

A stop happens only on lines of the interpret being debugged. Every caller
interpret is compiled into module `main` after a pad of blank lines, and that
pad only grows (`source-lines.ts`), so each interpret owns a line range above
everything compiled before it. The hook's offset is that pad: stdlib, core, and
closures from an earlier Run or REPL submission sit at or below it and run
through, the same way library code does. Step Into from a line that calls any
of them lands on the next line of *this* interpret, including user callbacks
this interpret itself compiled. Pause waits for one of those lines too, so a
loop inside an older closure is not interrupted until it returns.

A stop blocks the worker thread in `Atomics.wait`. A blocked (or looping)
worker cannot receive messages, so everything the client sends goes through a
`SharedArrayBuffer` control block (`debug-protocol.ts`): the resume word, a
pause flag, and a versioned breakpoint list. The hook polls it every 1024
lines while running and on every resume, so Pause and breakpoint edits reach a
runaway loop within microseconds. Stop needs none of this: disposing the VM
terminates its worker, stopped or not.

Snapshots carry each frame's function, module, line and variables, plus the
script's own top-level variables. Values are formatted in C without running
Wren code (no `toString`): numbers like Wren's own, strings quoted and cut at
200 bytes, lists one level deep (20 items), maps as a count, instances as
`instance of Name`, classes by name.

## Scribe

- Breakpoint gutter via `CodeEditor.breakpoints(lines)` /
  `onToggleBreakpoint(line)`; the stopped line via `executionLine(line)`.
- Toolbar: Continue, Pause, Step Over, Step Into, Step Out, next to Run/Stop.
- Call Stack (library frames collapsed to `[library code]`) over Locals
  (the selected frame's locals, then globals), in a SplitView beside the
  editor that opens at the first stop.

## Gaps

- **Breakpoints stay on their line number when lines are inserted above
  them.** The editor reports clicks and the app owns the set; nothing maps
  breakpoints through edits yet.
- A breakpoint on a line that compiles to no bytecode (blank, a comment, a
  lone `{`) never fires; there is no snapping to the next executable line.
- Slots a hook or foreign method gets from `wrenEnsureSlots` are not cleared
  by the VM, so `wren_host.c` nulls them before anything that can allocate.
  Clearing them in the fork's `wrenEnsureSlots` is the general fix.
- Only editor Runs are debugged. Code defined by a Run and later called from
  the REPL or a Bus handler does not stop. The reverse is also true: a Run
  does not stop inside closures an earlier interpret left in the VM, and a
  breakpoint cannot land on them by sharing a line number with the editor.
- Map entries, instance fields and nested list items beyond one level are not
  expandable. The VM API has no field-name table (fields are compiled to
  indices) and no map iteration by index; both are small fork additions.
- Returning to a fiber after `Fiber.yield` re-reports the caller's line once.
- Scribe has no keyboard shortcuts for stepping: plain F-keys do not reach
  the keymap while the editor has focus.
- Frames are capped at 256 per snapshot.

## For W3 and F18

- **W3 (watchdog)** is done, without the line hook: arming it for every run
  measured +62–107%, so the fork gained a cheaper interrupt hook instead
  (`docs/wren-watchdog.md`). A debugged run is still ended through it, and a
  program stopped here is never reported as not responding.
- **F18 (Wrench debugger):** needs breakpoints that follow edits, Run To
  Cursor (a one-shot breakpoint), Set Next Statement (a new fork API to move
  the innermost frame's ip within its function, only between statements),
  Quick Watch / data tips (evaluate an expression in a stopped frame — needs a
  fork API to compile against a frame's locals), and field/map expansion.
- **Edit and Continue, mode 1 (edit while running)** is done; see below.
  Mode 2 (edit in break mode) is F18's.

## Edit and Continue

### The fork's API (codebutler/wren#3)

```c
WrenReplaceResult wrenReplaceMethods(WrenVM* vm, const char* module,
                                     const char* target, const char* source,
                                     const char** detail);
```

It copies every method `source` defines (instance and static) into `target`,
a class of the same module, and adds the ones `source` adds. The design held
up: a method body is a closure in the class's method table and each `ObjFn`
carries its own line and variable tables, so a replaced method brings its
debug info with it, and a frame already running the old closure keeps it
until it returns. Three things were less obvious:

- **Subclasses copy.** Wren copies a superclass's method entries into a
  subclass when the subclass is created, so a swap walks the heap and
  updates every subclass whose entry is still the old one (an override
  stays). Wrench needs this: `Me` is an instance of the boot subclass
  `Form1__Run_`, not of `Form1`. The walk may allocate, so it collects first;
  every class left on the heap list is then reachable for the whole walk.
- **Fields are numbered by first use.** A count check would let a reordered
  or renamed field read another field's slot. The compiler now records each
  class's own field names (a `FIELD_NAMES` instruction after the class body,
  emitted only for classes with fields), and the swap compares them by name,
  in order. The same table is what F18 needs to show instance fields.
- **Static fields are upvalues** of the methods that use them. The new
  closures are pointed at the old upvalues of the same name, so `__count`
  keeps its value.

It refuses, changing nothing, with `SUPERCLASS_CHANGED`, `FIELDS_CHANGED`,
`METHOD_REMOVED` (a changed arity is a different signature), `NOT_FOUND` or
`UNSUPPORTED`; `detail` names the field or signature.

### js/wren

- `WrenVM.hotSwap(source, className, { library? })` renames the class
  declaration in `source` to a temporary name, compiles it into the running
  program, then calls `wrenReplaceMethods` (engine `replaceMethods`, a
  worker request queued like an interpret). It waits for earlier interprets
  and returns `ok`, `compile-error` (with the line) or `restart-required`
  (with the reason and detail); its error records are returned, not sent to
  `onError`.
- **Line ranges.** W2 gives every interpret its own line range and treats
  earlier ones as library code. A swap is the running program's own code, so
  it compiles in that program's range and a swapped method reports the
  caller's lines exactly as the original did. Embedder glue that must not
  take a range of its own — an event dispatch, a boot line, a Watch — is
  interpreted with `{ library: true }`; without it, every error in a method
  from an earlier interpret lost its line.
- Covered by executed tests (`js/wren/hot-swap.test.ts`), including a swap
  queued behind a spinning handler that the watchdog's End frees.

### Wrench

`js/apps/wrench/edit-continue.ts` plans an apply (the form's class alone,
padded to its own lines; edits outside it, or a renamed class, need a
restart). `RunHandle.applyCode` joins the run's dispatch chain, so it waits
for the running handler, coalesces, reads the latest code when it runs, and
refreshes the handler table; when the set of handlers changes it re-swaps the
boot class so its `raise_` table (events raised by property assignments)
lists the new ones. Triggers: a typing pause (800 ms, silent unless it needs
a restart) and the Apply Code Changes button (reports compile errors, asks
Restart / Keep Editing).

### For mode 2 (F18, edit in break mode)

- Paused at a breakpoint, the stopped worker blocks in `Atomics.wait`, so a
  swap cannot be a queued worker request: it has to travel through the
  debugger's shared control block (a "replace" command the line hook
  services, compiling and swapping on the paused thread) or run from inside
  the hook.
- The frame on the stack keeps its old closure (already true); Continue
  finishes the old body. "Edit the current line and re-run it" needs Set Next
  Statement, which is a separate fork API.
- The debug engine keeps one offset per armed interpret; a swapped method
  compiled into the program's range already reports the right lines, but
  breakpoints set on the edited method must be re-armed against the new
  closure's line table (they are per line, so nothing to remap if lines did
  not move; lines that moved need breakpoints that follow edits).
