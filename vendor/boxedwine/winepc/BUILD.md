# winepc.drv — Wine user driver for pc rootless windows

Shipping rootless (one pc `.tk-window` per top-level HWND) needs a real Wine
**user/graphics driver** that talks to BoxedWine’s `/dev/pcwm` char device.
Host codec: `js/apps/wine/winepc-abi.ts`. Host compositor:
`js/apps/wine/rootless-host.ts`. Emulator device: `patches/pcwm-26R1.patch` +
`pc-wm.js`.

This directory holds the **guest** half. We cannot produce a PE/ELF here in CI
(needs an i386 Wine build tree). Until a FS zip that includes `winepc.drv` is
published, BoxedWine stays on the **framed SDL** path; `/dev/pcwm` SAB wiring
is live and idle.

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
2. Drop `dlls/winepc.drv/` from this tree into the Wine source (see
   `dlls/winepc.drv/` skeleton).
3. Configure Wine with the usual BoxedWine `buildAll.sh` flags; ensure
   `winepc` is in the DLL list.
4. Install into the TinyCore FS; run `wineboot` once offline if needed.
5. Publish as a pc `ensurePackage` / disc package (do not commit multi‑MB zips
   to git unless mirroring the existing Wine6 spike).

## ABI contract

Guest writes length-prefixed `PCWM` frames (magic `0x4d574350`) on
`/dev/pcwm`; host replies with `INPUT` / `CHROME`. See
`docs/boxedwine-integration-report.md` §4.4–4.5 and the bun tests in
`winepc-abi.test.ts`.

## Acceptance

Notepad + Solitaire each appear as separate pc windows (`native` or `managed`
via `cb.wine.decorations`); framed SDL canvas is not the product window model.
