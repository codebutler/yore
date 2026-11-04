# Wasmtime inside a scriptc executable

Question: can a scriptc-compiled executable run wasm it never saw at build
time (downloaded engines such as Gecko or the Linux kernel, runtime-generated
modules, user cartridges), including SIMD and threads, without a JavaScript
engine and without extraction?

`wt_shim.c` is a fixed-signature C layer over Wasmtime's C API (v50.0.1,
`wasmtime-v50.0.1-aarch64-macos-c-api`, static `libwasmtime.a`). The TypeScript
programs bind it through `ffi.json` and are compiled with the codebutler/scriptc
fork. Each program reads its wasm text from a path given when it runs.

## Results (macOS 27, arm64, 2026-11-04)

| Check | Result |
|---|---|
| Link | 15.3 MB executable; `otool -L`: libSystem, CoreFoundation, Security only |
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
| wasm → TypeScript import calls | 29.5 M/s | 188 M/s |
| export → import → export round trip | 1.5 M/s (the shim looks the export up by name each call) | 52 M/s |

Import calls are 6× slower than JavaScriptCore. Guest syscall and GL rates are
thousands per frame, well inside this; the round-trip gap is mostly the shim's
per-call name lookup and is the first optimization (cache export handles).
