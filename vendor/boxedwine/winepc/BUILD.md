# winepc.drv — Wine user driver for pc rootless windows

Shipping rootless (one pc `.tk-window` per top-level HWND) needs a real Wine
**user/graphics driver** that talks to BoxedWine’s `/dev/pcwm` char device.
Host codec: `js/apps/wine/winepc-abi.ts`. Host compositor:
`js/apps/wine/rootless-host.ts`. Emulator device: `patches/pcwm-26R1.patch` +
`pcwm-emit/devpcwm.cpp` (frame reassembly) + `pc-wm.js`.

This directory holds the **guest** half (`dlls/winepc.drv/`). Build the PE +
unixlib with `bash vendor/boxedwine/winepc/build-fs.sh` (needs gcc-multilib +
mingw-w64 i686 + i386 X11/freetype deps — installable on amd64 Ubuntu with
multilib). Until a Wine11 FS zip is published via `ensurePackage` / R2, the
default engine uses Wine6 + the X11→PCWM emulator bridge. Local override:

```js
localStorage["cb.wine.boxedRootZip"] = "Wine-11.0-winepc.zip";
```

## Sources (drop into Wine)

| File | Role |
|------|------|
| `dllmain.c` | PE `DllMain` → unixlib `init` |
| `init.c` (unix) | `__wine_set_user_driver`, display devices |
| `window.c` (unix) | CREATE/DESTROY/POS/TITLE/CURSOR/FULLSCREEN/SysCommand |
| `surface.c` (unix) | `window_surface` → SURFACE_FLUSH (BGRA copy-out) |
| `pcwm_io.c` (unix) | PCWM frame writers (tiled ≤ ~480KB for SAB) |
| `pcwm_codec.h` | Byte-compatible with `winepc-abi.ts` |
| `unix_pcwm.c` + `unixlib.h` | `winepc.so` — `/dev/pcwm` + unixlib entries |
| `winepc.h` | Shared unix-side declarations |
| `Makefile.in` / `winepc.drv.spec` | Wine 11 build glue (`UNIX_LIBS=-lwin32u`) |

Hook surface matches integration report §4.4 GDI MVP. Deferred: OpenGL/Vulkan,
layered windows (v1.1), exclusive DirectDraw (host maximizes one pc window —
`FULLSCREEN` opcode).

## Target layout (inside the Wine FS zip)

```
opt/wine/lib/wine/i386-windows/winepc.drv   # PE driver
opt/wine/lib/wine/i386-unix/winepc.so       # unixlib (opens /dev/pcwm)
home/username/.wine/dosdevices/c(_colon_).link  # contents: ../drive_c
home/username/.wine/dosdevices/z(_colon_).link  # contents: /
home/username/.wine/.update-timestamp           # "disable\n" (skip wineboot)
```

Registry (`HKEY_CURRENT_USER\Software\Wine\Drivers`):

```
Graphics = pc
```

## Build (`build-fs.sh`)

On amd64 Ubuntu with multilib:

```bash
sudo apt-get install -y gcc-multilib g++-multilib mingw-w64-i686-dev \
  flex bison libx11-dev:i386 libfreetype-dev:i386 libxext-dev:i386 \
  libxi-dev:i386 libxcursor-dev:i386 libxrandr-dev:i386 \
  libxcomposite-dev:i386 libxinerama-dev:i386 libgl-dev:i386 zip
bash vendor/boxedwine/winepc/build-fs.sh
```

The script: clones Wine 11.0, injects `dlls/winepc.drv`, configures i386 with
`PKG_CONFIG_LIBDIR=/usr/lib/i386-linux-gnu/pkgconfig`, installs into a TinyCore
base zip, host-`wineboot`s a prefix, writes BoxedWine-shaped dosdevices, sets
`Graphics=pc`, disables update-timestamp churn, and copies
`Wine-11.0-winepc.zip` next to `vendor/boxedwine/` (**gitignored** — do not
commit; publish via `ensurePackage` / R2).

E2E: `node scripts/e2e/boxedwine-wine11-winepc.mjs http://127.0.0.1:8000`

## Gotchas (learned the hard way)

1. **Dosdevices encoding** — BoxedWine wants `c(_colon_).link` plain files, not
   zip symlinks named `c:`.
2. **`zip -y`** — without it, `z: → /` follows into the host FS.
3. **`.update-timestamp=disable`** — zip FS mtimes retrigger wineboot otherwise.
4. **Page-split writes** — guest `write()` to `/dev/pcwm` is split on ~4KB RAM
   pages; `devpcwm.cpp` reassembles PCWM frames before the SAB bridge.
5. **Ready signal** — winepc never logs SDL "Showing Window"; first `/dev/pcwm`
   write marks the guest ready (`boxed-worker.ts`).

## ABI contract

Guest writes length-prefixed `PCWM` frames (magic `0x4d574350`) on
`/dev/pcwm`; host replies with `INPUT` / `CHROME` / `CLIPBOARD`. See
`docs/boxedwine-integration-report.md` §4.4–4.5 and the bun tests in
`winepc-abi.test.ts`.

Opcodes (guest→host): CREATE…QUIT (1–7), ICON (8), CLIPBOARD_SET (9),
FULLSCREEN (13). Host→guest: INPUT (10), CHROME (11), CLIPBOARD (12).

## Acceptance

SkiFree (and Notepad / Solitaire) appear as pc windows via `Graphics=pc` with
real `winepc.drv` FLUSH pixels — not the X11 bridge. Framed SDL canvas is not
the product window model. After winepc is the published default, optionally
strip BoxedWine’s unused X11 server (Phase 3).
