---
title: "BoxedWine is not a Linux VM — rootless needs a real Wine driver"
date: 2026-07-26
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-2e5db0f7-877b-425a-818c-9769ec90db66
pr: https://github.com/codebutler/pc/pull/778
tags: [wine, boxedwine, wasm, research, compatibility]
summary: >
  Real Wine in-browser without a full OS is BoxedWine. Hard requirements:
  rootless via winepc.drv, TCP on vnet.hostConnect, and a real PCM audio
  bridge — not their stock SDL desktop / ENETUNREACH / stuttery WebAudio.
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
layer; don’t give the engine a private Wisp client.

Audio: upstream still says “not perfect” / MT stutter. Ship the Executor /
ScummVM pattern — PCM out of the Worker onto `js/audio.ts` — and treat crackle
as a Phase 1 blocker, not a footnote.

## Lessons

1. **“Wine in wasm” means “CPU + Linux ABI + Wine,”** not “emcc the Wine tree.”
2. **User-mode emulators need a host OS ABI.** BoxedWine already is that shim.
3. **Rootless belongs in a Wine display driver**, not in an X11 composite hack.
4. **Net and audio re-use pc seams** (`hostConnect`, PCM→master gain) — don’t
   inherit the emulator’s browser stubs.
5. **Pin Wine, own the rebase** for `winepc.drv`.

Full write-up (rev 3):
[`docs/boxedwine-integration-report.md`](../docs/boxedwine-integration-report.md).
