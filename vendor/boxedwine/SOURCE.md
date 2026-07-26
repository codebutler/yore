# BoxedWine — provenance

Usermode x86 + Linux syscall shim that runs unmodified 32-bit Wine in the
browser (Emscripten / wasm). Powers the BoxedWine engine path in
`js/apps/wine/` (see `docs/boxedwine-integration-report.md`).

- Upstream: https://github.com/danoon2/Boxedwine (GPLv2)
- Site: https://www.boxedwine.org/
- Vendored build: **26R1.0 SingleThreaded** web release (pre–WASM-JIT).
  Prefer rebuilding from master with `make jit` once the embed path is stable.
- Fetched: 2026-07-26 via `fetch.sh` from the GitHub release zip.

## Artifacts

| File | Notes |
|------|--------|
| `boxedwine.js` / `boxedwine.wasm` | Emscripten ST glue + wasm (~2.2 MB) |
| `boxedwine.zip` | Stripped Wine **6.0** TinyCore FS (~35 MB) from the ST web bundle |
| `ski32.zip` | SkiFree demo app zip (upstream web demo) |
| `boxedwine-shell.js` | Upstream HTML shell (reference only — pc uses `pc-boot.js`) |
| `pc-boot.js` | **pc-authored** embed shim: Worker-safe Module + zip load + argv |
| `readme.txt` | Upstream web-build notes (no GL/D3D on web) |
| `LICENSE` | GPLv2 |

Wine **11** FS is not vendored here yet — will ship as an `ensurePackage` /
disc package when the driver stack needs it. ST Wine6 is enough for the
GDI/DirectDraw spike (SkiFree, etc.).

## Reproduce

```sh
bash vendor/boxedwine/fetch.sh
```

## License

GPLv2 (BoxedWine). Wine inside `boxedwine.zip` is LGPL (Wine project). See
`LICENSE`. Same vendoring precedent as `vendor/dosbox/`, `vendor/qemu/`.
