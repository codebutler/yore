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
| `boxedwine.js` / `boxedwine.wasm` | Emscripten ST glue + wasm (**pc rebuild** with `BOXEDWINE_PC_VNET` + `BOXEDWINE_PC_WM`) |
| `boxedwine.zip` | Stripped Wine **6.0** TinyCore FS (~35 MB) from the ST web bundle |
| `ski32.zip` | SkiFree demo app zip (upstream web demo) |
| `putty.zip` | PuTTY 0.60 — TCP acceptance (`-telnet 10.0.2.1`) |
| `boxedwine-shell.js` | Upstream HTML shell (reference only — pc uses `pc-boot.js`) |
| `pc-boot.js` | **pc-authored** embed shim: Worker-safe Module + zip load + argv |
| `pc-net.js` | **pc-authored** Emscripten js-library: SAB ↔ `bw_vnet_*` |
| `pc-wm.js` | **pc-authored** Emscripten js-library: SAB ↔ `bw_pcwm_*` (`/dev/pcwm`) |
| `pc-audio.js` | **pc-authored** Emscripten js-library: SAB ↔ `bw_pcm_*` (OSS → `js/audio.ts`) |
| `patches/sockets-vnet-26R1.patch` | GPL patch to `knativesocket.cpp` |
| `patches/pcwm-26R1.patch` | GPL patch: `/dev/pcwm` char device + VFS registration |
| `patches/pcaudio-26R1.patch` | GPL patch: `kdspaudio` → `bw_pcm_*` (bypass SDL WebAudio) |
| `winepc/` | Full `winepc.drv` sources (init/window/surface/unixlib) + BUILD.md — guest PE not in zip yet |
| `build.sh` | Rebuild ST web with vnet + pcwm + pcm bridges (needs emsdk) |
| `readme.txt` | Upstream web-build notes (no GL/D3D on web) |
| `LICENSE` | GPLv2 |

### TCP (pc)

Stock web BoxedWine calls Emscripten `socket()` → SOCKFS/WebSocket (useless for
telnet). We rebuild with `-DBOXEDWINE_PC_VNET` so `KNativeSocketObject` talks
`bw_vnet_*` → SharedArrayBuffer rounds (same codec as wine-assembly
`winsock.ts`) → main-thread `createSockServicer` → `vnet.hostConnect`.

Outbound TCP + connected UDP (`SOCK_DGRAM` → `vnet.hostUdpConnect`):
`bind(0.0.0.0:0)` is a no-op success (Wine/PuTTY always binds before connect);
`listen`/`accept` return `EOPNOTSUPP`. Sockopts, name lookups, `sendmsg`/
`recvmsg`, and common ioctls (`FIONBIO`/`FIONREAD`/`SIOCATMARK`) are stubbed
so synthetic SAB fds never hit host POSIX. Debug:
`localStorage["cb.wine.bwNetDebug"]="1"`.

### Boot UX

`wineboot.exe.so` is shipped as `.hide` (upstream TinyCore web FS choice). ntdll
fails CreateProcess (`c0000135`) and returns immediately — there is no 30s boot-
event wait on that path. Cold ST Wine still needs ~15–25s of x86 emulation before
SkiFree paints; the Worker defers `{type:"ready"}` until BoxedWine logs
`Showing Window` (+3s settle) so the host progress dialog covers the blank
canvas. Progress text is only real milestones: `Loading <zip>…` (same-origin GET of
`vendor/boxedwine/*.zip` into MEMFS), `Loaded/Mounted … in N ms`, `Starting…`,
`Launching <program>…` (held through the quiet ST Wine stretch until ready).
`pc-boot.js` also passes `-env WINEDEBUG=-all` and
`WINEDLLOVERRIDES=mscoree,mshtml=`.

Wine **11** FS is not vendored here yet — will ship as an `ensurePackage` /
disc package when the driver stack needs it. ST Wine6 is enough for the
GDI/DirectDraw + TCP spike (SkiFree, PuTTY).

## Reproduce

```sh
bash vendor/boxedwine/fetch.sh   # upstream ST artifacts (overwrites js/wasm)
bash vendor/boxedwine/build.sh   # apply vnet + pcwm + pcm patches + rebuild (needs emsdk)
```

### Rootless (`/dev/pcwm`)

`BOXEDWINE_PC_WM` registers `/dev/pcwm`. The Worker passes `Module.bwWmSab`;
main-thread `createWmServicer` + `WineRootlessHost` decode `PCWM` frames
(`js/apps/wine/winepc-abi.ts`).

**Wine 6 (current zip):** X11→PCWM bridge (`pcwm-emit/` +
`patches/pcwm-rootless-x11-26R1.patch`) hooks `showWindow` / `moveWindow` /
`putBitsOnWnd` so top-level X windows emit CREATE/DESTROY/POS/TITLE/
SURFACE_FLUSH. Framed SDL still paints as fallback until the host adopts.

**Wine 11 (preferred long-term):** guest `winepc.drv` PE — sources under
`winepc/`, not in the FS zip yet (`winepc/BUILD.md`).

### Audio (PCM)

`BOXEDWINE_PC_AUDIO` makes `KDspAudioSdl` call `bw_pcm_{open,write,close}`
instead of SDL WebAudio. Main-thread `createAudioServicer` resamples to 48 kHz
s16le and feeds `js/linux/guest-audio.ts` → master gain. Driver boots with
sound enabled (no `-nosound`). Debug: `localStorage["cb.wine.bwAudioDebug"]="1"`.

## License

GPLv2 (BoxedWine). Wine inside `boxedwine.zip` is LGPL (Wine project). See
`LICENSE`. Same vendoring precedent as `vendor/dosbox/`, `vendor/qemu/`.
