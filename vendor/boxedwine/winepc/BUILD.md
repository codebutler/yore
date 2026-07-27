# winepc.drv — Wine user driver for pc rootless windows

Shipping rootless (one pc `.tk-window` per top-level HWND) needs a real Wine
**user/graphics driver** that talks to BoxedWine’s `/dev/pcwm` char device.
Host codec: `js/apps/wine/winepc-abi.ts`. Host compositor:
`js/apps/wine/rootless-host.ts`. Emulator device: `patches/pcwm-26R1.patch` +
`pc-wm.js`.

This directory holds the **guest** half (`dlls/winepc.drv/`). CI cannot produce
a PE/ELF (needs an i386 Wine build tree). Until a FS zip that includes
`winepc.drv` is published, BoxedWine stays on the **framed SDL** path;
`/dev/pcwm` SAB wiring is live and idle.

## Sources (drop into Wine)

| File | Role |
|------|------|
| `init.c` | `DllMain`, `__wine_set_user_driver`, display devices |
| `window.c` | CREATE/DESTROY/POS/TITLE/CURSOR/FULLSCREEN/SysCommand |
| `surface.c` | `window_surface` → SURFACE_FLUSH (BGRA copy-out) |
| `pcwm_io.c` | PE → unixlib frame writers |
| `pcwm_codec.h` | Byte-compatible with `winepc-abi.ts` |
| `unix_pcwm.c` + `unixlib.h` | `winepc.so` — open/read/write `/dev/pcwm` |
| `Makefile.in` / `winepc.drv.spec` | Wine build glue |

Hook surface matches integration report §4.4 GDI MVP. Deferred: OpenGL/Vulkan,
layered windows (v1.1), exclusive DirectDraw (host maximizes one pc window —
`FULLSCREEN` opcode).

## Target layout (inside the Wine FS zip)

```
opt/wine-…/lib/wine/i386-windows/winepc.drv   # PE driver
opt/wine-…/lib/wine/i386-unix/winepc.so       # unixlib (opens /dev/pcwm)
```

Registry (prefix `HKEY_CURRENT_USER\Software\Wine\Drivers`):

```
Graphics = pc
```

Or build-time: omit winex11 from the FS and set the null/default driver to `pc`.

## Build (Debian 11 i386 / BoxedWine `tools/buildWine`)

1. Pin Wine **11.0** (or the tag matching the FS zip you ship).
2. Copy `dlls/winepc.drv/` into the Wine source tree.
3. Add `winepc` to the DLL list / enable in configure as needed.
4. Configure Wine with the usual BoxedWine `buildAll.sh` flags.
5. Install into the TinyCore FS; run `wineboot` once offline if needed.
6. Publish as a pc `ensurePackage` / disc package (do not commit multi‑MB zips
   to git unless mirroring the existing Wine6 spike).

## ABI contract

Guest writes length-prefixed `PCWM` frames (magic `0x4d574350`) on
`/dev/pcwm`; host replies with `INPUT` / `CHROME` / `CLIPBOARD`. See
`docs/boxedwine-integration-report.md` §4.4–4.5 and the bun tests in
`winepc-abi.test.ts`.

Opcodes (guest→host): CREATE…QUIT (1–7), ICON (8), CLIPBOARD_SET (9),
FULLSCREEN (13). Host→guest: INPUT (10), CHROME (11), CLIPBOARD (12).

## Acceptance

Notepad + Solitaire each appear as separate pc windows (`native` or `managed`
via `cb.wine.decorations`); framed SDL canvas is not the product window model.
After winepc is default, optionally strip BoxedWine’s unused X11 server
(Phase 3).
