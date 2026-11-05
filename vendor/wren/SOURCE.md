# Vendored Wren VM (WebAssembly) — provenance

The source of record is the codebutler/wren fork. VM changes go there first
(see `.claude/rules/wren.md`); never patch the VM here or contact wren-lang/wren.

Built by `vendor/wren/build.sh` on 2026-11-05T02:04:40Z.

**Do not hand-edit `wren.wasm` — re-run `vendor/wren/build.sh`.**
The embedder shim `wren_host.c` IS source — edit it, then rebuild.

- Fork:     https://github.com/codebutler/wren.git
- Commit:   1bd967aedcd1c7d219ccd43f7f36dd08415abcd2
- Ref:      1bd967aedcd1c7d219ccd43f7f36dd08415abcd2
- Builder:  emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 6.0.10-git

Artifacts:
- wren_host.c  — embedder shim (foreign-function bridge, module loading and resolution, method replacement, debugger and watchdog surface for sdk/wren/)
- wren.wasm    (349912 bytes) — VM + shim, a standalone reactor
- LICENSE      — Wren (MIT), from the fork

There is no JavaScript glue. `sdk/wren/wasm.ts` instantiates the module
through the host's wasm seam (`sdk/platform/wasm.ts`) and implements its
imports: wren_host.c's `env.host_*` functions and WASI's `clock_time_get`.
`sdk/wren/wasm.test.ts` pins the exact import and export lists.

Build flags of note: STANDALONE_WASM (a reactor: `_initialize` runs the
constructors), ASYNCIFY with ASYNCIFY_IMPORTS=[env.host_call,env.host_call_bin] (blocking
`Host.call`/`Host.callBin`; the loader drives the unwind and rewind),
FILESYSTEM=0, ALLOW_MEMORY_GROWTH.
The `wren_debug_*` exports drive the fork's line hook and error hook
(sdk/wren/debug-engine.ts), and, while a program is stopped, evaluation in a
frame, value expansion, set next statement and hot-swap compiles on the
stopped thread (`wrenEvaluateInFrame`, `wrenGetInstanceField`,
`wrenGetMapEntry`, `wrenSetFrameLine`, `wrenInterpretInHook`);
`wren_watchdog_enable` installs its interrupt hook (sdk/wren/watchdog.ts).
`wren_vm_replace_*` drive `wrenReplaceMethods` (`WrenVM.hotSwap`, edit and continue);
`wren_vm_set_random_seed` drives `wrenSetRandomSeed` (`createVM({ randomSeed })`).

Reproduce:
```
WREN_REF=1bd967aedcd1c7d219ccd43f7f36dd08415abcd2 vendor/wren/build.sh
```
