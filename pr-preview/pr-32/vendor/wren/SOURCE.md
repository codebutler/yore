# Vendored Wren VM (WebAssembly) — provenance

Built by `vendor/wren/build.sh` on 2026-05-26T13:17:30Z.

**Do not hand-edit `wren.mjs` / `wren.wasm` — re-run `vendor/wren/build.sh`.**
The embedder shim `wren_host.c` IS source — edit it, then rebuild.

- Upstream: https://github.com/wren-lang/wren.git
- Commit:   99d2f0b8fc2686134b32b18166e037639f7e9f2c
- Ref:      99d2f0b8fc2686134b32b18166e037639f7e9f2c
- Builder:  emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 3.1.74 (1092ec30a3fb1d46b1782ff1b4db5094d3d06ae5)

Artifacts:
- wren_host.c  — embedder shim (foreign-function bridge to js/wren/index.js)
- wren.mjs     (21129 bytes) — Emscripten ES6 glue
- wren.wasm    (282804 bytes) — VM + shim
- LICENSE      — Wren upstream (MIT)

Build flags of note: MODULARIZE + EXPORT_ES6 (default factory `createWrenModule`),
ASYNCIFY (blocking `answer`/`wait`), FILESYSTEM=0, ALLOW_MEMORY_GROWTH.

Reproduce:
```
WREN_REF=99d2f0b8fc2686134b32b18166e037639f7e9f2c vendor/wren/build.sh
```
