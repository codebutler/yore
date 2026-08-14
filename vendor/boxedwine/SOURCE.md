# BoxedWine — provenance

Usermode x86 + Linux syscall shim that runs unmodified 32-bit Wine in the
browser (Emscripten / wasm). Powers the BoxedWine engine path in
`js/apps/wine/` (see `docs/boxedwine-integration-report.md`).

- Upstream: https://github.com/danoon2/Boxedwine (GPLv2)
- Site: https://www.boxedwine.org/
- Emulator pin: **master `e6f66edc` (2026-08-06)** WASM JIT (`make jit`,
  BoxedWine PR #151) + pc patches via `build.sh`. **Not** 26R1.0 ST interpreter.
- Last rebuild: 2026-08-13, emsdk **6.0.6**. `make jit` already passes
  `-sDEFAULT_TO_CXX` plus `--js-library=pc-{net,wm,audio}.js`. The glue inlines
  `dropOrphanWrite` / `pushAsyncIfPosOrTitle` from `pc-wm.js` — do not
  hand-edit `boxedwine.js`.
- Root FS: **Wine 11.0 + winepc.drv** (built by `winepc/build-fs.sh`; shipped
  as disc package `boxedwine-fs` on R2 via `ensurePackageBlob`, not as a git
  blob)

## Artifacts

| File | Notes |
|------|--------|
| `boxedwine.js` / `boxedwine.wasm` | Emscripten **JIT** glue + wasm (`make jit` with `BOXEDWINE_PC_VNET` + `BOXEDWINE_PC_WM` + `BOXEDWINE_PC_AUDIO`) |
| *(R2)* `boxedwine-fs` | Wine **11.0** TinyCore FS + `winepc.drv` / `winepc.so`, `Graphics=pc` (~504 MB). Channel package — see `js/packages/registry.ts`, published by `.github/workflows/boxedwine-fs-disc.yml` |
| `ski32.zip` | SkiFree demo app zip (upstream web demo) |
| `putty.zip` | PuTTY 0.60 — TCP acceptance (`-telnet 10.0.2.1`) |
| `mirc.zip` | mIRC 6.35 — IRC client (Buzz at `irc.buzz.internal:6667`) |
| `boxedwine-shell.js` | Upstream HTML shell (reference only — pc uses `pc-boot.js`) |
| `pc-boot.js` | **pc-authored** embed shim: Worker-safe Module + zip load + argv |
| `pc-jit-cache.js` | **pc-authored** IndexedDB bootstrap for cross-launch WASM JIT block reuse |
| `pc-net.js` | **pc-authored** Emscripten js-library: SAB ↔ `bw_vnet_*` |
| `pc-wm.js` | **pc-authored** Emscripten js-library: SAB ↔ `bw_pcwm_*` (`/dev/pcwm`) |
| `pc-audio.js` | **pc-authored** Emscripten js-library: SAB ↔ `bw_pcm_*` (OSS → `js/audio.ts`) |
| `devs/devpcwm.cpp` | `/dev/pcwm` with PCWM frame reassembly (guest `write()` is page-split) |
| `patches/sockets-vnet-26R1.patch` | GPL patch to `knativesocket.cpp` |
| `patches/pcwm-26R1.patch` | GPL patch: `/dev/pcwm` char device + VFS registration |
| `patches/pcaudio-26R1.patch` | GPL patch: `kdspaudio` → `bw_pcm_*` (bypass SDL WebAudio) |
| `winepc/` | Guest `winepc.drv` sources + `build-fs.sh` (rebuild the FS zip) |
| `build.sh` | Rebuild **JIT** web (`make jit`) with vnet + pcwm + pcm bridges (needs emsdk) |
| `readme.txt` | Upstream web-build notes (no GL/D3D on web) |
| `LICENSE` | GPLv2 |

### TCP (pc)

Stock web BoxedWine calls Emscripten `socket()` → SOCKFS/WebSocket (useless for
telnet). We rebuild with `-DBOXEDWINE_PC_VNET` so `KNativeSocketObject` talks
`bw_vnet_*` → SharedArrayBuffer rounds (same codec as wine-assembly
`winsock.ts`) → main-thread `createSockServicer` → `vnet.hostConnect`.

Outbound TCP + connected UDP (`SOCK_DGRAM` → `vnet.hostUdpConnect`):
`bind(0.0.0.0:0)` is a no-op success (Wine/PuTTY always binds before connect);
`listen`/`accept` return `EOPNOTSUPP`. Debug:
`localStorage["yore.wine.bwNetDebug"]="1"`.

### Boot UX

Cold ST Wine still needs tens of seconds of x86 emulation before SkiFree paints.
The Worker defers `{type:"ready"}` until the first `/dev/pcwm` write (winepc is
up) or the legacy SDL `Showing Window` log, then settles briefly so the host
progress dialog covers the blank canvas. `pc-boot.js` passes
`-env WINEDEBUG=-all` (override via `yore.wine.wineDebug`) and
`WINEDLLOVERRIDES=mscoree,mshtml=`.

First BoxedWine launch runs the disc Setup wizard for `boxedwine-fs` (same
`ensurePackageBlob` seam as Linux / Machines tools discs). Override for local
experiments only: `localStorage["cb.wine.boxedRootZip"]="some.zip"` under
`vendor/boxedwine/`.

The generated JIT glue looks up compiled blocks synchronously. Before loading
that glue, `boxed-worker.ts` uses `pc-jit-cache.js` to hydrate its in-memory
indexes from IndexedDB and leaves the database attached for new block writes.
The database name includes the BoxedWine source pin; bump it whenever the
emulator is rebuilt so ABI-incompatible cached wasm cannot cross builds.

### Rootless (`/dev/pcwm` + `winepc.drv`)

`BOXEDWINE_PC_WM` registers `/dev/pcwm`. Guest **winepc.drv** (in the FS zip,
`Graphics=pc`) opens that device and emits CREATE/DESTROY/POS/TITLE/
SURFACE_FLUSH. Main-thread `createWmServicer` + `WineRootlessHost` decode
frames (`js/apps/wine/winepc-abi.ts`).

There is **no X11→PCWM bridge**. Upstream’s X11 server may still exist inside
the emulator for other paths; product rootless is winepc only.

Guest `write()` to `/dev/pcwm` is split on ~4 KB RAM pages — `devs/devpcwm.cpp`
reassembles full PCWM frames before the SAB bridge (FLUSH is hundreds of KB).

Rebuild the FS zip: `bash vendor/boxedwine/winepc/build-fs.sh` (see
`winepc/BUILD.md`). Publish with the `Rebuild BoxedWine FS disc` workflow
(or copy the artifact next to the tree and dispatch with the path present).
Build artifact name `Wine-*-winepc.zip` stays gitignored.

### Audio (PCM)

`BOXEDWINE_PC_AUDIO` makes `KDspAudioSdl` call `bw_pcm_{open,write,close}`
instead of SDL WebAudio. Main-thread `createAudioServicer` resamples to 48 kHz
s16le and feeds `js/linux/guest-audio.ts` → master gain. Debug:
`localStorage["cb.wine.bwAudioDebug"]="1"`.

## Reproduce

```sh
bash vendor/boxedwine/build.sh          # emulator (needs emsdk)
bash vendor/boxedwine/winepc/build-fs.sh  # Wine 11 + winepc FS zip (needs multilib)
# Publish to R2 (repo secrets): Actions → "Rebuild BoxedWine FS disc"
# Or place the zip where the workflow can see it:
cp /tmp/winepc-fs-build/Wine-11.0-winepc.zip vendor/boxedwine/
# then workflow_dispatch (tree path 2 in boxedwine-fs-disc.yml)
```

## License

GPLv2 (BoxedWine). Wine inside the FS package is LGPL (Wine project). See
`LICENSE`. Same vendoring precedent as `vendor/dosbox/`, `vendor/qemu/`.
