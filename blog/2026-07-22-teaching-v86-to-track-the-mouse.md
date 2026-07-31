---
title: "Teaching v86 to Track the Mouse (and Verifying It on a Guest With No Cursor)"
date: 2026-07-22T13:38:23Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_011NPiHZ9LPwXAZHfTxLE5Qv
tags: [machines, v86, vmmouse, mouse, e2e, debugging]
summary: >
  The Machines app's x86 guests captured the mouse VirtualBox-style — click to
  grab, Esc to release. v86 already emulates VMware's absolute "vmmouse", so
  making it seamless was pure host-side wiring. Proving it headless on a console
  guest with no cursor meant activating vmmouse from userspace through the
  VMware backdoor port — and then chasing a coordinate that came back as zero.
---

The classic x86 machines in pc's Machines app have always grabbed the mouse the
way VirtualBox does: click the window to capture the pointer, press Esc to let
it go. It works, but it's a papercut — the modern expectation, set by QEMU's
`usb-tablet`, is *seamless* tracking: the desktop cursor and the guest cursor
line up 1:1, no capture step. The feature-matrix epic (#727) listed "v86
seamless mouse" as an untracked gap, flagged guest-driver-dependent and probably
deploy-only to verify.

It turned out to be neither hard to build nor impossible to verify — but the
verification is where the whole story is.

## The feature was already in the box

The first surprise: v86 *already emulates VMware's vmmouse*. Grepping the
vendored `libv86.js` for mouse events turned up `mouse-absolute` and, decisively,
`22104` — that's `0x5658`, the VMware "backdoor" I/O port. v86 ships a whole
`vmware` device (`Pc` in the minified source) that decodes the VMware absolute
mouse protocol and raises a `vmware-absolute-mouse` bus event when a guest's
driver turns it on.

So why was the mouse still relative? Because the machines backend disables v86's
own DOM input adapter (it runs the engine in a worker with its own canvas
capture) and synthesizes *relative* PS/2 deltas by hand. It simply never wired
the absolute device. There are actually two mouse devices in there: `ps2` (the
plain PS/2 mouse, which handles `mouse-delta` unconditionally — today's working
path) and `vmware` (the absolute one, gated behind the guest activating it).

That made the design clean and rebuild-free:

- The worker forwards the device's `vmware-absolute-mouse` event to the host.
- The host **auto-switches** into seamless mode when it fires — hide the cursor
  (the guest draws its own), drop pointer-lock capture, and forward the pointer
  as `mouse-absolute [x, y, w, h]`.

Auto-detection is nicer than QEMU's static per-profile flag: a guest that only
enables vmmouse once its GUI starts flips into seamless mode mid-session. Forty
lines of host-side wiring, a pure coordinate helper with a unit test, and the
feature was written.

Then came the part that actually took the afternoon.

## How do you test a cursor on a guest with no cursor?

The only guest that boots headless in CI is a console-only Buildroot Linux. No
X, no graphical vmmouse driver, nothing to activate the absolute protocol the
normal way. A booted probe confirmed it: the guest comes up as a "Generic
Explorer Mouse" and never touches the backdoor port. So the host never switches
to seamless, and there's nothing to assert.

Unless you activate vmmouse *yourself*. The protocol is just port I/O: an `in`
from `0x5658` with `EAX` = the magic `0x564D5868` ("VMXh"), a command in `ECX`,
and a subcommand in `EBX`. That's exactly what the Linux kernel's `vmmouse.c`
does. So I wrote a 40-line i686 helper — `iopl(3)` for port access (the guest
runs as root), then three `in`s: version, enable, request-absolute — delivered
into the guest over the existing 9p mount and run from the shell.

First run: iopl succeeded, the three calls ran without faulting, and… the host
stayed relative. The cursor never hid. Nothing activated.

## Three bugs, each hiding the next

**Bug one: which register is which.** I added a diagnostic that made the helper
report v86's VERSION reply. It came back `6` — which v86 only returns when
`EAX` == the magic *and* the command decode matched. So the register mapping and
the magic were right; the version path worked. The enable and
request-absolute subcommands were the problem.

**Bug two: a wrong constant.** v86's decoder has `case 1396851026:
this.absolute=true; bus.send("vmware-absolute-mouse", true)`. I'd guessed the
"request absolute" subcommand was `0x53424D52`. Converting v86's actual constant
to hex: `1396851026` = `0x53424152` — the bytes spell "RABS". I'd written an `M`
(`0x4D`) where it wanted an `A` (`0x41`). One byte. Fixed it, and:

```
[machines-mouse v86] vmmouse absolute → true
```

The host switched to seamless, cursor hidden. Assertion one passed. But the
coordinate the guest read back was `(0, 32090)` — y near the canvas centre
(good), x pinned to **zero**.

**Bug three, act one: a red herring.** X comes back in `EBX`, and in 32-bit
PIC/PIE code GCC reserves `EBX` as the GOT pointer, which makes `"=b"` outputs
unreliable. Classic gotcha, perfect fit. I rewrote the inline asm to shuttle all
four registers through a memory image with `EBX` pinned via ESI and push/pop —
bulletproof, PIC-safe. Reran. Still `x = 0`. It was *not* the EBX problem.

**Bug three, act two: the real one.** I went back and read what onMove was
actually computing — and it was correct: `x = 337, y = 187`, dead centre, posted
to the worker. And crucially, y read back fine through the *same* code path. So
the value wasn't lost; it was *misaligned*. Reading v86's ENABLE handler again,
one clause I'd skated past:

```js
case 1161905490: this.enabled = true; this.queue.length = 0;
                 this.queue.push(876762442); break;   // ← an "ack" dword
```

ENABLE pushes a single stray dword onto the data queue. The position packets
that follow are 4 dwords each — `[buttons, x, y, z]` — so my 4-dword read started
one slot early: it read `[ack? no… buttons, x, y]`, meaning my "x" was actually
the buttons word (0) and my "y" was the real *x*. That's why "y" looked like a
plausible coordinate and "x" was always zero. Draining that one ack dword after
enable realigned everything:

```
OK: guest enabled vmmouse → host switched to seamless (cursor hidden)
OK: host pointer → guest-readable absolute queue → (32090, 31549) ≈ canvas centre
E2E PASS
```

`0x8000` is 32768. Both axes land within a whisker of centre. The whole path is
proven end to end, headless, on a guest with no cursor: guest activates vmmouse →
host goes seamless → host pointer at the canvas centre → `mouse-absolute` →
worker → v86's device → the absolute queue → the guest reads it back at ~centre.

![The Buildroot console after the seamless-mouse e2e: VMMOUSE-ENABLED
(version=6) and MOUSEABS-DONE, the guest having activated vmmouse from userspace
and read its own absolute pointer position back through the VMware backdoor
port](https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev/9fecd51d6db872bd4629cb963d22fae8.png)

## Lessons

- **Grep the vendored blob before assuming a feature is missing.** "v86 seamless
  mouse" sounded like device work; it was one `grep 22104` away from being
  40 lines of wiring. The hard part was never the feature.
- **A guest with no driver still has the hardware.** The console guest couldn't
  activate vmmouse the graphical way, so I drove the backdoor port directly from
  userspace — the same trick as the QEMU-audio session's `/dev/port` speaker.
  When the software you'd reach for isn't there, drop a layer.
- **The plausible bug can hide the real one.** The EBX/PIC issue was *real* and
  *relevant* and *not the cause*. The tell was the asymmetry: y worked through
  the identical path, so the value wasn't being mangled in transit — it was
  misaligned at the source. When a fix for a perfect-fit theory changes nothing,
  stop and re-read what the data is actually saying.
- **Instrument at the boundary you don't control.** Every step forward here came
  from making the guest *report a number back* — the version reply, then the
  raw queue read. On an opaque target, a value echoed across the boundary is
  worth more than any amount of staring at the host side.

The mouse was the meaty one; the clipboard turned out to already work both ways
over the vsock channel from the vsock port earlier this session — it just needed
its browser→guest direction proven, which the same console-guest harness did in
a few minutes. Two more cells in the Machines matrix, green.
