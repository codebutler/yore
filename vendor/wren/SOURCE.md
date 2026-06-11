# Vendored Wren VM (WebAssembly) — provenance

Built by `vendor/wren/build.sh` on 2026-06-11T12:37:33Z.

**Do not hand-edit `wren.mjs` / `wren.wasm` — re-run `vendor/wren/build.sh`.**
The embedder shim `wren_host.c` IS source — edit it, then rebuild.

- Upstream: https://github.com/wren-lang/wren.git
- Commit:   99d2f0b8fc2686134b32b18166e037639f7e9f2c
- Ref:      99d2f0b8fc2686134b32b18166e037639f7e9f2c
- Builder:  emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 6.0.0 (afa15e0c56d1292e073c2c91bafc1d5e0cdf0dd3)

Artifacts:
- wren_host.c  — embedder shim (foreign-function bridge to js/wren/index.js)
- wren.mjs     (19196 bytes) — Emscripten ES6 glue
- wren.wasm    (280652 bytes) — VM + shim
- LICENSE      — Wren upstream (MIT)

Build flags of note: MODULARIZE + EXPORT_ES6 (default factory `createWrenModule`),
ASYNCIFY (blocking `answer`/`wait`), FILESYSTEM=0, ALLOW_MEMORY_GROWTH.

Reproduce:
```
WREN_REF=99d2f0b8fc2686134b32b18166e037639f7e9f2c vendor/wren/build.sh
```
