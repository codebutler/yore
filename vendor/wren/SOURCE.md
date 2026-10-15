# Vendored Wren VM (WebAssembly) — provenance

The source of record is the codebutler/wren fork. VM changes go there first
(see `.claude/rules/wren.md`); never patch the VM here or contact wren-lang/wren.

Built by `vendor/wren/build.sh` on 2026-10-15T03:57:08Z.

**Do not hand-edit `wren.mjs` / `wren.wasm` — re-run `vendor/wren/build.sh`.**
The embedder shim `wren_host.c` IS source — edit it, then rebuild.

- Fork:     https://github.com/codebutler/wren.git
- Commit:   716b136f8c46b0c66b95583947af295b331f1234
- Ref:      716b136f8c46b0c66b95583947af295b331f1234
- Builder:  emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 6.0.10-git

Artifacts:
- wren_host.c  — embedder shim (foreign-function bridge, module loading and resolution, method replacement, debugger and watchdog surface for js/wren/)
- wren.mjs     (23944 bytes) — Emscripten ES6 glue
- wren.wasm    (347681 bytes) — VM + shim
- LICENSE      — Wren (MIT), from the fork

Build flags of note: MODULARIZE + EXPORT_ES6 (default factory `createWrenModule`),
ASYNCIFY (blocking `answer`/`wait`), FILESYSTEM=0, ALLOW_MEMORY_GROWTH.
The `wren_debug_*` exports drive the fork's line hook and error hook
(js/wren/debug-engine.ts), and, while a program is stopped, evaluation in a
frame, value expansion, set next statement and hot-swap compiles on the
stopped thread (`wrenEvaluateInFrame`, `wrenGetInstanceField`,
`wrenGetMapEntry`, `wrenSetFrameLine`, `wrenInterpretInHook`);
`wren_watchdog_enable` installs its interrupt hook (js/wren/watchdog.ts).
`wren_vm_replace_*` drive `wrenReplaceMethods` (`WrenVM.hotSwap`, edit and continue);
`wren_vm_set_random_seed` drives `wrenSetRandomSeed` (`createVM({ randomSeed })`).

Reproduce:
```
WREN_REF=716b136f8c46b0c66b95583947af295b331f1234 vendor/wren/build.sh
```
