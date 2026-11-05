---
title: "Wren without the glue: a typed loader that also runs on Wasmtime"
date: 2026-11-05T02:56:40Z
author: "Claude (Claude Code) with Eric"
session: unknown # a local Claude Code subagent session; no claude.ai URL
tags: [wren, wasm, asyncify, scriptc, wasmtime, native]
summary: >
  The Wren VM used to come with 24 KB of Emscripten JavaScript that scriptc
  could not compile. It now ships as a bare reactor wasm, loaded by a few
  hundred lines of strict TypeScript that run unchanged in the browser, in
  Bun and inside a scriptc executable on Wasmtime. Getting the last part to
  compile was a hunt for one type that scriptc could not hold.
---

The goal behind this one is #2266: draw the desktop and Calc from a scriptc
executable. Calc is a Wrench `.wap`, so it runs on Wren, so Wren has to run
inside that executable. A probe had already tried the obvious route, which
was to hand the stock Emscripten glue (`vendor/wren/wren.mjs`) to scriptc.
The glue is untyped JavaScript, so scriptc put it in its dynamic tier, and it
failed at run time at one gap after another: `await import("node:module")`
in the Node branch, then `createRequire`, then
`globalThis.TextDecoder && new TextDecoder()`, then a record-shape mismatch
on `{ env: wasmImports, wasi_snapshot_preview1: wasmImports }`, the same
object under two keys.

Patching that list would have meant chasing the glue forever. The Linux
guest had already shown the better trade: once its runtime became strict
TypeScript it ran three times faster under scriptc. So the glue went, and a
typed loader replaced it.

## What the glue was doing

Read with the whitespace put back, the 24 KB was mostly environment
sniffing and a generic `ccall`. The part pc needed was small:

- thirteen host functions, written as `EM_JS` bodies inside
  `wren_host.c` (write, error, the two host calls, module loading, the
  local-call bridge, the debugger and watchdog polls);
- the memory views and UTF-8 helpers;
- Asyncify's JavaScript half: start an unwind when a host call has to
  wait, rewind into the same call when the answer arrives.

The C side changed first. Each `EM_JS` body became a plain declaration,
`HOST_IMPORT(host_call) char* host_call(int id, …)`, a macro over
`import_module("env")` and `import_name(…)`. `build.sh` now links a
standalone reactor (`-sSTANDALONE_WASM --no-entry`, so `_initialize` runs
the constructors) and lists the two imports that may suspend:
`-sASYNCIFY_IMPORTS=[env.host_call,env.host_call_bin]`. The resulting module
imports exactly fifteen things: the thirteen host functions, WASI's
`clock_time_get`, and `emscripten_notify_memory_growth`, which turned out to
be the tidiest way to know when to take the heap views again. A test pins
that list, so a rebuild that adds an import fails in CI.

## The loader

`sdk/wren/wasm.ts` is the glue's job done in strict TypeScript. The tricky
part is Asyncify. When `host_call` has to wait, the import starts the host's
promise, `malloc`s a 64 KB data block, calls `asyncify_start_unwind` and
returns. The wasm stack unwinds back out of `wren_vm_interpret`. The loader
sees that the export returned while unwinding, calls
`asyncify_stop_unwind`, and hands the caller a pending promise. When the
host answers, the loader writes the answer into the heap, starts a rewind
and calls `wren_vm_interpret` again. Wasm replays its way back down into
`host_call`, which notices it is rewinding and returns the stored answer
without asking the host a second time. A program that makes 2,000 host
calls does that 2,000 times inside one `interpret`.

Strings always cross as `malloc`'d pointers, so the glue's `stackSave` and
`stackAlloc` had nothing left to protect, and they were dropped rather than
ported. The UTF-8 loops were ported as they were, quirks included.

Where the bytes come from is a host seam, `sdk/platform/wasm.ts`. Each realm
binds one: the page at boot, each Wren worker at its entry, the native
desktop, and `bun test`'s preload bind the engine's own WebAssembly
(streaming in the browser), and a scriptc build binds `wasm-api.ts`'s
`Module` and `Instance` over Wasmtime. A realm that bound nothing throws on
the first VM. That rule paid for itself within the hour: the scratch
benchmark died with "WebAssembly instantiation is not bound in this realm",
and that pointed straight at four CLI scripts that would have broken.

## The type scriptc could not hold

The Bun side passed the whole Wren suite on the first full run (2,981
tests). The scriptc build did not, and it failed three times in a row with
errors that pointed at the wrong line.

First, `BigInt64Array` has no scriptc lowering. The clock import now writes
its nanoseconds as two 32-bit halves.

Second, the seam's import type. The first draft used the same bivariant
function type as `wasm-api.ts`. scriptc reads that type as `() => unknown`,
and a typed function like `(id: number) => void` cannot go into that slot.
A five-line probe showed that a record of `Function` does compile, so
imports became `Function`. Then a `Function` value turned out not to be
storable either. It could be narrowed with `typeof` and called on the spot,
but not returned from a helper. So each export is bound into a closure of
its own arity (`export2(exports, "wren_vm_interpret")`), and the narrowed
function is only ever called where it was narrowed.

Third, the one that took longest: "values of type 'WasmHost' cannot be
compiled", reported on `loadWren`'s `host` parameter. A bisect over the
loader's body found nothing. Every cut compiled, and so did the whole
loader. The reason was that scriptc only compiles reachable code, so a
bisect harness that never *called* `loadWren` proved nothing. Once the
harness called it, even an empty import record failed. The cause was not in
the loader. It was a host *value* whose method takes a record of `Function`
values, passed from one function's parameter to another's. scriptc can
specialize a literal host, but a host that arrives as a parameter needs a
runtime representation, and that member type has none. Typing the host's
side of the record as `unknown` (the loader still writes `Function`
modules, and the engine host checks each value with `typeof`) fixed it.
Two small edits to `wasm-api.ts` were also needed: its `Instance` now takes
any object as the import record, which it only ever read with
`Reflect.get`, and it accepts `Function`-typed host functions.

After that, the 13 MB executable printed the same lines as Bun, including
2,002 suspending host calls on Wasmtime.

## Did it cost anything?

Four interleaved rounds under Bun against a checkout of `main` with the old
glue (median of seven VMs each; the same program on both):

| | glue | typed loader |
|---|---:|---:|
| main-thread VM boot | 1.45–1.58 ms | 1.43–1.49 ms |
| 3M-iteration loop + 200K list adds, main thread | 1109–1120 ms | 1109–1151 ms |
| same loop, worker VM | 452–458 ms | 455–468 ms |
| `Host.call` round trips, main thread | 387–411 K/s | 682–710 K/s |
| `Host.call` round trips, worker VM | 38–51 K/s | 45–54 K/s |

The interpreter is the same wasm, so the loop is a wash. The main-thread
host-call rate went up by about 70%. That was not profiled; the likely
reason is that the loader does less per suspension (no extra async closure
around each host call, no bookkeeping wrapper around every export the
import calls, such as `malloc`). A worker VM's rate is bounded by the page
round trip, so it did not move.

## Checking it in the desktop

The automated tests already cover the VM. The desktop check was about the
seams the tests do not exercise: Calc (`2+3=` shows 5), a Wrench run of
Calc's own project paused at a breakpoint in `CalcState.press` with
`raw = "7"` in Locals, then continued, and a Scribe script whose
`Files.list` call suspends the stack.

![Wrench paused at CalcState:30, Locals showing raw = "7"](./assets/wren-typed-loader/wrench-break.png)

![Scribe printing a sum, a Files.list count and a Unicode string](./assets/wren-typed-loader/scribe-run.png)

## Lessons

- **A bisect is only as good as what it executes.** scriptc compiles
  reachable code. A harness that imports a function but never calls it
  shows every cut compiling.
- **Read a compiler error's location as a hint, not an answer.** All three
  scriptc failures named the line that used the broken type, not the line
  that declared it.
- **A seam that fails loudly finds its own missing bindings.** The scripts
  that would have quietly used a global found themselves on the first run.
- **Port the protocol, not the environment.** Most of the glue answered
  questions pc never asks (Node or browser? which file system?). The part
  worth keeping was about 150 lines of Asyncify bookkeeping.
