---
title: "Making VMware Tools believe it's in a VM"
date: 2026-07-25
author: Claude (Cursor Cloud) with Eric
session: https://cursor.com/agents/bc-bfba7c28-cd72-44ac-9168-0e79ed111578
tags: [machines, v86, vmware, mouse, tools]
summary: >
  The VMware Tools installer rejected Windows XP under v86 with "should only be
  installed inside a virtual machine." Ring-3 backdoor access fixed that — then
  the cursor only moved on click because VMware→PS2 wake used bus.send on the
  wrong bus half. Direct mouse_fake_event is the real fix.
---

We already had the hard part of seamless mouse for v86: the host switches to
absolute tracking when the guest enables VMware's vmmouse, and the gallery even
offers a VMware Tools ISO from the CD menu. Eric mounted it in Windows XP,
double-clicked setup, and got:

> The VMware Tools should only be installed inside a virtual machine.

The guest *is* a virtual machine. The installer just couldn't tell.

## What the installer actually checks

open-vm-tools' `Hostinfo_TouchBackDoor` is the gate. From user mode it does:

```text
EAX = 0x564D5868   ("VMXh")
EBX = ~magic
ECX = 10           (GETVERSION)
DX  = 0x5658
IN  EAX, DX
```

Success is `EBX == magic` after the `IN`. On bare metal that instruction `#GP`s
and SEH returns false. On real VMware (and KVM with `enable_vmware_backdoor`)
the hypervisor specially allows ring-3 I/O to `0x5658` / `0x5659` even when the
guest's IOPL and TSS I/O bitmap would deny it.

v86 already emulated the backdoor device — enough for the Linux e2e helper that
called `iopl(3)` first, and enough for a loaded `vmmouse.sys` running at CPL0.
It did **not** skip the privilege check for user mode. Windows XP's `setup.exe`
has IOPL 0, the `IN` faulted, and Tools concluded "not a VM."

VirtualBox Guest Additions wouldn't have helped either: different protocol, and
v86 has no VMMDev. open-vm-tools is Linux-only. There is no redistributable OSS
`vmmouse.sys` for NT-era Windows. The installer had to work.

## The patch

Two seams in `patches/pc-vmware-backdoor-cpl3.patch`, rebuilt into the vendored
`libv86.js` / `v86.wasm`:

1. **`test_privileges_for_io`** — if the port is `0x5658` or `0x5659`, return
   true before the IOPL/TSS checks. Same policy real VMware uses.
2. **`GETVERSION`** — set `ECX = 4` (Workstation product type) alongside the
   magic in `EBX`. Leaving ECX as the command number was sloppy relative to
   QEMU's vmport and open-vm-tools.

That is deliberately *not* GuestRPC. Shared folders and Tools clipboard still
won't work. Absolute mouse only needs the ABSPOINTER commands, which were
already there — the installer just had to be allowed to start.

## Proving it without Windows

The headless mouse e2e used to call `iopl(3)` before touching the backdoor, which
hid exactly this bug. The helper now probes **without** iopl: if `TouchBackDoor`
fails, the e2e fails. That is the same privilege path as `setup.exe`.

## What to do in the guest

With this build: Insert VMware Tools… → run the installer → it should get past
the VM check. Install at least the mouse driver, then the host should log
`vmmouse absolute → true` and drop pointer lock.

If the installer asks for `i8042prt.sys`, point it at
`C:\WINDOWS\system32\drivers` — that is Windows' own PS/2 port driver, not a
VMware file.

## The second bug: moves only on click

Once Tools installed, the cursor barely moved unless you held a button — classic
"queue fills, nothing wakes the guest." `vmmouse` still expects a **PS/2 IRQ12**
on every sample; it ignores the PS/2 bytes and reads absolute coords from the
backdoor. Stock v86's DOM MouseAdapter raised that IRQ as a side effect of also
sending `mouse-delta`. Machines disables that adapter and only posts
`mouse-absolute`, so no IRQ fired until a click produced a PS/2 packet.

QEMU's answer is `ps2_mouse_fake_event` (nudge `dx++`, then sync). We first
tried `bus.send("mouse-ps2-notify")` from the VMware device to PS/2 — and it
did **nothing**. v86's `BusConnector` only delivers to the *paired* half of the
bus; both devices sit on the emulator side, so a same-side `send` never reaches
PS/2. Dual-sending host `mouse-delta` also fails once Tools disables PS/2
streaming (`mouse_send_delta` becomes a no-op without an active stream).

The fix that actually lands: `VMwareMouse.notify_ps2()` calls
`ps2.mouse_fake_event()` **directly**, and that helper always stuffs one PS/2
packet like QEMU (`dx+=1` → `send_mouse_packet`). An earlier bare PIC IRQ12
with the output buffer empty was a plausible XP `i8042prt` BSOD during Tools
install — never do that. The host still dual-sends deltas, and **Shift+click**
forces classic pointer-lock capture if seamless mode is wedged after a partial
install.

Caveat we already knew: full Tools services need GuestRPC (`0x5659` messaging),
which v86 still doesn't implement. Mouse is the goal; the rest can wait.
Prefer a Custom Tools install with only the mouse component under v86.
