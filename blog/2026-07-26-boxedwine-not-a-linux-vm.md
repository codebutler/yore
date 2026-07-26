---
title: "BoxedWine is not a Linux VM — and rootless isn’t free"
date: 2026-07-26
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-2e5db0f7-877b-425a-818c-9769ec90db66
tags: [wine, boxedwine, wasm, research, compatibility]
summary: >
  We asked what it would take to run real Wine in wasm without a full OS.
  The answer already has a name — BoxedWine — but rootless pc windows are a
  display bridge project, not a checkbox.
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

## Rootless is the interesting part

wine-assembly’s best trick isn’t the interpreter — it’s that every guest window
is a real pc window (`view-open` → OffscreenCanvas → `.tk-window`), with
`native` / `managed` chrome. That’s the desktop illusion.

Stock BoxedWine does the opposite: Wine talks to an **in-process X11 server**,
and everything composites into **one SDL “emulated desktop.”** Wine is
rootless-by-nature on Linux; BoxedWine chose a virtual screen (and Wine-drawn
decorations) because that’s what SDL/web give you for free.

So yes — we *can* get rootless. It isn’t a flag. It’s a display bridge:

- Phase A: framed “Windows box” (DOSBox-shaped) — ship compatibility first.
- Phase B: publish X11 windows the way Executor publishes Mac windows
  (`rootless-window.ts` + a seqlock table), and let pc mount one `cb-window`
  per HWND.

A custom `winepc.drv` would be prettier and would put us back on the treadmill
BoxedWine left when upstream `winex11` started churning for Vulkan/Wayland.
Forking the X11 composite path is the boring, correct Phase B.

## What we’d keep vs throw away

Keep the catalog, `pe.ts` → DOSBox handoff, SyncVfs/futex, app lifecycle.
Do **not** ram BoxedWine through `wine-worker-shell.ts`’s hwnd protocol — that
contract *is* wine-assembly. Parallel driver under `engines/boxed/`, Wine FS as
a disc/files package, assembly stays the default MIT opener.

## Lessons

1. **“Wine in wasm” means “CPU + Linux ABI + Wine,”** not “emcc the Wine tree.”
2. **User-mode emulators need a host OS ABI.** QEMU-user without Linux is a
   science project; BoxedWine *is* that science project, finished enough to demo.
3. **Rootless is a WM problem.** Compatibility engines tend to give you a
   framebuffer; pc wants HWND→window. Executor already paid that tax for Mac —
   copy the pattern, not the wine-assembly messages.
4. **Dual-engine beats rewrite.** Keep the light path; add the heavy one where
   HLE runs out of road.

Full write-up with phases, payload numbers, and the decision ask:
[`docs/boxedwine-integration-report.md`](../docs/boxedwine-integration-report.md).
