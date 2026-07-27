# vendor/basiliskii

Basilisk II (68k Mac II / Quadra) emulator for the Machines app's `basiliskii`
backend. The engine runs **off the main thread** in a Web Worker via
`js/wasm-worker/basilisk-{protocol,worker,host}.ts`.

## Files

| File | What | Provenance |
|---|---|---|
| `BasiliskII.mjs` | Emscripten glue — ES6 module, `export default emulator()`, `ENVIRONMENT=worker` | Imported from `mihaip/infinite-mac` @ `e5e749e7a5c20a02d2abf3746a13391ea855ab27` → `src/emulator/worker/emscripten/BasiliskII.js` |
| `BasiliskII.wasm` | Built engine (sha256 `569e9e2a445398ecac70b4c849ede6224b14b4c2dee65fc5a0ed90561ebed07c`, ~1.7 MB) | Rebuilt from macemu pin + `patches/0001-ether-forward-all-destinations.patch` |
| `Quadra-650.rom` | Quadra 650 ROM, 1048576 B (sha256 `05ad753fb594e656cf078023ec189e09e2a7655a780de993b75b8c51ed6b09ca`) | Infinite Mac `src/Data/Quadra-650.rom` |
| `System-7.5.HD.dsk` | Bootable System 7.5 HD, 41943040 B (sha256 `b0bf55891e10c0c31c7457bcb7127582572a12f9800a7d31b4c9037e93828c0e`) | Infinite Mac `Images/System 7.5 HD.dsk` |
| `Infinite-HD.dsk` | Stub library volume, 5242880 B (sha256 `8dfbe3d74985296d1a9cc24836b7681d3e999ff5d57f48a21c964d3b27e99b45`) | Infinite Mac `Images/Infinite HD.dsk` — satisfies the desktop alias on System 7.5 |
| `build.sh` | Rebuild recipe from `mihaip/macemu` (`infinite-mac-kanjitalk755`) | See below |

Engine C++ source pin: `mihaip/macemu` @ `b8f4eb889d507551b57090c48f41c8de1db73ed8`
(`infinite-mac-kanjitalk755` branch — Wasm port of kanjitalk755/macemu).

## Why the HD is vendored (not a disc package)

The System 7.5 image is 40 MB — large for a floppy-style Mini vMac asset, but
well within the repo's existing heavy-vendor posture (QEMU engines alone are
~81 MB). No CORS+CORP host serves Mac disks under our COEP `require-corp`, so
streaming is not an option. A later move to `ensureDisc("mac-system75")` is
fine; v1 vendors the bytes next to the engine so cold boot works offline with
zero CORP publish step.

## ROM / disk redistribution

Apple-copyrighted ROM and System software, vendored under the same
widely-followed posture as infinitemac.org and Mini vMac in this repo.

## Rebuilding the engine

```sh
bash vendor/basiliskii/build.sh
```

Requires Docker (Infinite Mac's `macemu_emsdk` image) or an equivalent
Emscripten toolchain. The script clones `mihaip/macemu` at the pin above,
runs `_embootstrap.sh` → `_emconfigure.sh` → `make` in
`BasiliskII/src/Unix`, and copies the ES6 glue + wasm here. Prefer rebuilding
over hand-editing the committed binary.

## workerApi surface (what the C++ JS glue calls)

From `BasiliskII/src/Unix/JS/*.cpp` + `timer_unix.cpp`:

- **video:** `didOpenVideo(w,h)`, `blit(ptr,len)` (RGBA; `len===0` = no-change)
- **input:** `acquireInputLock(instructionCount?)`, `releaseInputLock()`,
  `getInputValue(addr)`, Infinite Mac `InputBufferAddresses` layout
- **idle:** `idleWait()→bool`, `sleep(timeSeconds)`
- **disks:** `open/size/read/write/close`, `isMediaPresent`, `isFixedDisk`, `eject`
- **audio:** `didOpenAudio`, `enqueueAudio`, `audioBufferSize` (s16le mono @ 22050)
- **ether:** `etherSeed`, `etherInit`, `etherWrite`, `etherRead` (RX via SAB ring;
  TX via `postMessage` → vnet). Engine patch
  `patches/0001-ether-forward-all-destinations.patch` removes Infinite Mac's
  `0xb2`-only unicast filter so IP traffic to the gateway MAC works.
- **clipboard:** `getClipboardText` (SAB JSON), `setClipboardText` → host
- **CD-ROM:** prefs `cdrom /cdrom0` + removable `disks.*` slot; insert/eject
  via CD control SAB drained in `idleWait`

Boot: MEMFS `prefs` + `/rom` + ExtFS seed under `/Shared`; disk bytes in a
SharedArrayBuffer served via `disks.*`; `Module.arguments = ["--config", "prefs"]`.

## Disk persistence

Guest writes go into the shared disk SAB. A side dirty-bitmap SAB (1 bit per
4 KiB block) records which blocks changed. `saveDisk()` packs those into a
CBHD overlay (`js/apps/machines/disk-overlay.ts`); boot applies the overlay
onto the pristine vendored `.dsk`.
