# Wren workers (Wrench W1)

`createVM({ thread: "worker", stdlib, methods, binMethods, write, onError })`
returns the same `{ id, interpret(source), dispose() }` handle as the default
`thread: "main"` backend. Scribe, droplets, Slide's button scripts and the pages
of a web site (`sdk/wren/page-vm.ts`) explicitly select workers. Buzz remains on
main.

## Why ASYNCIFY + messages

Each worker owns **one Emscripten module instance and one Wren VM**. Its
ASYNCIFY stack awaits a `postMessage` host-call reply. Interprets queue within
that VM, while another worker can execute independently. The main backend
retains W0's module-wide queue, because its VMs share an ASYNCIFY stack.

The alternative examined was `sdk/system/kernel/futex.ts`: `createSab`,
`createServicer`, and `SyncVfsClient` bridge synchronous WASI syscalls through
`Atomics.wait`. Wren's existing wasm already suspends on promises; retaining
that facility avoids a second codec, bounded shared-buffer management and a
SharedArrayBuffer requirement. The page remains cross-origin isolated, but
this backend does not require SAB. No vendor bytes or build flags changed.
The SAB variant was not implemented or benchmarked: the comparison below is
against the retained main backend, not a claim about SAB performance.

`index.ts` prepares the stdlib and its host tables on the caller thread, then
sends only bootstrap source to the worker. `vm-worker.ts` imports the leaf
`main.ts` engine; it does not import the DOM/VFS/registry graph. Each VM's
worker is created on demand by `createVM`, which Scribe calls on its first Run
or REPL submission. Workers are module workers, spawned through
`createModuleWorker` (the same Blob shim as the compile checker). On GitHub
Pages Chromium blocks a top-level module worker script that `sw.js`
reconstructed (`ERR_BLOCKED_BY_RESPONSE`); `bun test` and `dev-server.py`
have no service worker, so they take the direct `Worker` path. Relative
`.ts` specifiers run throughout the graph for the production service worker.

VM options the C side needs before anything runs, `checkAnnotations` and
`randomSeed` (the fork's `wrenSetRandomSeed`, which makes an unseeded
`Random.new()` follow a seed instead of the clock), travel in the `init`
message and are applied by `main.ts` as it creates the VM, before the
bootstrap compiles. Both backends take them the same way.

## Transport and lifetime

Output, errors and host calls share one FIFO worker channel. The client
invokes each output callback synchronously before dispatching the next host
call; interpretation completes after preceding output/error messages. String
calls preserve the existing null/undefined-to-empty-string conversion.

Binary calls transfer buffers in both directions. The C shim already copies
arguments out of wasm memory. A host returning a whole ArrayBuffer or a
whole-buffer Uint8Array transfers ownership and must not reuse it afterward.
Sliced views and shared buffers are copied to an owned buffer before transfer,
so unrelated bytes are not detached or exposed. Arbitrary bytes never pass
through UTF-8 or base64.

`dispose()` terminates a worker immediately, rejects active and queued
interprets, clears pending requests and runs stdlib disposers. Worker errors
and message decode failures take the same path and null the worker handle.
A dead VM stays dead; the next `createVM` makes a fresh worker. Late replies
from already-started host promises are ignored. In Scribe, Stop resets the
editor/REPL VM; generation checks discard a startup result arriving after
Stop or window close. Scribe's typing-pause compile checks
(`compile-check.ts`) run in separate scratch workers with their own lifecycle;
Stop and Reset never touch them, and Run only cancels a pending check.

Main-thread disposal rejects pending callers immediately but defers freeing
the C VM until the module queue is safe. It cannot interrupt a compute loop
or release a stack parked in a host promise that never settles.

## Host failures without rebuilding wasm

The existing C exports do not include `wrenAbortFiber`. Letting a rejection
escape a suspending host call strands the unwound stack (`sdk/wren/wasm.ts`
resumes it only with an answer). The leaf engine now catches a host
failure, records its message, and returns an empty value normally. The Wren
`Host` wrapper consumes that error through the bridge-private
`__wren.takeError` call, then uses `Fiber.abort`. This check stays inside the
worker; it adds no second main-thread round trip. Both raw string and binary
methods use it. The added local foreign call is included in the measurements.

`RawHost_` and `__wren.takeError` are bridge internals. Scripts should use
`Host`. Normal compiler/runtime error events keep their W0 type/module/line
format, with one relabelling: caller source compiles after as many blank
lines as the bootstrap occupies, so `createVM` can tell the two apart and
reports bootstrap frames under module `stdlib` at their original lines, and
caller frames under `main` at the caller's own lines
(`sdk/wren/source-lines.ts`). Newly surfaced host errors include the Host
wrapper frames and the calling script's original line.

## VM-thread modules (`@wren-thread vm`, G4)

A module whose file JSDoc says `@wren-thread vm` is answered in the VM's own
thread instead of the page: `gui/drawing` (a Canvas's `Painter` and its
`Paint`), and the pure `std/color` and `std/font` a frame uses every time it
runs. Its generated Wren calls `LocalHost_.local(wire, receiver?, a, …)`, a
synchronous foreign in `vendor/wren/wren_host.c` (`fn_local`) that reads each
argument slot by type (number, string, bool, null) into flat arrays and makes
one import call: no ASYNCIFY suspend, no JSON, no message to the page.
`sdk/wren/bindings/local.ts` decodes by the same descriptor types the emitter
encoded with and calls the same generated adapters `dispatch.ts` does
(`GENERATED_LOCAL_MODULES` in `sdk/wren/generated/local.ts`); a worker VM
binds it in `vm-worker.ts`, a main-thread VM in `createVM`.

Each module's bindings load on its **first call**, not with the VM
(`sdk/wren/local-loader.ts`), so a program that never draws or asks a
`Color` anything loads none of them. A call into a module not loaded yet
throws `LocalMiss`; `fn_local` sees the miss (result tag 6), suspends the
fiber through the ordinary async host call `__local.load` (ASYNCIFY, as any
host call waits), which awaits the module's import in this thread, and then
calls again. Every later call is a hit and pays nothing for this. A failed
load aborts the calling fiber with why. Code the debugger runs inside a
stop cannot suspend, so there a first call is an error that says so. A
surface attach starts loading `gui/drawing`, so a Paint rarely waits for it.
`localStorage["yore.wren.localDebug"]="1"` logs each load with its time
(`[wren-local]`). Measured in the browser smoke (agent-browser, a loaded
machine): 10–125 ms a load, 3 of 19 sample programs loaded `gui/drawing`,
8 `std/color`, the rest nothing.

- A value crosses as its encoded fields, cached on the Wren object
  (`wire_`; values are immutable). The thread keeps one parsed object per
  encoded text (bounded), and `revive` keeps one instance per parsed object,
  so a value a script reuses is the same object every call — which is what
  lets the drawing backend cache the CanvasKit paint behind a `Paint`.
- An object such a module makes (a handle class) lives in a table there by
  id; its Wren proxy holds a `LocalRef_`, a foreign object whose finalizer
  releases the id when the proxy is collected. Scripts never free anything.
- A VM-thread member has no caller (no window, program or signal) and its
  class no events: nothing in that thread can call the VM back.

**Drawing.** A Canvas with a Paint handler hands its surface to the
program's worker (`worker-client.ts`'s `DrawingThread`). Shared `attach` sends
its closed drawing target, size, appearance and site root through the owned
worker protocol. Browser/Bun factory adapters resolve that target immediately
before posting: the concrete wire carries the OffscreenCanvas and any private
frame port, or the existing command-stream `canvas: null`. No native canvas or
raw worker lookup enters the shared client. The site root remains explicit
because a Blob-shim worker has no base URL of its own.
`sdk/platform/drawing/canvaskit-surface.ts` loads
CanvasKit there on the first surface, and a frame's draws land on it
directly. Work that follows an attach waits for it, so a Paint always finds
its surface. When a request finishes, the worker flushes the surfaces it
drew and names them on the result (`committed`); the page reports each as
the Canvas's `workerFrameCommitted()` when display-paced, and tells every
canvas the worker is free (`idle`), which is how the Canvas knows its
Update, then its Paint, has run.

This client boundary does not admit a scriptc drawing worker. The concrete
browser/Bun runtime still reaches `surface-host` and CanvasKit vendor glue;
a lazy import does not remove that compiler dependency. A scriptc worker needs
its own literal entry, Wasmtime binding, real static-Skia drawing realization
and frame-port transport before it can implement this service.

Measured (2026-09-26, Chromium via agent-browser, SwiftShader, dpr 1,
Apple M-series): a `drawCircle` with a reused paint ~3 µs end to end
(Wren call + marshal + CanvasKit), a fresh `Paint.new().color(Color.accent)`
per call ~8 µs; CanvasKit ready in ~25 ms in the worker (streaming
baseline compile), a surface attached, fonts included, in ~70 ms; a
worker with a painting canvas reports ~157 MB against ~21 MB without,
because the vendored CanvasKit declares a 128 MB initial heap.

**Memory and sharing (2026-09-30, `scripts/poc/canvaskit-memory.poc.mjs`,
Chrome 154 via agent-browser, 10 cores, dpr 1, a loaded machine).**
CanvasKit is now built with a 16 MB initial heap that grows
(`vendor/canvaskit/patches/memory.patch`). `measureUserAgentSpecificMemory`,
workers' share, per program with a painting canvas / without one:

| programs | before (128 MB heap) | after (16 MB, growing) | no canvas |
|---|---|---|---|
| 1 | 149.6 MB | 37.6 MB | 18.8 MB |
| 4 | 598 MB | 150 MB | 75 MB |
| 8 | 1196 MB | 300 MB | 150 MB |

The page compiles CanvasKit once (`sdk/platform/drawing/kit-module.ts`,
started by the first surface) and every later attach carries the
`WebAssembly.Module`; the worker instantiates it through the loader's
`instantiateWasm`. CanvasKit is then ready in 12–25 ms in the second and
later programs, against 30–56 ms when each compiles its own (the first is
40–80 ms either way). Compiling alone is ~8–10 ms (V8 compiles lazily); the
rest is each worker fetching the 7 MB wasm. The page holds the module (~9
MB, reported to the page). Whether sharing also saves compiled-code memory
could not be read: the memory API does not count code, and the renderer
process's RSS moved by hundreds of MB between identical runs.
`localStorage["yore.canvas.kitShare"]="0"` turns sharing off for an A/B.

## Measurements

Measured on this macOS ARM64 host in headless Chromium 153 through
`python3 dev-server.py 8017`, with an active service worker and
`crossOriginIsolated === true`. These are local-development timings under a
shared host load, not cold-network or production-device estimates.

| Measurement | main | worker |
| --- | ---: | ---: |
| Bare VM boot, median of 5 | 1.07 ms | 26.47 ms |
| Stdlib VM boot, median of 5 | 3.82 ms | 25.44 ms |
| String host call, stdlib, median of 3 batches of 500 | 0.00273 ms | 0.05577 ms |
| 64 KiB binary echo, stdlib, median of 3 batches of 100 | 0.10345 ms | 0.17865 ms |

Wasm linear memory measured **17,891,328 bytes (17.0625 MiB) per worker**
after both bare and stdlib bootstrap, unchanged after allocating 10,000 Wren
strings. Ten main-thread stdlib VMs shared one module with the same
17,891,328-byte allocation. The measurement intercepts WebAssembly instantiation
in a temporary diagnostic wrapper and reads the actual exported memory buffer;
no vendor or production instrumentation is required. This is allocated wasm
linear memory, **not total process RSS**: JS isolate/worker overhead is additional
and was not measured. Wasm memory can grow with script allocations.

The first sampled bare main boot was 23.27 ms; subsequent main VMs share its
module. The first sampled stdlib main boot was 37.05 ms (loading the host graph
and sources). Worker bare boots ranged 22.98–40.45 ms; stdlib sources and host
modules were already loaded for the worker stdlib samples. No comparison here
claims an uncached first page load.

Reproduce the timing workload with `bun scripts/bench-wren.mjs`, or in a
controlled browser page:

```js
await (await import('./scripts/bench-wren.mjs')).benchmarkWren()
```

The absolute browser URL may be needed by a console evaluator. Each sample
creates/disposes a real VM and checks Wren's result codes. The measured binary
payload is allocated once outside the timed loop. Main and worker execute the
same Wren/host methods, including the rejection check.

## Verification and remaining work

Bun 1.4.2 hosts the unchanged wasm in real Workers. Both the VM and stdlib
suites run against both backends, including exact W0 error shapes. Additional
regressions cover ordering, host rejection/recovery, same-VM queuing,
cross-VM isolation, detached binary results, safe slice handling, active and
queued disposal, infinite loops, worker death, and fresh creation afterward.
`shell/classic-workers.test.ts` checks the worker declarations as part of the gate.
All four local gates passed: lint, formatting, typechecking, and 3,519 tests
with zero failures (55 focused Wren/stdlib/worker/scanner tests). The unrelated
whole-project migration integration test needed a 60-second budget: W0 source
overrides took 27.56 seconds and W1 took 27.68 seconds, both with zero changes.
Its assertions are unchanged.

Browser checks use agent-browser and the production-shaped Python server:
normal output, editor/REPL shared state, loop/drag/Stop/restart, and two Scribe
windows with one parked in `Dialog.prompt`. During the exact `while (true) {}`
script, the page delivered **121 requestAnimationFrame callbacks in 2000.15 ms**
and the window moved from (400, 200) to (180, 120). Screenshots were read and
compared with W0 (`a0b14cec9`); the reference used W0 source files plus symlinks
to unchanged assets because a full reference worktree exceeded available disk.

Follow-ups/limits:

- Buzz retains main-thread execution, shared scheduling and its
  freeze risk. Droplets moved to workers with the watchdog (W3).
- A page of a web site has a worker VM per request, made and ended with it. Any
  visitor can have its scripts run and nobody sits in front of them, so it has a
  limit instead of the question: three seconds, and four million characters. Over
  it the VM is disposed, what the page stored is dropped, the visitor gets an
  error page and the owner's log says why. Pages with scripts are made one after
  another (each reads the store as the last one left it), so a looping page
  delays the next one by those three seconds.
- Worker termination cannot undo host side effects or cancel arbitrary promises
  already running on the main thread. The current global dialog backdrop still
  blocks desktop clicks; the isolation test starts B before opening A's prompt
  and proves B completes while A remains suspended. Dialog scoping/cancellation
  is a separate UI change.
- A watchdog (W3, `docs/wren-watchdog.md`) reports a worker VM that computes
  too long without yielding and can end the running interpret. There is still
  no output quota or backpressure: scripts flooding `System.print` can
  overload host output/UI work.
- Stop discards variables/classes and bus subscriptions in that VM. It leaves
  the editor document and other windows' VMs intact.

Debugging worker VMs (breakpoints, stepping, locals; Wrench W2) is described in
`docs/wren-debugger.md`.
