# Vendored MacinTalk 3 emulation engine — provenance

Two parts live here:
- **`macintalk.mjs` / `macintalk.wasm` — OUR build artifact** (no Apple code):
  the Musashi 68k CPU emulator + a from-scratch Mac Toolbox harness, compiled
  to wasm.
- **`res/` + `voices/` — the original MacinTalk 3 synthesizer resources**
  (Apple/SoftVoice, PlainTalk 1.2, 1994 — abandonware) and the 19 classic
  voice files (`.ttvd` voice description + params; `.ttvw` instrument
  wavetable for the effect voices; `voices/voices.json` = id/name/original
  demo phrase metadata). `res/manifest_mt3.txt` lists the engine resources
  (extracted `ttvi`/`ttss`/`STR` resource-fork data) the emulator loads.

Source of truth: the `research/macintalk/emulator/` tree on the
`claude/relaxed-keller-11wgbv` branch of this repo — `harness.c` (the Toolbox
harness + public API) + Musashi (https://github.com/kstenerud/Musashi, MIT).
Full reverse-engineering record: `research/macintalk/05-emulation-harness.md`.

**Do not hand-edit `macintalk.mjs` — rebuild:**

```sh
# in the research tree (see research/macintalk/emulator/README.md for setup)
export EM_CACHE=/tmp/emcache EM_FROZEN_CACHE=0   # unfrozen cache copy
emcc -O2 -w -DMT_NO_MAIN -I musashi -I musashi/softfloat \
  harness.c musashi/m68kcpu.c musashi/m68kops.c musashi/m68kdasm.c \
  musashi/softfloat/softfloat.c \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createMacinTalk \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sENVIRONMENT=web,worker,node \
  -sEXPORTED_FUNCTIONS=_mt_boot,_mt_use_voice,_mt_speak,_mt_pcm,_mt_pcm_len,_mt_rate,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=FS,ccall,cwrap,HEAPU8 \
  -o macintalk.mjs
# then prepend the checkJs escape (jsconfig excludes vendor/ but imports pull it in):
sed -i '1i // @ts-nocheck' macintalk.mjs
```

Built 2026-07-08 with emcc 3.1.69. Layout:
- `macintalk.mjs`  — emscripten ES6 glue (default export: `createMacinTalk`).
- `macintalk.wasm` — Musashi + harness (~623KB), loaded beside the glue via
                     `locateFile`.

API (exported C functions, called via `cwrap`):
- `mt_boot()` → 0 ok — init the 68k, load the engine from MEMFS
  (`/res/manifest_mt3.txt` + resources; the host seeds MEMFS from the disc).
- `mt_use_voice(ttvdPath, ttvwPath|"")` → 0 ok — load + apply a voice.
- `mt_speak(text)` → PCM byte count — synthesize (blocking).
- `mt_pcm()` / `mt_pcm_len()` / `mt_rate()` — the 8-bit mono PCM result
  (22254 Hz).
