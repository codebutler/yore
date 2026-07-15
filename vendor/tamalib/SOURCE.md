# Vendored TamaLIB wasm build — provenance

TamaLIB (<https://github.com/jcrona/tamalib>) is Jean-Christophe Rona's
hardware-agnostic first-gen Tamagotchi (Epson E0C6S46) emulation library,
GPL-2.0-or-later — `LICENSE` in this directory is its license and covers
everything here. Idea inspired by tonypan2's tamagotchi-p1-web
(<https://github.com/tonypan2/tamagotchi-p1-web>), but the wrapper is our
own: that project bakes the ROM into the binary at build time and drives JS
via `emscripten_run_script` strings; ours takes the ROM at runtime and
exposes poll-able heap buffers (see `tama_wasm.c`'s header comment).

**Do not hand-edit `tamalib.mjs` / `tamalib.wasm` — re-run `build.sh`**
(clones emsdk + tamalib pinned below; needs network).

| Source | Version |
|---|---|
| `jcrona/tamalib` | `ce304d55f9a73c60232ce3f552e7983db3fa399c` (master @ 2026-07) |
| emsdk | 3.1.74 |

Layout:
- `tama_wasm.c` — our HAL + wasm export surface (the editable source).
- `hal_types.h` — TamaLIB's required integrator header (µs timestamps).
- `tamalib.mjs` + `tamalib.wasm` — built ES6 MODULARIZE'd factory
  (`createTamalib`), consumed by `js/apps/tama/tama-worker.ts`.
- `LICENSE` — GPL-2.0 (TamaLIB's, also covers our wrapper).

Built artifacts (2026-07-15):

```
650ff57c2fd85caa692e63efc84b427a344144e18367d677d3a9bebd31eef06e  tamalib.mjs
a184b669c23767965dea77a981e1aab8738bf0a83e0b45ed3d6231634890c972  tamalib.wasm
```

## The ROM is NOT here

This vendored wasm is only the CPU/LCD/buzzer core and carries an empty ROM
buffer — the Tamagotchi P1 program (`tama.b`, 12,288 bytes, MD5
`3fce172403c27274e59723bbb9f6d8e9`, SHA-1
`4b4979cf92dc9d2fb6d7295a38f209f3da144f72`) is not compiled in. The Tama app
loads the ROM at runtime and ships it as a committed asset at
`js/apps/tama/tama.b` (see that dir's `README.md`).
