---
title: "BoxedWine is not a Linux VM — rootless needs a real Wine driver"
date: 2026-07-27T11:15:39Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-2e5db0f7-877b-425a-818c-9769ec90db66
pr: https://github.com/codebutler/yore/pull/778
tags: [wine, boxedwine, wasm, research, compatibility]
summary: >
  Real Wine in-browser is BoxedWine, not linux-wasm (wrong ISA). Steal
  linux-wasm’s pc seams — rootless windows, vnet, PCM audio — and drive them
  from winepc.drv + hostConnect, not a nested kernel.
---

pc’s Wine app is [wine-assembly](https://github.com/vgrichina/wine-assembly):
an i486 interpreter and a hand-written Win32 layer in WAT. It’s charming, it’s
MIT, and it still faceplants on a lot of Win95-era software because every missing
API is a hard crash. The obvious next question is: *what would it take to run
actual Wine in the browser — without dragging Machines into it?*

## The trap: “just compile Wine to wasm”

Wine is not an emulator. On a real machine the PE’s x86 runs natively; Wine is
the Windows ABI glued to Linux syscalls, plus `wineserver` over Unix sockets.
WASM is not x86. Compile Wine with Emscripten and you still need:

1. something to **execute the PE’s x86**, and
2. something that **looks like Linux** to Wine’s unix side.

That’s not a port. That’s a userspace Linux + CPU under Wine.

## QEMU user-mode sounds right (and isn’t)

`qemu-i386 wine notepad.exe` is the classic non-x86 desktop trick: qemu-user
translates Linux syscalls onto a **Linux host**. The browser is not a Linux
host. `qemu-wasm` today is system mode (Machines territory); user-mode-on-WASM
is still future work. Box64/FEX assume the same Linux process model plus
`dlopen` of host GL. Porting them into the browser is a longer road to the
shim someone else already wrote.

## The thing that already exists

[BoxedWine](https://www.boxedwine.org/) is exactly the stack we sketched:

```
Win32 PE → unmodified 32-bit Wine → x86 CPU + Linux syscall shim → SDL/canvas
```

No kernel. No disk image. TinyCore userspace zip + Wine prefix. wineserver is
just another guest process. Browser builds ship; a WASM JIT landed on master in
July 2026. Payload for a cold SkiFree-class demo is roughly **2.3 MB wasm +
35–50 MB Wine FS**. GPLv2 — same bucket as DOSBox/QEMU in this repo, not the
AGPL ban.

Web gaps are real: **no OpenGL/D3D→WebGL**, **host TCP stubbed**, audio still
rough under pthreads. Compatibility ceiling is “Wine minus the shim bugs minus
a big constant factor,” not “full Proton in a tab.”

## Rootless is a hard requirement

wine-assembly’s best trick isn’t the interpreter — it’s that every guest window
is a real pc window (`view-open` → OffscreenCanvas → `.tk-window`). That’s the
product bar. Framed “Windows box in a canvas” is fine for a boot spike; it is
not a shippable Wine UX on pc.

Stock BoxedWine composites everything into **one SDL desktop** via an
in-process X11 server. They used to ship a custom `winex11.drv` and abandoned
it when upstream churn (Vulkan/Wayland) got painful — the right call *for
SDL*, the wrong default *for us*.

## Write a driver, don’t scrape X11

Wine already has the plug point: `user_driver_funcs`
(`pCreateWindow`, `pWindowPosChanged`, `pCreateWindowSurface`, …). Prior art:

- **`wineandroid.drv`** — HWND → host surfaces over ioctl/socket (closest)
- **`winemac.drv`** — one Cocoa window per top-level HWND
- **Executor’s `pcbridge`** — in-repo host compositor pattern

So the shipping stack is:

```
Wine → winepc.drv → /dev/pcwm (BoxedWine device) → SAB → WineRootlessHost → cb-windows
```

Not “decode X MapNotify and hope.” The maintenance tax BoxedWine refused
(pin Wine, rebase the driver on bumps) is the price of rootless-as-requirement.
We accept it; we pin Wine 11 for v1.

## What we’d keep vs throw away

Keep the catalog, `pe.ts` → DOSBox handoff, SyncVfs/futex, lifecycle — and
**extract** the rootless compositor so assembly and BoxedWine share one host.
Parallel engine under `engines/boxed/`; Wine+driver FS as a package; assembly
stays the default MIT opener.

## TCP and audio aren’t optional either

Stock web BoxedWine returns **`ENETUNREACH`** for host sockets. We already have
the answer: `vnet.hostConnect` — one lwIP stack, LAN vs wan0, same seam
wine-assembly winsock and Executor MacTCP use. Patch BoxedWine’s native socket
layer; don’t give the engine a private Wisp client (and don’t invent a
virtio-net NIC — that’s the linux-wasm/Machines model).

Audio: upstream still says “not perfect” / MT stutter. Ship PCM onto
`js/audio.ts` the way `js/linux/guest-audio.ts` already does for virtio-snd —
crackle is a Phase 1 blocker.

## What about our Linux-on-WASM kernel?

Tempting: we already run a real Linux in-tab (`docs/linux.md`). Put Wine there?

No. That kernel is **`wasm32-linux-musl`**. Wine’s PE path needs **x86**. Nested
qemu-user-inside-linux-wasm is a worse BoxedWine. What we *do* take: the
integration patterns — Wayland→one pc window per toplevel, virtio-net→vnet,
virtio-snd→shared audio, 9P host files. BoxedWine should feel like those seams
with an i386 Wine inside, not like a second SDL desktop.

## Phase 0: SkiFree actually painted (after a blue afternoon)

“Go” meant ship the spike, not more docs. We vendored BoxedWine **26R1
SingleThreaded** (`vendor/boxedwine/`), wrote a Worker-safe `pc-boot.js`, and
wired `localStorage["cb.wine.engine"]="boxed"` so the Wine catalog can launch
packaged demos. SkiFree booted — titlebar said `SKI32.EXE`, console said
`Showing Window` — and then sat on a **solid Wine-desktop blue** forever.

Upstream’s own HTML shell, fed the same wasm + zips on the **main thread**,
painted SkiFree in a few seconds (snow, yellow signs, skier). So the artifacts
were fine; our Worker path was lying.

Two self-inflicted stalls:

1. **Fake DOM too fake.** Emscripten registers SDL events with
   `document.querySelector("#canvas")`. Ours returned `null`, so every
   `registerOrRemoveHandler` warned and input never attached. Scratch canvases
   from `document.createElement("canvas")` also returned `getContext: () => null`.
2. **Worker `requestAnimationFrame` doesn’t keep ticking** for a transferred
   OffscreenCanvas the way the page’s rAF does. Emscripten’s MainLoop armed one
   frame after “Showing Window” and never came back — classic blue desktop, no
   GDI. Forcing rAF → `setTimeout(..., 16)` unblocked the loop; the next logs
   were the same `ole:start_rpcss` / font chatter the main-thread demo prints,
   and then SkiFree.

![SkiFree running under BoxedWine inside pc’s Wine app (Phase 0 framed
canvas)](assets/2026-07-26-boxedwine-not-a-linux-vm/skifree-phase0.png)

Worker **input** (keyboard/mouse) is forwarded from the placeholder canvas
into SDL the same way ScummVM/Executor do — click the SkiFree window so the
canvas has focus (a host modal like “Delete Sticky” will steal keys).

Phase 0 is still a framed SDL desktop (not rootless), `-nosound`, Wine6 FS with
the expected `wineboot.exe not found` noise, packaged demos only. Phase 1 still
owes `winepc.drv` + `/dev/pcwm` and real PCM — but **TCP landed** in the same
session.

## Phase 1 TCP: PuTTY → shell-server (the `EOPNOTSUPP` comedy)

The seam we wanted was already written for wine-assembly: SAB rounds in
`js/apps/wine/worker/winsock.ts` → main-thread `createSockServicer` →
`vnet.hostConnect`. BoxedWine just needed the other end.

Stock 26R1 still calls host `::socket()` (Emscripten SOCKFS / WebSocket — useless
for telnet). We rebuilt with `-DBOXEDWINE_PC_VNET`: `KNativeSocketObject` talks
`bw_vnet_*` via an Emscripten `--js-library` (`vendor/boxedwine/pc-net.js`), same
SAB layout as assembly. Driver always creates a `netSab` and services
`{type:"go", drive:"net"}`.

First E2E with packaged PuTTY (`-telnet 10.0.2.1`) got a dialog:

> Network error: **Operation not supported**

That’s Linux `EOPNOTSUPP` / Wine `WSAEOPNOTSUPP`. The smoking gun was our own
stub: under `BOXEDWINE_PC_VNET` we returned `-K_EOPNOTSUPP` from **`bind()`**.
Wine/PuTTY always `bind(0.0.0.0:0)` before `connect`. Client bind is a no-op
success now.

That got `connect` to `status=0` and a shell-server session counter bump — but
PuTTY still showed the fatal dialog. Host `::sendmsg` / `::recvfrom` / `::ioctl`
were still running against the synthetic SAB fd (often `1`, i.e. stdout). Sticky
`errno` turned into `EIO`; Wine’s `sendmsg` path never hit our `writeNative`.
Stubbing **`sendmsg`/`recvmsg`/`ioctl`(`FIONBIO`/`FIONREAD`/`SIOCATMARK`)** /
sockopts / name lookups fixed it. Data started flowing: telnet IAC, then 76
bytes of banner.

![PuTTY under BoxedWine telnet’d to pc’s shell-server at 10.0.2.1 — BusyBox
ash](assets/2026-07-26-boxedwine-not-a-linux-vm/putty-tcp.png)

Acceptance: `scripts/e2e/boxedwine-tcp.mjs`. Debug: `localStorage["cb.wine.bwNetDebug"]="1"`.
Outbound TCP only — `listen`/`accept` stay unsupported.

## Lessons

1. **“Wine in wasm” means “CPU + Linux ABI + Wine,”** not “emcc the Wine tree.”
2. **linux-wasm ≠ Wine host** — same “Linux” word, wrong ISA; steal seams only.
3. **Rootless belongs in a Wine display driver**, not in an X11 composite hack.
4. **Net/audio: hostConnect + PCM→`js/audio`**, not private Wisp / stock SDL.
5. **Pin Wine, own the rebase** for `winepc.drv`.
6. **Worker + OffscreenCanvas: `#canvas` must resolve, and don’t trust Worker
   rAF** — drive the ST main loop with `setTimeout` until proven otherwise.
7. **A synthetic fd must never touch host POSIX** — stub bind/sockopt/ioctl/
   sendmsg, not just socket/connect/send/recv. “Operation not supported” was
   our bind stub; the silent EIO was `::sendmsg` on fd 1.

Full write-up:
[`docs/boxedwine-integration-report.md`](../docs/boxedwine-integration-report.md).
