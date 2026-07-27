# Appearance resource packs

Upstream Executor's `--appearance mac|windows` overlays WDEF/CDEF/etc.
resources from these packs into the fake System file at boot
(`src/appearance.cpp`). They ship in upstream's skel System Folder but are
**not** in the cmrc-embedded extract set (`System` / `Browser` / `Printer` /
`godata.sav`), so the wasm port seeds them into each instance's IDBFS
System Folder from here (see `executor-worker.ts`).

| File | Role |
|---|---|
| `mac.rsrc` | Empty data fork (AppleDouble pair) |
| `mac.rsrc.ad` | Resource fork → written as `%mac.rsrc` |
| `windows.rsrc` | Empty data fork |
| `windows.rsrc.ad` | Resource fork → written as `%windows.rsrc` (Jim's CDEFs + Infinity Windoid) |

Source: `packages/skel/volume/System Folder/{,%}{mac,windows}.rsrc` at the
pinned Executor revision in `../SOURCE.md`. Re-copy if upstream refreshes
the packs.
