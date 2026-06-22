# vendor/minivmac

Mini vMac (68k Macintosh) emulator for the Machines app's `minivmac` backend.
The engine runs **off the main thread** in a Web Worker via `js/wasm-worker/`.

## Files

| File | What | Provenance |
|---|---|---|
| `minivmac.mjs` | Built emscripten glue — ES6 module, `export default emulator()` factory, `ENVIRONMENT=worker` | Built by `build.sh` |
| `minivmac-Plus.wasm` | Built engine (Mac Plus / 68000 core) | Built by `build.sh` |
| `vMac-Plus.rom` | Macintosh Plus ROM, 131072 B, checksum `0x4D1F8172` (Plus v3 "Loud Harmonicas") | archive.org `minivmacDev608` → `Goodies/vMac.ROM.zip` |
| `System-6.0.8.dsk` | **Bootable** "System Startup" 1.44MB floppy, DiskCopy 4.2 format, 1474644 B (engine built with `-sony-dc42 1`, so DC42 is read natively) | archive.org `mac_MacOS_6.0.8` → `MacOS_6.0.8_System_Startup.img` |

sha256 (assets): see `git log` / verify with `sha256sum vendor/minivmac/*`.

## Rebuilding the engine

```sh
sudo apt install emscripten      # or any emscripten toolchain
bash vendor/minivmac/build.sh
```

`build.sh` clones `mihaip/minivmac` at the pinned SHA, runs its
`emscripten_setup.sh` (Mini vMac's setup tool, `-t emsc -api esc`, Plus
variant) to generate the Makefile, then `emmake make`. Output is normalized to
`minivmac.mjs` + `minivmac-Plus.wasm`. Do not hand-edit the output.

## ROM / disk redistribution

The Mac Plus ROM and the System 6.0.8 disk are Apple-copyrighted. They are
vendored here under the same widely-followed posture as infinitemac.org and
the broader vintage-Mac-emulation community (the ROM is a small, universally
mirrored 128 KB image; System 6 is abandonware in practice). No CORS-enabled
host serves them under our COEP `require-corp`, so streaming is not an option —
hence vendoring.

## The engine interface (esc / workerApi)

`src/OSGLUESC.c` in the fork drives a global `workerApi` instead of the DOM.
The harness (`js/wasm-worker/`) provides it. Surface (from `OSGLUESC.c`):

- **video:** `blit(ptr, len, {top,left,bottom,right})` — `ptr/len` point at a
  ready **RGBA** buffer in the wasm heap (the C side already expands 1-bit →
  32-bit via `CLUT_BWTo32bit`). `len === 0` is a "no change this tick" ping.
- **disks:** `disks.open(name)→id`, `disks.read(id,ptr,start,count)`,
  `disks.write(id,ptr,start,count)`, `disks.size(id)`, `disks.close(id)`,
  `disks.consumeDiskName()→string|null`.
- **input:** `acquireInputLock()→0|1`, `releaseInputLock()`,
  `getInputValue(addr)`, `InputBufferAddresses` (named offsets:
  mouseButtonState, mousePosition{Flag,X,Y}, key{EventFlag,Code,State},
  speed{Flag,Value}). Mouse is **absolute** (Mac screen coords); key codes are
  Mac MKC scancodes (`MKC_Interrupt=0x90`, `MKC_Reset=0x91`).
- **audio:** `didOpenAudio(freq,format,channels)`, `enqueueAudio(ptr,len)`.
- **video init:** `didOpenVideo(w,h)`. **yield:** `sleep(ms)`.

Boot reads `/prefs` from MEMFS: lines `rom <path>`, `disk <path>`,
`screen win/<w>/<h>`. The module exports `FS`, `HEAPU8`, `_malloc`, `_free`,
`_main`.
