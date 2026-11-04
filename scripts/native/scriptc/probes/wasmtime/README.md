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
| softmmu pass over busybox (`softmmu-pass.js`, 4.4 MB → 21.6 MB), once per boot | 6.5 s (0.8 s in Node; 3.9 s on an idle machine). It runs in scriptc's dynamic tier |
| Wasmtime compile of the instrumented busybox | 2.0 s |
| Wasmtime compile of `vmlinux.wasm` | 0.8 s (53 ms from the cache, measured alone) |
| Kernel boot and `/init` | about 4 s, close to Node's whole boot |

The warm cache saves less in the boot (about 0.5 s) than the two compiles
cost alone; not yet explained. Next: type the softmmu pass. Treated as TypeScript it has 307 type errors to
fix before scriptc compiles it statically. The other choice is to cache its
output by content hash. Either should bring the boot to about 7–8 s (an estimate).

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
