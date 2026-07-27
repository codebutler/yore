# winepc.drv — Wine user driver for pc rootless windows

Shipping rootless (one pc `.tk-window` per top-level HWND) uses this Wine
**user/graphics driver** talking to BoxedWine’s `/dev/pcwm` char device.

Host codec: `js/apps/wine/winepc-abi.ts`. Host compositor:
`js/apps/wine/rootless-host.ts`. Emulator device: `patches/pcwm-26R1.patch` +
`devs/devpcwm.cpp` (frame reassembly) + `pc-wm.js`.

The committed root FS (`vendor/boxedwine/boxedwine.zip`, Git LFS) is Wine 11.0
built by `build-fs.sh` with this driver and `Graphics=pc`. There is no X11→PCWM
bridge.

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

## Build (`build-fs.sh`)

On amd64 Ubuntu with multilib:

```bash
sudo apt-get install -y gcc-multilib g++-multilib mingw-w64-i686-dev \
  flex bison libx11-dev:i386 libfreetype-dev:i386 libxext-dev:i386 \
  libxi-dev:i386 libxcursor-dev:i386 libxrandr-dev:i386 \
  libxcomposite-dev:i386 libxinerama-dev:i386 libgl-dev:i386 zip
bash vendor/boxedwine/winepc/build-fs.sh
cp /tmp/winepc-fs-build/Wine-11.0-winepc.zip vendor/boxedwine/boxedwine.zip
git add vendor/boxedwine/boxedwine.zip   # Git LFS — do not force a normal blob
```

The script: clones Wine 11.0, injects `dlls/winepc.drv`, configures i386 with
`PKG_CONFIG_LIBDIR=/usr/lib/i386-linux-gnu/pkgconfig`, installs into a TinyCore
base zip, host-`wineboot`s a prefix, writes BoxedWine-shaped dosdevices
(`c(_colon_).link` / `z(_colon_).link`), sets `Graphics=pc`, disables
update-timestamp churn, and writes `Wine-$VERSION-winepc.zip` (gitignored
build name).

E2E: `node scripts/e2e/boxedwine-rootless.mjs http://127.0.0.1:8000`

## Gotchas

1. **Dosdevices encoding** — `c(_colon_).link` plain files, not zip symlinks `c:`.
2. **`zip -y`** — without it, `z: → /` follows into the host FS.
3. **`.update-timestamp=disable`** — zip FS mtimes retrigger wineboot otherwise.
4. **Page-split writes** — `devs/devpcwm.cpp` reassembles PCWM frames.
5. **Ready signal** — first `/dev/pcwm` write marks the guest ready.
6. **GitHub 100 MB limit** — `boxedwine.zip` must stay on Git LFS.

## ABI contract

Guest writes length-prefixed `PCWM` frames (magic `0x4d574350`) on
`/dev/pcwm`; host replies with `INPUT` / `CHROME` / `CLIPBOARD`. See
`docs/boxedwine-integration-report.md` §4.4–4.5 and `winepc-abi.test.ts`.

## Acceptance

SkiFree appears as a pc window via `Graphics=pc` with real winepc FLUSH pixels.
Framed SDL canvas is not the product window model.
