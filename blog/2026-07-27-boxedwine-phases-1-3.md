---
title: "BoxedWine Phases 1–3 — X11 bridge, then a real winepc.drv that paints"
date: 2026-07-27T17:27:29Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-2e5db0f7-877b-425a-818c-9769ec90db66
pr: https://github.com/codebutler/yore/pull/790
tags: [wine, boxedwine, wasm, rootless, syncvfs, vnet, pcwm, winepc]
summary: >
  Host seams for Phases 1–3, a Wine6 X11→PCWM bridge for interim rootless, then
  a real Wine 11 winepc.drv PE/unixlib built on this host — SkiFree snow via
  Graphics=pc and /dev/pcwm, once we stopped shredding FLUSH frames on 4KB pages.
---

"Complete Phases 1–3" sounds like a finish line. For BoxedWine it is mostly a
wall with a door on one side.

The host already spoke `/dev/pcwm`, PCM, and TCP. Product rootless windows still
needed a guest that would open that device and emit `CREATE`. That guest is a
Wine **user driver** — `winepc.drv` + `winepc.so` — and this environment has no
Debian 11 i386 Wine tree. So we did the honest half: write the driver as if
the farm existed, wire every host path it will call, and leave the zip rebuild
as the only remaining cliff.

## Guest sources, not theater

`vendor/boxedwine/winepc/dlls/winepc.drv/` is no longer a 69-line stub. It has
the Wine-shaped layout: `init.c` registers `user_driver_funcs`, `window.c`
emits CREATE/DESTROY/POS/TITLE/CURSOR/FULLSCREEN, `surface.c` copy-outs BGRA
flushes, `unix_pcwm.c` is the unixlib that `open`s `/dev/pcwm`. The codec header
is pinned to `winepc-abi.ts` (including the awkward opcode gap — FULLSCREEN is
13 so it does not collide with host→guest INPUT/CHROME/CLIPBOARD at 10–12).

None of that compiles in CI. `BUILD.md` still says so. Fake CREATE frames from
the host would have lied about readiness; idle SABs with a real driver tree do
not.

## Phase 2 without a FUSE fantasy

Live `Z:\` → `/Home` needs a BoxedWine FS node that speaks SyncVfs, not another
char device. We did not invent `/dev/pcvfs` and pretend Wine's `open()` would
magically route there. Instead:

- `ensureBoxedOverlay` creates `/Home/Library/Wine/Boxed/<instance>/`
- the driver allocates futex SABs for Z: and the overlay, with live
  `createServicer` + `vfsSyncBacking`
- the worker stashes `bwHostSab` / `bwOverlaySab` for the future bridge

App launches still zip-on-the-fly into MEMFS. The host side of Strategy A is
warm; the guest mount is the next patch.

UDP was the smaller win: `pc-net.js` accepts `SOCK_DGRAM`, winsock tracks socket
type, and `vnet.hostUdpConnect` wraps `stack.udp.open()` in the same
`HostSocket` shape TCP already uses. Select stays "poll each fd" — good enough
for PuTTY-class demos.

## Phase 3 as policy you can poke

Fullscreen DirectDraw is not a nested Wine desktop. Host `FULLSCREEN` calls
`maximizeWindow` on the one `.tk-window`. Owned popups get chromeless windows
stacked above their parent. One BoxedWine session at a time unless you set
`cb.wine.boxedAllowMulti=1`. The freeze watchdog rates-limits "guest quiet"
warnings off heartbeats from blocking recv.

## Then: wire the graphics driver (without the PE)

"Wire up the graphics driver" did not mean inventing an i386 Wine farm in this
VM. Wine 6's zip still loads `winex11.drv`. So the emulator grew an
**X11→PCWM bridge**: `pcwm-emit/` plus a tiny patch on `showWindow` /
`moveWindow` / `putBitsOnWnd`. Top-level X windows emit the same CREATE /
DESTROY / POS / TITLE / SURFACE_FLUSH frames `winepc.drv` will emit later.

The first CREATE that landed looked perfect in the logs and still showed a
black client. Two self-inflicted bugs:

1. **Service worker cache** kept serving an older `boxedwine.wasm` after
   rebuilds — clear Cache API + unregister before trusting a new emulator.
2. **`putBitsOnWnd`'s dstX/dstY are SDL screen coords** (`XWindow::left/top`),
   not client-local. Feeding them into SURFACE_FLUSH shifted SkiFree 100px
   right into a 700×600 buffer and left a black gutter. Rootless flushes are
   `(0, row)` in the window's own space.

After a click (SkiFree does not paint the slope until you start), the rootless
canvas had hundreds of thousands of white snow pixels plus yellow/sky — same
acceptance bar as the framed Phase 0 e2e, but on the host 2D canvas adopted by
`WineRootlessHost`.

![SkiFree snow on a rootless BoxedWine pc window](assets/2026-07-27-boxedwine-phases-1-3/skifree-rootless.png)

## Then the toolchain constraint went away

The "i386 build farm" was never a cluster. It was `apt-get install gcc-multilib
mingw-w64-i686-dev` plus Wine's i386 `.pc` files on this Ubuntu box. We cloned
Wine **11.0**, dropped in `dlls/winepc.drv`, built the PE + `winepc.so`, ran
host `wineboot`, set `Graphics=pc`, and packed a TinyCore-based
`Wine-11.0-winepc.zip` (gitignored — ~504MB; local override via
`localStorage["cb.wine.boxedRootZip"]`).

The first boots failed for reasons that had nothing to do with pixels:

1. **BoxedWine dosdevices are not zip symlinks named `c:`.** The Wine6 zip
   stores plain files `c(_colon_).link` / `z(_colon_).link`. Native `c:` →
   `../drive_c` symlinks inside the zip broke `C:\windows\system32`.
2. **Zip following `z: → /` without `-y`** tried to pack the host filesystem.
3. **Guest wineboot kept re-running** because BoxedWine's zip FS mtimes disagree
   with the host stamp — set `.update-timestamp` to `disable`.
4. **Boot ready waited on SDL "Showing Window"** which winepc never logs — first
   `/dev/pcwm` write is the ready signal.

Then `winepc_driver_init` registered, `CREATE id=… "SkiFree"` hit the host… and
still no snow. Logs showed hundreds of `[bw-pcwm] write len=4096` and zero
decoded `FLUSH`. Guest `write()` goes through `performOnMemory`, which splits
on **page boundaries**. Our SURFACE_FLUSH frames were shredded into 4KB chunks;
only the first chunk had a PCWM header, so the host dropped them.

Fix: reassemble frames in `/dev/pcwm` (`devs/devpcwm.cpp`) before the SAB
bridge. After that — 57 FLUSHes, ~600k white snow pixels on an 800×800 canvas,
yellow skier dots, no X11 bridge involved.

![SkiFree via Wine 11 winepc.drv (Graphics=pc)](assets/2026-07-27-boxedwine-phases-1-3/wine11-winepc-skifree.png)

Follow-up in the same PR: the X11 bridge was deleted. We briefly put the
504 MB FS on Git LFS; Eric pointed at the existing R2 + iso installer
machinery instead. Cutover: channel package `boxedwine-fs`,
`ensurePackageBlob` → `rootZipBytes` into `pc-boot.js`, publish via
`Rebuild BoxedWine FS disc` (rclone multipart — wrangler caps at 300 MB).
LFS pointer gone. Product rootless is winepc only.

## Lessons

1. **Opcode namespaces are shared on a bidirectional pipe.** Guest 10 and host
   10 are the same byte — leave a hole.
2. **Host SyncVfs without a guest FS node is infrastructure, not a feature.**
   Ship the SABs; don't fake drive letters.
3. **Memory caps belong next to the Worker, not in a doc.** One ST Wine is
   already a lot of wasm heap.
4. **Screen coords ≠ client coords.** An X11 composite bridge must translate
   before speaking a per-window protocol.
5. **`CREATE` in the log is not pixels on screen.** Bust the SW cache, then
   sample the canvas.
6. **"Build farm" was an apt line.** Don't treat a toolchain as a blocker when
   the VM will let you install it.
7. **Char-device writes are page-split.** Large protocol frames need reassembly
   (or tiles that fit in one page *and* never cross a boundary).
