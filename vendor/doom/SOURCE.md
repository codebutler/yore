# Vendored binaries — provenance

Built by `vendor/doom/build.sh` on 2026-05-17T14:14:28Z.

- Upstream: https://github.com/cloudflare/doom-wasm.git
- Commit:   65e0d3ae2ffa604155eebd96ed40da6567bd08f4
- Ref:      main
- Builder:  emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 3.1.74 (1092ec30a3fb1d46b1782ff1b4db5094d3d06ae5)

Artifacts:
- doom.js      (374390 bytes)
- doom.wasm    (7596155 bytes)
- doom1.wad    (4196020 bytes)

Reproduce:
```
DOOM_WASM_REF=65e0d3ae2ffa604155eebd96ed40da6567bd08f4 vendor/doom/build.sh
```
