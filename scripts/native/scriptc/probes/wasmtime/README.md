# Wasmtime inside a scriptc executable

Question: can a scriptc-compiled executable run wasm it never saw at build
time (downloaded engines such as Gecko or the Linux kernel, runtime-generated
modules, user cartridges), including SIMD and threads, without a JavaScript
engine and without extraction?

`yore-native/` is a Rust crate (`staticlib`, `panic = "abort"`) that uses the
`wasmtime` crate (=50.0.1) and exports a fixed C ABI (`wt_load_wat`, `wt_call`,
`wt_memory_data`, …). The TypeScript programs bind it through `ffi.json` and are
compiled with the codebutler/scriptc fork. Each program reads its wasm text from
a path given when it runs. Build the crate with
`CARGO_TARGET_DIR=yore-native-target cargo build --release --manifest-path yore-native/Cargo.toml`.
(The first round used a C shim over Wasmtime's C API; the Rust crate replaced
it with the same ABI and the same results below.)

## Results (macOS 27, arm64, 2026-11-04)

| Check | Result |
|---|---|
| Link | 11.6 MB executable (15.3 MB with the earlier C shim over `libwasmtime.a`); `otool -L`: libSystem, CoreFoundation, Security only |
| Wasm supplied at run time | PASS (compiled by Wasmtime from text read after the build) |
| Export → TypeScript import → re-entrant export | PASS |
| Borrowed view of instance memory (`node:ffi` `toArrayBuffer(ptr, len, false)`) | PASS: TypeScript writes, wasm reads, and back |
| `memory.grow`, then a fresh view | PASS |
| SIMD | PASS |
| Two scriptc `worker_threads`, one Wasmtime shared memory, `memory.atomic.wait32`/`notify` across them, imports on each thread | PASS; process exits cleanly (0.39 s) |
| JavaScript `Atomics.wait` on a borrowed view | FAILS by design: "not a shared typed array". `Atomics.notify` would not reach Wasmtime's waiters either |

The last row means emscripten glue that waits from JavaScript on wasm memory
must have those `Atomics.wait`/`notify` calls rewritten at vendor-build time
into calls of a helper wasm module on the same shared memory (wasm-side wait
and notify across threads is the PASS row above).

## Native call regression tests

Run the Rust ABI tests without a scriptc toolchain:

```sh
cargo test --locked --manifest-path scripts/native/scriptc/probes/wasmtime/yore-native/Cargo.toml
```

These exercise the numeric `call_unchecked` path against real Wasmtime
functions: mixed numeric bit patterns compared with the checked path (including
NaNs, negative zero and 64-bit integers), empty and large signatures, multiple
results, nested host calls that trap and recover, and the checked fallback for
function references. The Rust tests are separate from `bun run test`.

## Call rates

| Path | scriptc + Wasmtime | Bun (JavaScriptCore) |
|---|---|---|
| wasm → TypeScript import calls | 36.2 M/s (29.5 M/s with the C shim) | 188 M/s |
| export → import → export round trip | 1.5 M/s (the shim looks the export up by name each call) | 52 M/s |

Import calls are 6× slower than JavaScriptCore. Guest syscall and GL rates are
thousands per frame, well inside this; the round-trip gap is mostly the shim's
per-call name lookup and is the first optimization (cache export handles).

## Linux guest (Experiment C)

Reference: nix-wasm `93a222a`, `runtime/demo/node/boot-node.mjs` booting the
live MMU channel image (`51e67006…`: `vmlinux.wasm` 7.7 MB, initramfs 47 MB,
`base.squashfs` 266 MB), busybox only.

| Measurement (3 runs each, same session, load average 5–8 on 10 cores) | Node 26 | scriptc + Wasmtime |
|---|---|---|
| Boot to shell prompt, code cache off (`YW_CACHE=0`) | 4.03–4.04 s | 14.2–14.8 s |
| Boot to shell prompt, code cache warm | | 13.7–14.3 s |
| `echo` round trip | 101–103 ms | 100–102 ms |

The guest boots in a 23 MB scriptc executable that links only libSystem,
CoreFoundation and Security, with no JavaScript engine. `linux/prepare.sh`
rebuilds it from a nix-wasm checkout: it exports `runtime/` at `93a222a`,
applies `linux/runtime.patch` and compiles `demo/node/yore-baseline.mjs`.

Where the cold boot's time goes:

| Phase | Time |
|---|---|
| softmmu pass over busybox (`softmmu-pass.js`, 4.4 MB → 21.6 MB), once per boot | 6.5 s at first (0.8 s in Node); 5.6 s after the port below |
| Wasmtime compile of the instrumented busybox | 2.0 s |
| Wasmtime compile of `vmlinux.wasm` | 0.8 s (53 ms from the cache, measured alone) |
| Kernel boot and `/init` | about 4 s, close to Node's whole boot |

### The softmmu pass, ported to TypeScript

scriptc compiles a `.js` file as untyped, and JSDoc does not change that: in
JavaScript it widens array and typed-array parameters and returns to dynamic
values on purpose, because unchecked callers may pass anything. So the pass
is now `softmmu-pass.ts` (in `linux/runtime.patch`). TypeScript's own
"annotate from JSDoc" fix converted its existing JSDoc; the rest was typing
uninitialized `let`s and the opcode tables. Its byte sink also stopped using a
variadic `push(...bytes)`: a rest parameter allocates an array per call in
both engines, so the hot path appends through chained `byte(x)`, `u(n)` and
`s(n)` that write LEB128 straight into the buffer.

Output is byte-identical to the JavaScript original on busybox, gtk3-demo
and spawn-canary-test, under four option sets each (checked and unchecked,
helper-call mode through `inlineLimit`, no export controls), and nix-wasm's
own tests pass against it (119 tests: softmmu-pass, softmmu-fork,
mmu-uaccess, dylink, ffi-codegen, exec-reject, exec-collapse).

| busybox, measured alone | Node | scriptc |
|---|---|---|
| Original JavaScript | 0.80 s | 6.5–7.5 s |
| TypeScript port | 0.24 s | 0.41 s |

| Boot to shell (3 runs each) | Node (unported) | scriptc before | scriptc after |
|---|---|---|---|
| Code cache off | 4.0–4.5 s | 14.2–14.8 s | 11.6–13.1 s |
| Code cache warm | | 13.7–14.3 s | 8.7–9.2 s |

**Why the boot did not follow: one scriptc defect.** Inside the boot the
ported pass still takes about 5.6 s. Any untyped computed-key write anywhere
in the program (`for (const k of Object.keys(v)) v[k] = 1`) makes scriptc
treat every class instance as possibly carrying own properties, so every
method call on every typed class first looks the name up in the instance's
property bag. The minimal repro (a typed class with a hot method-call loop,
plus that one untyped line in another module) runs 15× slower: 91 ms → 1374
ms. `wasm-api.mjs`'s `reviveWasm` was one such write (it now copies instead,
which alone took the pass from 2.7 s back to 0.41 s in a program that
imports it); the rest of the Linux runtime has more. The fix belongs in
scriptc's dispatch, not in each untyped file.

Bugs the boot found, and what fixed them:

- **A dead task kept running** (the hang after `process '/bin/busybox'
  started`). The host stops a dead task's worker with `terminate()` while it
  waits in `Atomics.wait`. scriptc then unwinds the worker's JavaScript, and
  the FFI callback it was in returns the runtime default `0`. The shim read
  `0` as success, so the guest's wasm went on: `__switch_to` returned in the
  dead task, `put_task_stack` underflowed (a `refcount_t` WARN), and the
  WARN's console write spun forever with a spinlock held, because its
  host-call kick was never posted. Host callbacks now answer `1` when they
  complete. Anything else traps.
- **`exec_hash` took 54 s of a 68 s boot**: FNV-1a over the 4.4 MB image in
  the dynamic tier, about 1 s for each of 56 execs. JSDoc types do not help,
  because scriptc treats a `.js` file as untyped. The same function in a `.ts`
  module takes 6 ms.
- **Module descriptions raced across threads.** `yw_module_describe` returned
  its JSON through a process-wide error slot, and another thread's trap
  message replaced it. The slot is now per thread.
- **scriptc gaps** (for the fork): `TextEncoder.encode(undefined)` throws
  instead of encoding `""`, and an `undefined` stored into a field inferred
  as `string` throws `expected string at $`. Also missing:
  `performance.timeOrigin`, spread of a typed array into a call, structured
  clone of `Map`, transfer lists, and `globalThis` assignment.

Tracing that stays in the variant (all off by default): `SPAWN_DEBUG=1`
(exec, scheduler and worker life cycle), `CON_DEBUG=1` (virtio-console
kicks and drains), `YW_CALLSTATS=1` (host calls per import, compile times),
`YW_PERFMAP=1` (a perf map, so `sample` stacks resolve to guest function
names).

`scriptc coverage` over that boot path (fork `56054ee`, after a one-line
JSDoc fix in `boot-nix-system.js:35`: `ReturnType<import(...).bootLinux>`
should be `ReturnType<typeof import(...).bootLinux>`) reaches the compile phase
with **19 sites in 15 groups**:

- workers built from Blob URLs (`URL.createObjectURL`, `make-worker.js`) and
  one computed `import()` (`demo/node/worker-bootstrap.mjs`): need literal
  worker URLs;
- a collection of untyped callbacks (`boot.js:238`, 4 sites);
- `reading 'url' from a URL` (`web-shims.mjs:63`), `Response.blob`
  (`nix-cache.js:121`), a field first assigned outside the constructor
  (`virtio/wl-device.js:183`), an accessor `defineProperty`
  (`virtio/vring.js:36`), a mixed-type spread (`virtio/device.js:41`), a `proc`
  binding (`boot.js:150`) and one class rejected by them (`kernel-host.js:208`).
- SC6101: 77 frequently run functions use untyped values (dynamic tier).

No runtime code generation (`eval`/`new Function`). The runtime's own locks use
a separate `SharedArrayBuffer`, which scriptc supports across workers; one site
(`kernel-host.js:204`, an IRQ raise) notifies wasm memory from JavaScript and
must go through Wasmtime's wait queue instead.

### The whole runtime as TypeScript

nix-wasm's runtime is strict TypeScript now (codebutler/nix-wasm#255, then the
stacked branches `runtime-env-neutral` and `runtime-strict-types`).
`linux/typed/build.sh` exports a nix-wasm checkout, applies
`linux/typed/apply-shims.py` and `apply-env.py`, and compiles it against
`wasm-api.ts`. The runtime itself is typed; the untyped remainder is the five
host shims from the JavaScript variant (`worker-self.mjs`, `host-fetch.mjs`,
`web-shims.mjs`, `boot-node.mjs`, `yore-baseline.mjs`).

| Boot to shell prompt (3 runs each, one session, load average 6–9) | Time |
|---|---|
| Node 26, the same nix-wasm commit | 4.54–5.05 s |
| scriptc, JavaScript runtime (`linux/prepare.sh`), code cache warm | 11.2–11.7 s |
| scriptc, typed runtime (`linux/typed/`), code cache warm | 3.60–3.61 s |
| scriptc, typed runtime, code cache off | 6.98–7.13 s |
| `echo` round trip, every build | 100–110 ms |

Warm, the typed runtime boots about 1.3 times as fast as Node and three times
as fast as the JavaScript runtime in the same executable. With the code cache
off, Wasmtime compiles vmlinux and busybox up front (about 3.4 s), where V8
starts in its baseline tier.

Two fixes got it there, both found by measuring:

- The MMU pass took 5.7 s inside the boot until one write in the dynamic
  loader was typed (`dispatch-repro/`, second trigger). It takes 0.75 s now.
- Half the boot's CPU went to reading vmlinux's exports. `Instance.exports`
  was built with `Object.fromEntries`, which scriptc reads through a live view
  converting all 11,927 entries per read, in each of 60 workers
  (`scriptc-gaps/record-view.ts`). `xctrace record --template "Time
  Profiler"` found it (`sample` hangs on this binary): two thirds of the
  samples were in scriptc's dynamic-object runtime, `sc_dyn_key_get` →
  `sc_ldr_7_materialize`, about 55 ms at the start of every worker. Built
  with keyed writes, the boot's cycles halved (22 to 11 billion).

`YW_CALLSTATS=1` prints host time per import, the exec hash and the pass.

The boot found one real type bug in the runtime: `wasm_virtio_setup_queue`'s
ring addresses and `wasm_virtio_config_read/write`'s buffer address are i64
in the wasm32 kernel too, so they arrive as bigints. Node never checked;
scriptc's typed host callbacks did (`expected number at $[2], got bigint`).

**Upstream in nix-wasm** (each change is a better type on its own merits):

- the engine's worker handles as `RuntimeWorker` / `WorkerScope`
  (`worker-port.ts`) instead of lib.dom's `Worker` and
  `DedicatedWorkerGlobalScope`;
- `TIME_ORIGIN`, falling back from `performance.timeOrigin` where a host
  lacks it;
- byte parameters as `Uint8Array`, not `ArrayLike<number>` or
  `Uint8Array | ArrayBuffer`;
- precise wasm function types (`WasmFunction`, `isFunctionExport`) instead of
  `Function`;
- a `HostCallbacks` interface, plus a separate fixed-arity wasm64 adapter
  instead of a computed-key wrapper;
- the vmlinux and user exports bound by checked binders, not `as` casts of
  the whole Instance;
- `CaptureStack` as a class instead of a function with an expando field;
- vring's `lastAvail` as an accessor instead of `defineProperty`;
- syscall tracing chosen when the imports are built, not checked per call;
- `exec_modules` sent as entries;
- the virtio i64 parameters as `bigint`;
- weak GOT imports built from the module's import list instead of a `Proxy`;
- side-module GOT tables typed as `Record<string, WebAssembly.Global>`;
- union narrowing before `||`/`??`.

**In the variant only** (scriptc gaps, applied by `linux/typed/`):

- `wasm-api.ts` stands in for the `WebAssembly` namespace. Its `Global` is
  not generic (scriptc compiles no generic class value) and holds numbers
  only, so `WebAssembly.Global<…>` type arguments are stripped.
- A dynamic value becomes a typed function only by assignment from `any`,
  and only to a fixed-arity type. A checked cast, a type guard, and a rest
  parameter type (`(...args) => R`) all fail. So the export seams return
  `any`, and the syscall exports stay raw.
- A typed view of a wasm export is a new function, so passing it on as
  another module's import turns a wasm-to-wasm call into a host round trip.
  `WebAssembly.ExportRef` (probe-only) carries the export itself; the
  user program's `__wasm_syscall_N` imports use it.
- scriptc's adapter for the builtin `Number` viewed as
  `(number | bigint) => number | bigint` rejects `Number`'s own `number`
  result ("not representable in the target union"); `Ulong` is written as
  lambdas.
- A program's own `declare const process` hides scriptc's `process`.
- `process`, `URL` and `performance.timeOrigin` cannot be held as values;
  boot from bytes (blob URLs) is refused.
- Promise `.catch` handlers must be inline function literals; `instanceof`
  needs a module-scope class; `Error.captureStackTrace` does not exist; a
  keyed read of a record of differently typed handlers has no lowering
  (`dispatch_message` becomes a switch).
- Workers are `node:worker_threads` with literal entry modules; `Response`
  has no `blob()`; `Atomics.notify` on wasm memory goes through
  `memory.notify`.
- Syscall tracing (`trace_syscalls`) is not available in the variant.
