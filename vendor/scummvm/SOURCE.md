# Vendored binaries — provenance

Built by `vendor/scummvm/build.sh` (off-the-main-thread worker build, #280).

- Upstream: https://github.com/scummvm/scummvm.git
- Ref:      v2.9.1 (9d9b9e93108a276c551aeffa390169ccc5148e15)
- Builder:  upstream-pinned emsdk 3.1.51; on arm64 stub it to a system emcc
            (≥3.1.69) with a writable EM_CACHE (see build.sh header + the memory
            note scummvm-offthread-toolchain).
- Model:    OFF the browser main thread — the stock single-threaded ASYNCIFY
            build runs inside ONE Web Worker (js/apps/scummvm/scummvm-worker.js),
            NOT via PROXY_TO_PTHREAD (which deadlocks ScummVM's now-real pthreads
            on no-op mutexes). MODULARIZE so the host instantiates a fresh
            instance per launch.
- Engines:  sky, queen, lure (all others disabled; static, no plugins)
- Patches:  offthread-worker.patch — skip ScummVM's GL feature probe on
            emscripten, force the SurfaceSDL software renderer, no-op the
            args-clobbering --pre-js. patch-worker-glue.mjs — redirect SDL's
            canvas lookup to Module.canvas + fake screen/window size reads (a
            worker has no document/window/screen).
- Extra LDFLAGS: `-lidbfs.js -sEXPORTED_RUNTIME_METHODS=FS,callMain
                   -s MODULARIZE=1 -s EXPORT_NAME=createScummVMModule -gsource-map`
- EXEEXT .js (not .html — Debian emscripten's html-minifier-terser is broken).

Artifacts:
- scummvm.js    (400416 bytes)
- scummvm.wasm  (11268896 bytes)
- data/         (themes + sky.cpt / queen.tbl / lure.dat support files)

Game data (officially freeware, redistributed by scummvm.org):
- games/sky/    — Beneath a Steel Sky (floppy 1.3), Revolution Software
- games/queen/  — Flight of the Amazon Queen (floppy), John Passfield / IBI
- games/lure/   — Lure of the Temptress (VGA 1.1), Revolution Software

Reproduce:
```
SCUMMVM_REF=v2.9.1 vendor/scummvm/build.sh
```

## Worker ES modules

The worker hosts import the generated ES modules. After the engine's normal
build or refresh, run:

```sh
bun scripts/vendor-engine-modules.mjs scummvm
```

The build-time adapter and its loading contract are documented in
[docs/engine-modules.md](../../docs/engine-modules.md). Keep the original
classic artifacts as reproducible inputs; do not edit generated modules.
