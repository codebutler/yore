# BoxedWine — provenance

Usermode x86 + Linux syscall shim that runs unmodified 32-bit Wine in the
browser (Emscripten / wasm). Powers the BoxedWine engine path in
`js/apps/wine/` (see `docs/boxedwine-integration-report.md`).

- Upstream: https://github.com/danoon2/Boxedwine (GPLv2)
- Site: https://www.boxedwine.org/
- Emulator pin: **master `e6f66edc` (2026-08-06)** WASM JIT (`make jit`,
  BoxedWine PR #151) + Yore patches via `build.sh`. **Not** 26R1.0 ST interpreter.
- Last rebuild: 2026-08-14, emsdk **6.0.6**. `make jit` already passes
  `-sDEFAULT_TO_CXX` plus `--js-library=yore-{net,wm,audio}.js`. The glue inlines
  `dropOrphanWrite` / `pushAsyncIfPosOrTitle` from `yore-wm.js` — do not
  hand-edit `boxedwine.js`.
- The Yore build enables bounded launch diagnostics: one line per guest
  process start/exec/exit and only syscalls taking at least 250 ms. The worker
  folds these into `yoreBwStrace` launch samples; full syscall tracing remains
  off because its volume materially slows Wine boot.
- Root FS: **Wine 11.0 + wineyore.drv** (built by `wineyore/build-fs.sh`; shipped
  as disc package `boxedwine-fs` on R2 via `ensurePackageBlob`, not as a git
  blob)

## Artifacts

| File | Notes |
|------|--------|
| `boxedwine.js` / `boxedwine.wasm` | Emscripten **JIT** glue + wasm (`make jit` with `BOXEDWINE_YORE_VNET` + `BOXEDWINE_YORE_WM` + `BOXEDWINE_YORE_AUDIO`) |
| *(R2)* `boxedwine-fs` | Wine **11.0** TinyCore FS + `wineyore.drv` / `wineyore.so`, `Graphics=yore` (~504 MB). Channel package — see `js/packages/registry.ts`, published by `.github/workflows/boxedwine-fs-disc.yml` |
| `ski32.zip` | SkiFree demo app zip (upstream web demo) |
| `putty.zip` | PuTTY 0.60 — TCP acceptance (`-telnet 10.0.2.1`) |
| `mirc.zip` | mIRC 6.35 — IRC client (Buzz at `irc.buzz.internal:6667`) |
| `boxedwine-shell.js` | Upstream HTML shell (reference only — pc uses `yore-boot.js`) |
| `yore-boot.js` | **pc-authored** embed shim: Worker-safe Module + zip load + argv |
| `yore-net.js` | **pc-authored** Emscripten js-library: SAB ↔ `bw_vnet_*` |
| `yore-wm.js` | **pc-authored** Emscripten js-library: SAB ↔ `bw_yorewm_*` (`/dev/yorewm`) |
| `yore-audio.js` | **pc-authored** Emscripten js-library: SAB ↔ `bw_pcm_*` (OSS → `js/audio.ts`) |
| `devs/devyorewm.cpp` | `/dev/yorewm` with YORE frame reassembly (guest `write()` is page-split) |
| `patches/sockets-vnet.patch` | GPL patch to `knativesocket.cpp` |
| `patches/yorewm.patch` | GPL patch: `/dev/yorewm` char device + VFS registration |
| `patches/yoreaudio.patch` | GPL patch: `kdspaudio` → `bw_pcm_*` (bypass SDL WebAudio) |
| `patches/makefile-jit-yore.patch` | GPL patch: `make jit` flags + js-library wiring |
| `patches/launch-diagnostics.patch` | GPL patch: bounded process lifecycle + slow-syscall launch probes |
| `wineyore/` | Guest `wineyore.drv` sources + `build-fs.sh` (rebuild the FS zip) |
| `build.sh` | Rebuild **JIT** web (`make jit`) with vnet + yorewm + pcm bridges (needs emsdk) |
| `readme.txt` | Upstream web-build notes (no GL/D3D on web) |
| `LICENSE` | GPLv2 |

### TCP (pc)

Stock web BoxedWine calls Emscripten `socket()` → SOCKFS/WebSocket (useless for
telnet). We rebuild with `-DBOXEDWINE_YORE_VNET` so `KNativeSocketObject` talks
`bw_vnet_*` → SharedArrayBuffer rounds (same codec as wine-assembly
`winsock.ts`) → main-thread `createSockServicer` → `vnet.hostConnect`.

Outbound TCP + connected UDP (`SOCK_DGRAM` → `vnet.hostUdpConnect`):
`bind(0.0.0.0:0)` is a no-op success (Wine/PuTTY always binds before connect);
`listen`/`accept` return `EOPNOTSUPP`. Debug:
`localStorage["yore.wine.bwNetDebug"]="1"`.

### Boot UX

Cold ST Wine still needs tens of seconds of x86 emulation before SkiFree paints.
The Worker defers `{type:"ready"}` until the first `/dev/yorewm` write (yorewm is
up) or the legacy SDL `Showing Window` log, then settles briefly so the host
progress dialog covers the blank canvas. `yore-boot.js` passes
`-env WINEDEBUG=-all` (override via `yore.wine.wineDebug`) and
`WINEDLLOVERRIDES=mscoree,mshtml=`.

First BoxedWine launch runs the disc Setup wizard for `boxedwine-fs` (same
`ensurePackageBlob` seam as Linux / Machines tools discs). Override for local
experiments only: `localStorage["yore.wine.boxedRootZip"]="some.zip"` under
`vendor/boxedwine/`.

### Rootless (`/dev/yorewm` + `wineyore.drv`)

`BOXEDWINE_YORE_WM` registers `/dev/yorewm`. Guest **wineyore.drv** (in the FS
zip, `Graphics=yore`) opens that device and emits CREATE/DESTROY/POS/TITLE/
SURFACE_FLUSH. Main-thread `createWmServicer` + `WineRootlessHost` decode
frames (`js/apps/wine/yorewm-abi.ts`).

There is **no X11→YORE bridge**. Upstream's X11 server may still exist inside
the emulator for other paths; product rootless is wineyore only.

Guest `write()` to `/dev/yorewm` is split on ~4 KB RAM pages —
`devs/devyorewm.cpp` reassembles full YORE frames before the SAB bridge
(FLUSH is hundreds of KB).

Rebuild the FS zip: `bash vendor/boxedwine/wineyore/build-fs.sh` (see
`wineyore/BUILD.md`). Publish with the `Rebuild BoxedWine FS disc` workflow
(or copy the artifact next to the tree and dispatch with the path present).
Build artifact name `Wine-*-wineyore.zip` stays gitignored.

### Audio (PCM)

`BOXEDWINE_YORE_AUDIO` makes `KDspAudioSdl` call `bw_pcm_{open,write,close}`
instead of SDL WebAudio. Main-thread `createAudioServicer` resamples to 48 kHz
s16le and feeds `js/linux/guest-audio.ts` → master gain. Debug:
`localStorage["yore.wine.bwAudioDebug"]="1"`.

## Reproduce

```sh
bash vendor/boxedwine/build.sh          # emulator (needs emsdk)
bash vendor/boxedwine/wineyore/build-fs.sh  # Wine 11 + wineyore FS zip (needs multilib)
# Publish to R2 (repo secrets): Actions → "Rebuild BoxedWine FS disc"
# Or place the zip where the workflow can see it:
cp /tmp/wineyore-fs-build/Wine-11.0-wineyore.zip vendor/boxedwine/
# then workflow_dispatch (tree path 2 in boxedwine-fs-disc.yml)
```

## License

GPLv2 (BoxedWine). Wine inside the FS package is LGPL (Wine project). See
`LICENSE`. Same vendoring precedent as `vendor/dosbox/`, `vendor/qemu/`.
