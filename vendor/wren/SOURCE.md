# Vendored Wren VM (WebAssembly) — provenance

The source of record is the codebutler/wren fork. VM changes go there first
(see `.claude/rules/wren.md`); never patch the VM here or contact wren-lang/wren.

Built by `vendor/wren/build.sh` on 2026-09-22T22:36:25Z.

**Do not hand-edit `wren.mjs` / `wren.wasm` — re-run `vendor/wren/build.sh`.**
The embedder shim `wren_host.c` IS source — edit it, then rebuild.

- Fork:     https://github.com/codebutler/wren.git
- Commit:   495628c8f5ed13e006d9fc406384b6bed5e29484
- Ref:      99d2f0b8fc2686134b32b18166e037639f7e9f2c
- Builder:  emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 6.0.9-git

Artifacts:
- wren_host.c  — embedder shim (foreign-function bridge + debugger surface for js/wren/)
- wren.mjs     (19935 bytes) — Emscripten ES6 glue
- wren.wasm    (292852 bytes) — VM + shim
- LICENSE      — Wren (MIT), from the fork

Build flags of note: MODULARIZE + EXPORT_ES6 (default factory `createWrenModule`),
ASYNCIFY (blocking `answer`/`wait`), FILESYSTEM=0, ALLOW_MEMORY_GROWTH.
The `wren_debug_*` exports drive the fork's line hook (js/wren/debug-engine.ts).

Reproduce:
```
WREN_REF=495628c8f5ed13e006d9fc406384b6bed5e29484 vendor/wren/build.sh
```
