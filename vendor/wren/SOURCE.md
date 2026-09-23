# Vendored Wren VM (WebAssembly) — provenance

The source of record is the codebutler/wren fork. VM changes go there first
(see `.claude/rules/wren.md`); never patch the VM here or contact wren-lang/wren.

Built by `vendor/wren/build.sh` on 2026-09-23T02:13:55Z.

**Do not hand-edit `wren.mjs` / `wren.wasm` — re-run `vendor/wren/build.sh`.**
The embedder shim `wren_host.c` IS source — edit it, then rebuild.

- Fork:     https://github.com/codebutler/wren.git
- Commit:   4282ced0292ebde6328907f45ae12af0bfd68313
- Ref:      4282ced0292ebde6328907f45ae12af0bfd68313
- Builder:  emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 6.0.9 (4e4223852a0835923411059a3929907d7df1232e)

Artifacts:
- wren_host.c  — embedder shim (foreign-function bridge + debugger surface for js/wren/)
- wren.mjs     (20051 bytes) — Emscripten ES6 glue
- wren.wasm    (301137 bytes) — VM + shim
- LICENSE      — Wren (MIT), from the fork

Build flags of note: MODULARIZE + EXPORT_ES6 (default factory `createWrenModule`),
ASYNCIFY (blocking `answer`/`wait`), FILESYSTEM=0, ALLOW_MEMORY_GROWTH.
The `wren_debug_*` exports drive the fork's line hook (js/wren/debug-engine.ts).

Reproduce:
```
WREN_REF=4282ced0292ebde6328907f45ae12af0bfd68313 vendor/wren/build.sh
```
