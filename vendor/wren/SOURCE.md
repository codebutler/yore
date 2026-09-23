# Vendored Wren VM (WebAssembly) — provenance

The source of record is the codebutler/wren fork. VM changes go there first
(see `.claude/rules/wren.md`); never patch the VM here or contact wren-lang/wren.

Built by `vendor/wren/build.sh` on 2026-09-23T02:27:24Z.

**Do not hand-edit `wren.mjs` / `wren.wasm` — re-run `vendor/wren/build.sh`.**
The embedder shim `wren_host.c` IS source — edit it, then rebuild.

- Fork:     https://github.com/codebutler/wren.git
- Commit:   2e027a8139fa85d1013316f789a1c2735744a790
- Ref:      2e027a8139fa85d1013316f789a1c2735744a790
- Builder:  emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 6.0.9-git

Artifacts:
- wren_host.c  — embedder shim (foreign-function bridge, method replacement, debugger surface for js/wren/)
- wren.mjs     (20295 bytes) — Emscripten ES6 glue
- wren.wasm    (308936 bytes) — VM + shim
- LICENSE      — Wren (MIT), from the fork

Build flags of note: MODULARIZE + EXPORT_ES6 (default factory `createWrenModule`),
ASYNCIFY (blocking `answer`/`wait`), FILESYSTEM=0, ALLOW_MEMORY_GROWTH.
The `wren_debug_*` exports drive the fork's line hook (js/wren/debug-engine.ts);
`wren_vm_replace_*` drive `wrenReplaceMethods` (`WrenVM.replaceMethods`, edit and continue).

Reproduce:
```
WREN_REF=2e027a8139fa85d1013316f789a1c2735744a790 vendor/wren/build.sh
```
