# MacinTalk 3 wasm build

The harness compiles to WebAssembly with the public API exported
(`mt_boot` / `mt_use_voice` / `mt_speak` / `mt_pcm` / `mt_pcm_len` / `mt_rate`
— see the "public speak API" block in `../harness.c`).

```sh
# (once) unfreeze the emscripten cache: cp -a /usr/share/emscripten/cache /tmp/emcache
export EM_CACHE=/tmp/emcache EM_FROZEN_CACHE=0
emcc -O2 -w -DMT_NO_MAIN -I musashi -I musashi/softfloat \
  harness.c musashi/m68kcpu.c musashi/m68kops.c musashi/m68kdasm.c \
  musashi/softfloat/softfloat.c \
  -sMODULARIZE=1 -sEXPORT_NAME=createMacinTalk -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=64MB \
  -sEXPORTED_FUNCTIONS=_mt_boot,_mt_use_voice,_mt_speak,_mt_pcm,_mt_pcm_len,_mt_rate,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=FS,ccall,cwrap,HEAPU8 \
  -o wasm/macintalk.js
```

Output: `macintalk.wasm` (~623KB) + `macintalk.js` glue (~67KB). The JS host
seeds MEMFS with `res/manifest_mt3.txt` + the engine's `ttvi` resources + the
voice `ttvd`/`ttvw` bins before calling `mt_boot` (see `test-node.mjs`).

Verified (2026-07-08): boots in ~110ms, renders ~3× realtime under node, and the
PCM is **bit-exact identical** to the native build for the same text+voice.
Voice switching mid-session works (Zarvox → Cellos on one boot).

Butler integration sketch: run the module in a Web Worker; ship
`macintalk.wasm` + engine resources + the 19 voice ttvd/ttvw bins as an
`omnia`-style disc package (Apple/SoftVoice binaries stay out of the repo);
`speak()` returns 8-bit 22254Hz mono → upsample into an AudioBuffer.
