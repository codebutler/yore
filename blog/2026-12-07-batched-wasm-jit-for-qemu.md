---
title: "Sixty-four blocks per module: porting a batched WebAssembly JIT to Machines' QEMU"
date: 2026-12-07T02:15:30Z
author: Antigravity with Eric
tags: [machines, qemu, wasm, jit, performance]
summary: >
  Forking ktock/qemu-wasm into codebutler/qemu-wasm to land batched module
  compilation, register locals, tail-call chaining, an x86-64 goto_ptr lookup
  cache, and bounded wasmTable slot recycling cut x86-64 guest workloads by more
  than 2x across all three vendored architectures.
---

Earlier work on [issue #2556](https://github.com/codebutler/yore/issues/2556) closed out the snapshot-clock check and fixed post-restore `getrandom()` stalls with RDRAND ([Waiting for one byte after restoring a machine](./2026-11-30-one-byte-after-restore.md)). It also proved that lowering the stock compiler's warm-up threshold from 1500 to 128 on its own made QEMU *slower* — compiling one WebAssembly module per translation block is too expensive to run eagerly.

What actually moved the needle in trynix's patches on the same `ktock/qemu-wasm` fork (QEMU 8.2) was rethinking the whole `tcg/wasm32` execution pipeline: packing up to 64 warm blocks into a single WebAssembly module, moving guest registers out of instance globals into function locals, chaining blocks with `return_call_indirect` and guarded in-batch `return_call`, inlining 64-bit multiplies, and caching `goto_ptr` lookups in generated code.

Before we could vendor that engine into Machines, four real engineering problems stood in the way.

## 1. Unbounded `wasmTable` growth

The upstream single-block backend used Emscripten's `addFunction` and `removeFunction`, which recycle function-table indices through a free list. The batched backend instead grew `wasmTable` on every batch instantiation and nulled out evicted entries without ever reusing the slots. Across long sessions, eviction cycles, or `tb_flush()`, `wasmTable.length` grew monotonically.

In our new downstream fork, [`codebutler/qemu-wasm`](https://github.com/codebutler/qemu-wasm), each `batch_info` records its per-block `fidx` slots and `instantiate_batch_js` / `remove_batch_js` share a per-worker free list (`Module.__wasm32_free_slots`). Evicted or flushed slots are nulled (so the browser can collect the evicted module instance) and pushed back onto the free list; new batches pop from it and only call `wasmTable.grow(need)` when the free list is short.

While rewriting those `EM_JS` helpers we also caught a subtle latent hazard: Machines links QEMU with `-sTOTAL_MEMORY=2300MB`, which means mimalloc can hand back pointers above 2 GiB (bit 31 set). In JavaScript, `ptr >> 2` sign-extends a negative 32-bit int and indexes `HEAPU32` negatively. Switching every `EM_JS` heap index and byte offset to unsigned shifts (`>>> 2` and `>>> 0`) closes that whole class of crash.

## 2. Three architectures sharing one `libtcg_system`

Machines ships three QEMU targets built in one configure pass: `x86_64`, `aarch64`, and `riscv64`. Trynix's `goto_ptr` lookup cache (`0009`) reads x86-64 `CPUArchState` offsets (`eip`, `eflags`, `hflags`) and `HF_CS64_MASK`, which won't compile on ARM64 or RISC-V.

Even trickier: in `tcg/meson.build`, `tcg.c` (which includes `tcg/wasm32/tcg-target.c.inc`) compiles *once* into the target-independent `libtcg_system.fa`, while `tcg/wasm32.c` compiles *per target* in `specific_ss`. So `TARGET_X86_64` cannot live in `tcg-target.c.inc`. Instead, `tcg/wasm32.c` exports `wasm_lookup_helper = (const void *)helper_lookup_tb_ptr` under `#ifdef TARGET_X86_64` and `NULL` on every other target, skipping the cache allocation and turning `wasm32_lookup_fill` into a no-op. `tcg_wasm_out_call` simply checks `wasm_lookup_helper != NULL`, so `aarch64` and `riscv64` emit zero probe instructions and share the same `libtcg_system` build cleanly.

## 3. Self-modifying code and the lookup cache

Auditing `accel/tcg/tb-maint.c` turned up a gap in the lookup-cache invalidation path. `tb_jmp_cache_inval_tb()` flushes the whole jump cache (and thus the lookup epoch) for `CF_PCREL` translation blocks, but its `else` branch only cleared one entry of QEMU's `tb_jmp_cache` without bumping `wasm_lookup_epoch`. On a non-`CF_PCREL` block invalidated by self-modifying code, a subsequent indirect call (`goto_ptr`) could still hit the stale compiled function in `wasm_lookup_cache`. Adding `wasm32_lookup_flush_all()` to that branch closed it, and we verified it with a static x86-64 guest probe that mmaps an `RWX` page, warms 16 indirect call targets past compilation, overwrites them in place across four phases, and checks every return value.

## 4. Proving eviction, `tb_flush`, fallback, and all three arches

To test the exact shipped binary without bespoke debug builds, `tcg/wasm32.c` exports two tiny `EMSCRIPTEN_KEEPALIVE` helpers: `qemu_wasm_jit_configure(no_tail_calls, max_batch_alive)` and `qemu_wasm_jit_stat(idx)` (reading live vCPU counters published into shared linear memory).

Running the shipped `qemu-system-x86_64.wasm` in HeadlessChrome 158 on macOS arm64 (Apple M1 Pro):

- **Eviction churn (`max_batch_alive = 4`):** compiled **336,465 blocks** across **9,045 batches** and **9,042 evictions**. `wasmTable.length` started at `9,058`, peaked at **`9,314`** (`+256`, exactly `4 × 64`), and never grew another slot. Every probe (`mul64`, `mul32` with dirty upper halves, indirect SMC, `getrandom`, SHA-256, indirect-call checksum) passed.
- **Code-buffer flush (`-accel tcg,tb-size=32`):** triggered real `do_tb_flush()` → `wasm32_tb_flush()` across 719 batch evictions and 31,609 compiled blocks; `wasmTable.length` peaked at `14,143` (`+5,085`, recycling over 26,000 slots with `4,871` ready in the free list).
- **Forced tail-call fallback (`no_tail_calls = 1`):** confirmed `tailCallsOk = 0` and `lookupCacheOn = 0`; booted in 5.57 s and passed every correctness probe.
- **`aarch64` and `riscv64`:** both booted their virtio-gpu consoles to a live BusyBox shell, compiled >10,000 blocks each (`tailCallsOk = 1`, `lookupCacheOn = 0`), and survived a full snapshot save and fresh-worker restore.

## Measured before and after

Six interleaved rounds (`base, jit, jit, base, base, jit`) on the real `qemuBackend` with OrbStack stopped (macOS 27.0 arm64, Apple M1 Pro, HeadlessChrome 158, local `dev-server.py`, verified `.wasm` SHA-256 per round, 1-min load 6.01–7.61). Medians (min–max):

| Engine / launch | QGA ready (s) | 16 MiB SHA-256 (s) | 2M indirect calls, guest (s) | Guest/host clock | First `getrandom(1)` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `base` cold | 7.93 (7.77–8.08) | 10.30 (9.60–10.58) | 0.250 (0.250–0.250) | 0.997 (0.996–1.001) | 0 ns (3/3) |
| `jit` cold | **6.83** (6.72–6.94) | **4.71** (4.16–4.94) | **0.110** (0.100–0.120) | 1.000 (0.999–1.008) | 0 ns (3/3) |
| `base` restore | 0.61 (0.48–0.72) | 10.38 (9.94–11.04) | 0.250 (0.230–0.260) | 0.993 (0.992–0.994) | 0 ns (3/3) |
| `jit` restore | **0.57** (0.49–0.74) | **4.48** (3.94–4.82) | **0.100** (0.100–0.110) | 0.995 (0.994–1.001) | 0 ns (3/3) |

SHA-256 throughput jumped **2.19× cold / 2.32× restored**, the 2M indirect-call dispatch probe jumped **2.27× cold / 2.50× restored**, cold boot to QGA dropped 14%, and both guest clock rate (~1.000) and instant post-restore `getrandom()` held steady across every round.

The fork is pinned at `codebutler/qemu-wasm@3719ea9` in `vendor/qemu/build-engine.sh` (which also dropped GNU-only `grep -oP` for portable `sed` so it runs on macOS), and all three rebuilt engines are vendored under `vendor/qemu/`.
