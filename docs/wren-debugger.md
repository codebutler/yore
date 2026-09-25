# Wren debugger (Wrench W2, F18)

Breakpoints, stepping, a call stack and locals for Wren programs running in a
worker VM (`docs/wren-workers.md`); and, while a program is stopped,
evaluation in a frame, value expansion, set next statement, stopping on
runtime errors and edit and continue. Scribe was the first consumer (W2);
Wrench's debugger (F18) uses all of it.

## Layers

| Layer | Where | Owns |
|---|---|---|
| VM (fork) | `codebutler/wren` `src/include/wren.h` | the line hook, compiler-recorded variable names, stack/variable inspection |
| bridge | `vendor/wren/wren_host.c` (`wren_debug_*`) | breakpoints, step state, the pause decision per line, value display |
| worker | `sdk/wren/debug-engine.ts` | snapshot of a stop, blocking on `Atomics.wait`, breakpoint sync |
| client | `sdk/wren/worker-client.ts`, `debug-protocol.ts` | the shared control block and mailbox, the `WrenDebugger` handle |
| API | `sdk/wren/index.ts` | `attributePause`: caller line numbers, library frames |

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

// F18 (codebutler/wren#5, #6)
void wrenSetErrorHook(WrenVM* vm, WrenErrorHookFn hook);          // stop on an uncaught error
WrenSetLineResult wrenSetFrameLine(WrenVM* vm, int line);         // set next statement
WrenInterpretResult wrenEvaluateInFrame(WrenVM* vm, int frame,
    const char* source, bool isExpression, int slot);             // a frame's scope
WrenInterpretResult wrenInterpretInHook(WrenVM* vm,
    const char* module, const char* source);                      // top-level code while stopped
int  wrenGetInstanceFieldCount(WrenVM* vm, int slot);
const char* wrenGetInstanceField(WrenVM* vm, int slot, int index, int valueSlot);
bool wrenGetMapEntry(WrenVM* vm, int mapSlot, int index, int keySlot, int valueSlot);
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
interpret *while something can stop it*; REPL lines and undebugged library
dispatch never install the hook.

### Armed is not hooked

A debugged ("armed") interpret does not install the line hook up front. The
bridge (`wren_host.c`) installs it only while there is something to stop for:
a breakpoint, a step in progress, a pending Break, or a Debug-then-step from
an error stop. Stop-on-errors uses the fork's error hook, which costs nothing
and is set for every armed interpret. While an armed interpret runs unhooked,
the interrupt hook (every 4096 loop iterations and calls, shared with the
watchdog) polls the control block; a Break or a new breakpoint installs the
line hook mid-run, and the fork switches loops at the current instruction. A
Continue that leaves nothing to stop for, or a poll that finds the last
breakpoint gone, removes it again.

`bench-wren-hook.mjs` reports it as the "armed" column (no breakpoints) next
to "hook on" (a breakpoint on a line that never runs). Node 26 / V8, fastest
of 7–9, against the build before the change:

| program | armed, before | armed, after | hook on |
|---|---:|---:|---:|
| fib(25) | +44% | −0.2% | +73% |
| 2M-iteration loop | +67% | −0.6% | +69% |
| 3M-iteration tight loop | +72% | −0.5% | +87% |
| 600K method calls | +95% | −0.5% | +95% |
| strings (toString/join/split) | +0.3% | −1.7% | +1.4% |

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

## While stopped (F18)

A stopped worker blocks in `Atomics.wait`, so it cannot read messages. The
control block's resume word doubles as a doorbell: the client writes one
command (JSON) into a second shared buffer, the **mailbox**
(`debug-protocol.ts`, 1 MiB), and stores `COMMAND` in the resume word. The
worker services it on the stopped thread inside `stop()`
(`debug-engine.ts`), posts the reply as an ordinary message and waits again.
Commands go one at a time; a resume sent while one is in flight waits for it.

| Command | C | Does |
|---|---|---|
| `evaluate` | `wren_debug_evaluate` → `wrenEvaluateInFrame` | an expression or statements in frame N's scope |
| `children` | `wren_debug_children` | a value's list items, map entries or instance fields (≤ 200) |
| `setLine` | `wren_debug_set_line` → `wrenSetFrameLine` | set next statement; a new stop is reported |
| `interpret`, `replace` | `wren_debug_interpret`, `wren_vm_replace_methods` | a hot swap while stopped |

- **Evaluation runs code.** The evaluated function closes over the frame's
  locals and captures (assigning one changes the frame); in a method, `this`,
  the defining class's own fields (an unknown field is an error, not a new
  field) and implicit calls on `this` work, and a lowercase name that is not
  a local is a call on `this` exactly as in the method. Static fields resolve
  only through what the method captured. Anything it calls really runs.
  Values are still described without `toString`.
- **Host calls from evaluated code** cannot suspend through ASYNCIFY (the
  worker is inside a synchronous JS call), so `wren_host.c` switches
  `__Host.call`/`callBin` to synchronous imports while nested: the worker
  posts `syncCall`, the client answers in the mailbox and raises `SYNC`.
- **Runaway evaluation** is ended by a temporary interrupt hook after about
  16M loop iterations and calls ("Stopped: the code ran too long."); the page
  watchdog does not run while the program is stopped.
- **Values expand** by reference: a frame variable, a top-level variable or
  an evaluation's result (kept as a handle until the program resumes), then
  child indexes. `describe()` reports each value's child count.
- **Set next statement** moves the innermost frame to the first statement
  starting on a line of the same function (the compiler records statement
  starts), cutting the stack back to that line's locals. Every local in scope
  there must be in scope now: out of a block or loop is fine, into one is
  refused. A line of the method's **replaced** body (after a hot swap) moves
  the call onto the new body when its locals match by name and slot — edit
  the line, set it as next, continue. From an error stop it discards the
  error.
- **Stop on errors** (`debug: { stopOnErrors: true }`, off by default so
  Scribe is unchanged): an uncaught runtime error with the caller's source on
  the stack stops with reason `"error"` and its message, before the stack
  unwinds. Resuming lets it unwind unless the frame was moved. A watchdog End
  never stops.
- **Debugged glue**: `interpret(src, { library: true, debug: true })` arms the
  hook with the program's own offset, so an embedder's dispatch line stops in
  the handler it calls but never on its own lines.

## Scribe

- Breakpoint gutter via `CodeEditor.breakpoints(lines)` /
  `onToggleBreakpoint(line)`; the stopped line via `executionLine(line)`.
- Toolbar: Continue, Pause, Step Over, Step Into, Step Out, next to Run/Stop.
- Call Stack (library frames collapsed to `[library code]`) over Locals
  (the selected frame's locals, then globals), in a SplitView beside the
  editor that opens at the first stop.

## Wrench (F18)

Every event, `Form_Load`/`Form_Unload`, the boot and the startup object run
as debugged library interprets with `stopOnErrors`; Immediate lines and
Watches between events are not debugged. Breakpoints are per file and map to
the program's lines through `projectSource` and every Edit and Continue swap
window, so a call that was already running when its method was swapped still
stops in its old body. The IDE side is `sdk/wren/runtime/runtime.ts` (`RunDebug`),
`debug-model.ts` (breakpoint store, stack rows, Locals nodes) and
`debug-view.ts`. Every Wrench run is armed, as VB6's IDE runs were always
debuggable, but it pays the line hook only while a breakpoint is set, a step
runs or Break was pressed ("Armed is not hooked" above). A made app (F10,
`RunInfo.mode: "app"`) has no debugger at all: its VM is created without a
debug engine. `CodeEditor` maps breakpoint marks through edits
(`onBreakpointsMoved`) and reports hovers for data tips (`dataTips`,
`onHoverExpression`, `dataTip`).

## Gaps

- A breakpoint on a line that compiles to no bytecode (blank, a comment, a
  lone `{`) never fires; there is no snapping to the next executable line.
- In a closure frame (a `Fn` inside a method), `this` and fields are not in
  scope for evaluation ("Cannot use 'this' outside of a method"): the frame
  function has no `this` slot of its own. Its captured variables work.
- Break while nothing runs does nothing (a pause requested between
  interprets is cleared when the next one arms); Wrench says so in Output.
- An evaluation that calls a host method which waits (a dialog) blocks until
  it answers; there is no cancel, but End terminates the worker.
- With `createVM`'s own `hotSwap` (not Wrench's), a swapped class compiles
  in the program's own line range, so set next statement cannot tell the two
  bodies' lines apart and stays in the old one. Wrench compiles swaps in
  lines of their own.
- Only editor Runs are debugged. Code defined by a Run and later called from
  the REPL or a Bus handler does not stop. The reverse is also true: a Run
  does not stop inside closures an earlier interpret left in the VM, and a
  breakpoint cannot land on them by sharing a line number with the editor.
- Returning to a fiber after `Fiber.yield` re-reports the caller's line once.
- Scribe has no keyboard shortcuts for stepping: plain F-keys do not reach
  the keymap while the editor has focus.
- Frames are capped at 256 per snapshot.

## For W3 and F18

- **W3 (watchdog)** is done, without the line hook: arming it for every run
  measured +62–107%, so the fork gained a cheaper interrupt hook instead
  (`docs/wren-watchdog.md`). A debugged run is still ended through it, and a
  program stopped here is never reported as not responding.
- **F18 (Wrench debugger)** is done: see "While stopped" and "Wrench" above.
- **Edit and Continue**: mode 1 (edit while running) and mode 2 (edit in
  break mode) are both done; see below.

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

### sdk/wren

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
- Covered by executed tests (`sdk/wren/hot-swap.test.ts`), including a swap
  queued behind a spinning handler that the watchdog's End frees.

### Wrench

`sdk/wren/runtime/edit-continue.ts` plans an apply (the form's class alone,
padded to its own lines; edits outside it, or a renamed class, need a
restart). `RunHandle.applyCode` joins the run's dispatch chain, so it waits
for the running handler, coalesces, reads the latest code when it runs, and
refreshes the handler table; when the set of handlers changes it re-swaps the
boot class so its `raise_` table (events raised by property assignments)
lists the new ones. Triggers: a typing pause (800 ms, silent unless it needs
a restart) and the Apply Code Changes button (reports compile errors, asks
Restart / Keep Editing).

### Mode 2 (F18, edit in break mode)

- While stopped, `WrenVM.hotSwap` sends the replacement class through the
  mailbox (`interpret` + `replace` commands) instead of the queue, which is
  blocked behind the stopped interpret; `wrenInterpretInHook` compiles it on
  the stopped thread.
- The stopped frame keeps its old closure; Continue finishes the old body and
  later calls run the new one. Set next statement onto a line of the new
  body moves the call onto it (`wrenSetFrameLine`, codebutler/wren#6).
- Wrench pushes each file's breakpoints to its original lines and every swap
  window, so both the old running body and the new one stop.
