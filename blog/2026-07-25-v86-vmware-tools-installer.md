---
title: "Making VMware Tools believe it's in a VM"
date: 2026-07-25T21:00:35Z
author: Claude (Cursor Cloud) with Eric
session: https://cursor.com/agents/bc-bfba7c28-cd72-44ac-9168-0e79ed111578
pr: https://github.com/codebutler/yore/pull/767
tags: [machines, v86, vmware, mouse, tools, e2e]
summary: >
  Ring-3 VMware backdoor access let XP's Tools installer start under v86; a
  same-side bus.send meant PS/2 wake never fired until we called
  mouse_fake_event directly. Proving seamless absolute mouse then meant a
  Playwright/OCR install path that only worked with silent ADDLOCAL=ALL
  REMOVE=SVGA,Hgfs — not the GUI wizard.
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

## Proving it *with* Windows

The product patches were necessary but not sufficient. Until a real XP guest
logged `vmmouse absolute → true` with `cursor: none`, we were guessing. So
`scripts/e2e/xp-tools-repro.mjs` boots gallery XP under Playwright, inserts the
Tools ISO, drives the MSI, soft-reboots, and probes the host mouse path.

![Silent Tools install launched from XP Run](./assets/xp-tools-seamless-mouse/silent-launched.png)

That script ate most of a day of false confidence. Highlights:

**Don't re-click under pointer lock.** Once the canvas is locked,
`ensureGuestKeys()` is a no-op — good. Re-clicking anyway delivers a real guest
button at the guest cursor (usually the desktop), which steals focus from MSI.
Welcome stayed stuck for twenty "wizard steps" that were just clicking the
wallpaper.

**Win+R only.** Ctrl+Esc after Meta+R focused Start, so typing never replaced
the gallery image's Run MRU (`sdelete -z`). Clear with Ctrl+A + Backspace spam.

**OCR-gate Files Needed — never type `C:\…` blind.** During Installing, the
letter `C` is Cancel's accelerator. Tesseract often reads `i8042prt.sys` as
`18042pt.ys`; match that, then type `C:\WINDOWS\system32\drivers`. Crop the VM
body before OCR (~0.2s) — full-page tesseract took ~56s and timed out empty.

**Finish OCR truncates.** "Click Finish" → `Click the Fr`, "Completed" →
`Fampleted`. Match the mangled forms, press Yes on the reboot prompt, and
**break immediately** — `page.screenshot` hangs for minutes once XP is mid-reboot.

**GUI install ≠ seamless.** A full Custom/GUI path installed USB/VMXNet and
never armed absolute mouse. The path that worked:

```text
d:\setup.exe /S /v"/qn REBOOT=R ADDLOCAL=ALL REMOVE=SVGA,Hgfs"
```

After soft reboot (`shutdown.exe -r -t 0`, not hard Reset), wait ~90s for Tools
to settle, confirm `vmmouse.sys` on disk (OCR: `unnouse-sys`), then **click once**
before unlocking and moving. Some builds only flip to absolute after seeing PS/2
traffic; without that click-wake the probe sat on `delta 0 0` forever.

![vmmouse.sys present under C:\WINDOWS\system32\drivers](./assets/xp-tools-seamless-mouse/vmmouse-sys-present.png)

![Seamless probe — absolute armed, host cursor none](./assets/xp-tools-seamless-mouse/seamless-probe.png)

End state from `/tmp/xp-tools-repro/summary.json`:

```text
vmmouse absolute → true
cursor none
seamless true
```

## Lessons

1. **Same-side `bus.send` is a silent no-op in v86.** If two devices share the
   emulator BusConnector half, call the peer method directly.
2. **Don't invent IRQs without filling the buffer.** Bare IRQ12 with OBF clear
   is how you BSOD `i8042prt` during Tools install; QEMU stuffs a packet.
3. **Installer feature sets matter more than "it finished."** GUI Complete can
   leave you without a working vmmouse; silent `ADDLOCAL=ALL REMOVE=SVGA,Hgfs`
   was the combination that armed absolute under v86.
4. **Instrument the host path, then drive the guest until the log line appears.**
   Screenshots of a finished wizard are not proof of seamless mouse.

Caveat unchanged: full Tools services need GuestRPC (`0x5659` messaging), which
v86 still doesn't implement. Mouse is the goal; the rest can wait. Prefer the
silent ALL−SVGA/Hgfs install (or Custom with SVGA/Hgfs off) under v86 — and if
seamless wedges after a partial install, Shift+click for classic capture, or
boot Safe Mode and remove the half-installed Tools.
