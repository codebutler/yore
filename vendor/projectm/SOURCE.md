# Vendored projectM (WebGL2 WebAssembly) — provenance

projectM is the open-source reimplementation of Winamp's MilkDrop visualizer.
This is libprojectM built from source with Emscripten for WebGL2, plus our C
surface `shim.c`.

Built by `vendor/projectm/build.sh` on 2026-10-26T02:41:59Z.

**Do not hand-edit `projectm.mjs` / `projectm.wasm` — rebuild with
`EM_CACHE=/private/tmp/emcache bash vendor/projectm/build.sh`.** `shim.c` IS
source: edit it, then rebuild.

The upstream repository is read-only provenance: never open issues, PRs or
comments there. A change to projectM's own source goes into a
`codebutler/projectm` fork first, then `PROJECTM_REPO`/`PROJECTM_REF` point
at the fork.

- Upstream:       https://github.com/projectM-visualizer/projectm.git
- Tag:            v4.1.8
- Commit:         4967dc003e5206d7df3ff447287f7609c47d2343
- projectm-eval:  e8c311e86f4d8c082e96e02b6a33525034eee6d4 (git submodule of the commit above)
- Builder:        emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 6.0.10-git

Artifacts:
- shim.c         — the C surface (pm_* below); pc source
- projectm.mjs   (100976 bytes) — Emscripten ES6 glue, default export `createProjectM(moduleArg?)`
- projectm.wasm  (963609 bytes) — libprojectM + projectm-eval + shim
- COPYING        — projectM's LGPL notice followed by the GNU LGPL 2.1 text (upstream `COPYING` + `LICENSE.txt`)

## License (LGPL-2.1)

libprojectM is licensed under the GNU Lesser General Public License, version
2.1 or later (`COPYING`). The corresponding source is the upstream commit
above plus `shim.c` and `build.sh` in this directory, which rebuild these
artifacts exactly; anyone may relink by changing either and re-running it.

## Interface

`createProjectM(moduleArg?)` resolves to the module. Every `pm_*` call needs
the WebGL2 context current: the embedder makes the context and binds it,

```js
const h = Module.GL.registerContext(gl, { majorVersion: 2, minorVersion: 0 });
Module.GL.makeContextCurrent(h);
Module._pm_create(width, height);
```

| C function | Behavior |
|---|---|
| `int pm_create(int width, int height)` | 0 = ok, nonzero = failure |
| `void pm_destroy(void)` | |
| `void pm_resize(int width, int height)` | |
| `int pm_load_preset(const char* utf8, int smooth)` | preset .milk TEXT; 0 = ok, nonzero = rejected (the old preset keeps running) |
| `void pm_pcm_u8_mono(const uint8_t* samples, int count)` | `projectm_pcm_add_uint8(…, PROJECTM_MONO)` |
| `void pm_render(void)` | |
| `void pm_set_soft_cut(double seconds)` | |
| `void pm_set_texture_path(const char* path)` | one search path in the module FS; reloads textures |

Also exported: `_malloc`, `_free`, and the runtime methods `GL`, `HEAPU8`,
`stringToUTF8`, `lengthBytesUTF8`, `FS`. `pm_create` turns projectM's own
switching off (a preset duration of 10^9 s, hard cuts disabled, its
switch-requested callback ignored), so the embedder drives every change.

Notes for embedders:
- `GL.registerContext` enables the context's supported extensions by default
  (`enableExtensionsByDefault`), so the float colour-buffer extension the
  motion-vector textures need comes with it.
- `pm_load_preset` rejects what projectM itself rejects: empty data, a
  preset it cannot parse, expression code that does not compile. A preset
  whose warp/comp shader fails to translate is still accepted (projectM
  carries on with its default shader), as measured in a Chromium worker.
- `ALLOW_MEMORY_GROWTH` is on: re-read `Module.HEAPU8` after any call that
  may allocate (`_malloc`, `pm_load_preset`, …); never cache the view.
- `-sENVIRONMENT=worker` hard-codes the worker branch (no runtime
  detection), so the glue reads no worker global at load: it finds the wasm
  with `new URL("projectm.wasm", import.meta.url)` and touches no DOM, which
  also holds in a Bun worker (no `location`, no `WorkerGlobalScope`). Nothing
  wider (`web,worker`) is needed.
- **Supply the wasm through `instantiateWasm`.** By default the glue calls
  `WebAssembly.instantiateStreaming(fetch(url))`, which never settles inside
  a Bun 1.4.2 worker (it neither resolves nor rejects, so the
  glue's ArrayBuffer fallback never runs; `WebAssembly.compileStreaming`
  hangs the same way, while `WebAssembly.instantiate(bytes)` works). This
  glue does not read `Module.wasmBinary` (it is not in emcc's default
  `INCOMING_MODULE_JS_API`). So an embedder fetches the bytes (or compiles a
  `WebAssembly.Module` once) and passes
  `instantiateWasm(imports, done) { WebAssembly.instantiate(bytes, imports).then((r) => done(r.instance)); return {}; }`
  — the same path works in a browser worker.

## Build flags

```
-O3 -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createProjectM -sENVIRONMENT=worker
-sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2 -sALLOW_MEMORY_GROWTH -sFILESYSTEM=1
-sNO_DISABLE_EXCEPTION_CATCHING
-sEXPORTED_FUNCTIONS=_pm_create,_pm_destroy,_pm_resize,_pm_load_preset,_pm_pcm_u8_mono,_pm_render,_pm_set_soft_cut,_pm_set_texture_path,_malloc,_free
-sEXPORTED_RUNTIME_METHODS=GL,HEAPU8,stringToUTF8,lengthBytesUTF8,FS
```

No pthreads, so no SharedArrayBuffer. No `FULL_ES2`/`FULL_ES3` emulation and
no SDL at link. `-sNO_DISABLE_EXCEPTION_CATCHING` matches the compile options
projectM's CMake applies: a bad preset is a C++ exception that projectM turns
into its "switch failed" callback, which `pm_load_preset` reports.

CMake options: `ENABLE_SYSTEM_PROJECTM_EVAL=OFF ENABLE_SYSTEM_GLM=OFF
ENABLE_PLAYLIST=OFF ENABLE_SDL_UI=OFF BUILD_TESTING=OFF BUILD_DOCS=OFF
ENABLE_INSTALL=OFF ENABLE_DEBUG_POSTFIX=OFF USE_PTHREADS=OFF`, Release.

Reproduce:
```
EM_CACHE=/private/tmp/emcache PROJECTM_REF=4967dc003e5206d7df3ff447287f7609c47d2343 bash vendor/projectm/build.sh
```
