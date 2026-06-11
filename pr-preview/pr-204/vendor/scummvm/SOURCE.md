# Vendored binaries — provenance

Built by `vendor/scummvm/build.sh` on 2026-06-11T19:25:21Z.

- Upstream: https://github.com/scummvm/scummvm.git
- Ref:      v2.9.1 (9d9b9e93108a276c551aeffa390169ccc5148e15)
- Builder:  upstream-pinned emsdk 3.1.51 (dists/emscripten/build.sh)
- Engines:  sky, queen, lure (all others disabled; static, no plugins)
- Extra LDFLAGS: `-lidbfs.js -sEXPORTED_RUNTIME_METHODS=FS,callMain`

Artifacts:
- scummvm.js    (212843 bytes)
- scummvm.wasm  (10485398 bytes)
- data/         (themes + sky.cpt / queen.tbl / lure.dat support files)

Game data (officially freeware, redistributed by scummvm.org):
- games/sky/    — Beneath a Steel Sky (floppy 1.3), Revolution Software
- games/queen/  — Flight of the Amazon Queen (floppy), John Passfield / IBI
- games/lure/   — Lure of the Temptress (VGA 1.1), Revolution Software

Reproduce:
```
SCUMMVM_REF=v2.9.1 vendor/scummvm/build.sh
```
