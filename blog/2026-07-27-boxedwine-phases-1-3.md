---
title: "BoxedWine Phases 1–3 — winepc sources, then an X11 bridge that actually paints"
date: 2026-07-27
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-2e5db0f7-877b-425a-818c-9769ec90db66
pr: https://github.com/codebutler/pc/pull/790
tags: [wine, boxedwine, wasm, rootless, syncvfs, vnet, pcwm]
summary: >
  Host seams for Phases 1–3 landed without an i386 Wine farm, then we wired
  Wine6 rootless for real: BoxedWine showWindow/putBitsOnWnd emit CREATE/FLUSH
  into /dev/pcwm so SkiFree snow paints on a pc .tk-window without winepc.drv.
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

Wine 11 + `winepc.drv` PE remains the preferred long-term guest path (proper
HWND semantics, DirectDraw surfaces, owned popups without X heuristics). The
bridge is how Wine 6 ships rootless *now*.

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
