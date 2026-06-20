# linux-wasm: host-side compiled-Module cache for exec (design + as-built)

**Status:** ✅ **IMPLEMENTED 2026-06-14** (`patches/0011-wasm-exec-module-cache.patch`
+ `runtime/kernel-{host,worker}.js`). The interim *reserved exec arena* was
built, validated against make-OOM, then **reverted** because it starves Nix's
heap (see the section at the end); this cache is the robust replacement that
shipped. The design below is as-built — minor deltas from the original sketch
are noted inline (the cache key folds in the superblock; the worker compiles
streamed bytes locally rather than main accumulating chunks; cached-key
membership is answered from a shared SAB set, not a round-trip).

**Verified locally** (CI is down): `smoke.mjs` (boot + busybox exec), `exec-cc.mjs`
(Nix builds C from source in-guest — the exact test the arena **regressed**, now
**passes**), and the make-residency OOM repro (`_make.mjs`: real `make` forking
`cc` per file — `make`+`sh`+clang-driver+clang-`cc1` all concurrently VM_EXEC)
which **OOM'd at ~object 8 on the committed kernel and now runs all 10 with
rc=0, no OOM, no panic**.

**Problem owner:** #139 in-browser builds (tasks #11 + #12). Written 2026-06-14
after mapping the exec/clone/scheduling path; updated same day on landing.

---

## 1. The problem

Two costs, same root cause — the guest holds the whole executable in its own
(NOMMU, single linear) memory and recompiles it per task:

1. **Memory / OOM.** `fs/binfmt_wasm.c` does
   `vm_mmap(bprm->file, 0, whole_size, PROT_READ|PROT_EXEC, MAP_PRIVATE, 0)` —
   on NOMMU (no demand paging) that allocates the **entire binary contiguously**.
   `clang.wasm` is **57 MB**. The mapping is **not** transient (the comment
   claims it is, but the code never unmaps it): `mm->start_code/end_code` point
   at it for the process's whole lifetime, because the scheduler re-reads that
   range when a task is first run (see below). So 57 MB sits in the general heap
   while `make`/`cc`/`sh` allocate around it; when it frees, the space is
   fragmented. After ~3 sequential `clang` execs there's no 57 MB-contiguous
   block left (observed: 466 MB free, max block 32 MB → `Unable to mmap process
   binary, errno: -12`). **Real in-browser builds OOM after a few files.**

2. **Speed.** Every task that runs a binary **recompiles** it. `clang -c`
   measured ~4 s/file, almost all of it `WebAssembly.compile` of the 57 MB
   module, paid again on every exec.

### Why the binary is resident (not a throwaway buffer)

The runtime is **multi-worker**: each task is its own Web Worker, sharing one
`SharedArrayBuffer` as guest memory. Two places read the binary out of that
shared memory by address range:

- **exec** — `arch/wasm/kernel/process.c:start_thread()` →
  `wasm_load_executable(start_code, end_code, start_data, 0)`. Host
  (`kernel-worker.js`) does `new Uint8Array(memory.buffer).slice(bin_start,
  bin_end)` → `WebAssembly.compile` + `table_import_initial(bin)`.
- **task creation / switch** — `process.c` (the switch path) →
  `wasm_create_and_run_task(prev, next, name, bin_start=next->mm->start_code,
  bin_end=next->mm->end_code, …)`, with `BUG_ON(!next->mm->start_code)`. Main
  (`kernel-host.js make_task`) spawns a new worker and posts
  `user_executable: { bin_start, bin_end, … }`; the new worker
  (`kernel-worker.js:~476`) **re-slices the shared range and recompiles**.

So the binary must stay mapped at `start_code` for the task's life, and each new
task recompiles from it. Streaming-and-discarding the bytes does NOT work.

---

## 2. The fix: cache the compiled `Module` host-side; stop holding bytes in the guest

Compile each unique binary **once**, keep the `WebAssembly.Module` host-side, and
hand new workers the cached `Module` (a `Module` is structured-cloneable across
workers via `postMessage`) instead of a 57 MB shared-memory range. The guest then
never needs the binary resident.

### Cache key

The **file identity** — `i_ino` of `bprm->file` (a 9p file's inode is derived
from its qid; stable per immutable guest-tools binary). Same `clang` → same key →
compiled once, reused everywhere. (Avoid content hashing: hashing 57 MB per exec
defeats the point.)

### Kernel changes

- `fs/binfmt_wasm.c`:
  - Parse the `dylink.0` meminfo (`data_size`/`align`, `table_size`/`align`) from
    `bprm->buf` (the first 256 B, already read) or a single small `kernel_read`
    — NOT from a whole-file mmap.
  - `key = file_inode(bprm->file)->i_ino`.
  - Ask the host `wasm_module_cached(key)`:
    - **hit** → skip byte transfer entirely.
    - **miss** → stream the file to the host in chunks: `kmalloc` a small buffer
      (e.g. 64 KB), loop `kernel_read` → `wasm_load_chunk(buf, n)`; then
      `wasm_compile_module(key, data_size, table_size)`. Host accumulates the
      chunks **host-side** (JS array, no contiguity limit) and compiles+caches.
    - The guest never holds > one 64 KB chunk.
  - `mm->start_code = key` (a token, kept non-zero for the `BUG_ON`),
    `mm->end_code = 0`. Still `vm_mmap` the small `data_start` (data+bss) + stack.
  - **No 57 MB allocation anywhere.**
- `arch/wasm/include/asm/wasm.h`: declare `wasm_module_cached`,
  `wasm_load_chunk`, `wasm_compile_module`; the `bin_start/bin_end` args of
  `wasm_load_executable` / `wasm_create_and_run_task` become `key` (+ keep
  `data_start`).
- `arch/wasm/kernel/process.c`: pass `key` (= `mm->start_code`) instead of the
  address range in both `start_thread` and the task-switch path.

### Host changes (the hard part — concurrency)

The compile happens in a worker, but the cache must be shared with **future**
workers, so it lives in **main** (`kernel-host.js`). `binfmt`/exec runs
**synchronously** in the kernel worker, and main is a different thread — so
`wasm_module_cached(key)` is a **synchronous cross-worker query**. Two viable
designs:

- **(A) SAB + `Atomics.wait` query.** Add a tiny shared ring/cell (same pattern
  as the 9p transport `Ring`): the kernel worker writes `key`, signals main,
  blocks on `Atomics.wait`, main answers hit/miss. `wasm_load_chunk` appends to a
  per-load host buffer in the kernel worker; `wasm_compile_module` compiles it
  and `postMessage`s `{key, Module, table_initial}` to main to cache. `make_task`
  (main) looks up `cache[key]` and posts `{ module, data_start, table_initial }`;
  the new worker `WebAssembly.instantiate(module, …)` directly (no slice, no
  recompile).
- **(B) main-mediated compile.** Route exec's load through main as well (clone
  already is): the kernel worker posts the load to main, main compiles/caches and
  drives the (re)instantiation. Fewer SAB primitives, but it restructures the
  inline exec-reloads-current-worker flow.

Either way: a `Map<key, { module, table_initial, data_start? }>` in main;
`make_task` and the exec-reload both consult it; workers instantiate from the
cached `Module`.

### Result

- **Memory:** a `clang` exec allocates only `data_start` (data+bss, a few MB) +
  stack. No 57 MB contiguous, ever → no fragmentation → real builds run.
- **Speed:** `clang` compiled **once**; every later exec instantiates the cached
  `Module` (≈ instant). ~4 s/file → ~1 s/file.
- No compiler change, no resident-server hack.

### Risks

- Core exec/clone/scheduling concurrency — a bug hangs the whole machine, and
  multi-worker SAB races are slow to debug. Build incrementally on the **local
  kernel build loop** (`LW_WORK=… build.sh kernel`, ~15 s incremental) with
  `smoke.mjs` + the per-file `clang` OOM test after each step.
- Inode stability for the key (9p qid → inode). Verify across mounts (guest-tools
  vs the VFS). A deleted+recreated file could alias an inode; guest-tools
  binaries are immutable so this is fine in practice — but if generalized, fold
  in size/mtime.
- `Module` `postMessage` cost/size across workers (should be cheap — it's the
  compiled artifact, shared, not re-serialized to bytes).

---

## 3. Why the reserved exec arena was reverted (tried 2026-06-14)

The interim fix reserved a dedicated contiguous region (a `gen_pool` over a
memblock-reserved block) and routed only `VM_EXEC` mappings there, isolated from
the general heap so build binaries can't fragment it. It was **built, validated
against make-OOM, and reverted** (commit ebe04a36 → revert 4df326f4). What we
learned — and what this design MUST respect:

- **It works for make-OOM.** Reproduced cleanly: a real `make` keeps
  make + sh + clang-driver + clang `-cc1` resident concurrently (all `VM_EXEC`),
  fragmenting the heap until exec can't find 57 MB contiguous
  (`Unable to mmap process binary, errno: -12`). With a 256 MB arena, no OOM.
- **But it starves Nix's heap → regresses `exec-cc.mjs`.** Carving 256 MB for the
  arena leaves only ~251 MB for the general buddy heap. The `nix` process then
  needs a **~171 MB contiguous non-exec allocation** (`do_mmap` →
  `alloc_pages_exact`) that the shrunken heap can't satisfy (max free block
  ~32 MB) → `error: out of memory`, the build fails, `exec-cc` (which passes on
  the committed kernel) **FAILS**.
- **The squeeze is unsolvable by sizing on 512 MB RAM.** 128 MB arena is too
  tight for make (driver+cc1 = 114 MB + shells, non-deterministic fail/panic);
  256 MB starves Nix. make needs a big *exec* region AND Nix needs a big
  contiguous *heap*, and on 512 MB they can't both fit a static partition.
  "Fixing" it would require bumping total guest RAM (invasive; the size is baked
  into the kernel link / wasm memory section) — scope creep for an interim fix.

**This is the case FOR the Module cache.** The Module cache holds **nothing**
resident in the guest — it streams the binary to the host and compiles/caches
the `WebAssembly.Module` there. So there is **no static partition and no
squeeze**: the full ~500 MB stays available to the general heap for Nix, and exec
costs only the small `data_start` + stack. **Design rule for this doc: do NOT
carve the guest heap** (that's exactly what failed). Stream, don't reserve.

The arena patch lives in git history (commit ebe04a36) if a RAM-bumped variant is
ever wanted, but the Module cache is the way forward.
