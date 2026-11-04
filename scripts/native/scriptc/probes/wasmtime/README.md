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

## Linux guest (Experiment C, in progress)

Reference: nix-wasm `93a222a`, `runtime/demo/node/boot-node.mjs` booting the
live MMU channel image (`51e67006…`: `vmlinux.wasm` 7.7 MB, initramfs 47 MB,
`base.squashfs` 266 MB), busybox only.

| Measurement | Node 26 |
|---|---|
| Boot to shell prompt | 4.0 s |
| `echo` round trip | 102 ms |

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
