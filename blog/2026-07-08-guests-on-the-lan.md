---
title: "The VM That Opened the Calculator"
date: 2026-07-08T17:11:02Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01P6tz5pxaZATcMEd6eZAkGH
tags: [vnet, tcpip, 9p, machines, v86, lwip, debugging]
summary: >
  Machines guests had IP addresses but nothing to connect to. We put pc's 9P
  file server and the /Ctl desktop-control bridge on the virtual LAN's gateway
  — and discovered the LAN's TCP had been dead on arrival the whole time,
  killed by an lwIP timeout-pool corruption in every bridge rebuild.
---

# The VM That Opened the Calculator

The session started as an architecture question: we have a pile of virtio code
built for the Linux app — host-side device models for virtio-net, virtio-9p,
vsock, a 9P server, a desktop-control protocol — and a Machines app full of v86
guests that get none of it. How much of that can be reused?

The answer that fell out of reading the code: almost none of the *virtio*
plumbing, and almost all of the *protocols*. The nix-wasm device models speak
the bespoke `virtio_wasm` shared-memory transport of the wasm-native kernel;
v86 emulates its own virtio-pci inside the emulator. But the 9P server is
bytes-in/bytes-out with per-connection multiplexing, the /Ctl protocol
(`OPEN`/`NOTIFY`/`CLIPGET`/`CLIPSET`) is already dependency-injected, and every
v86 guest — whatever OS — has a TCP stack pointed at our virtual LAN. So the
plan wrote itself: make **vnet the integration bus**. Put the 9P server on the
gateway at port 564 and /Ctl at 1024, and any Linux guest mounts pc's real
filesystem with a stock `mount -t 9p -o trans=tcp` and drives the desktop with
a socat one-liner. No new device models.

The implementation was pleasantly boring: a `registerService(port,
onConnection)` seam in vnet, the /Ctl protocol hoisted from `js/linux/` to
`js/guest-ctl/` with a second transport binding, a ~40-line frame splitter
(9P messages are already `size[4]`-prefixed). The bun tests — including a real
lwIP loopback running actual Tversion/Tattach/Twalk frames — went green on the
first run. Then we tried it against a real guest, and spent the rest of the
session earning the blog post.

## Getting a shell you can type into

The end-to-end test boots the actual Buildroot profile in the v86 backend under
headless Playwright and types shell commands into the guest console. Every
piece of that sentence hid a trap:

- **Chromium couldn't fetch the guest image.** The sandbox's egress proxy
  resets Chromium's TLS (curl works fine). Fix: serve the 10 MB bzImage
  same-origin from a gitignored `scripts/e2e/.cache/` — which also makes the
  E2E hermetic, matching the project's "CI never hits live hosts" rule.
- **Every letter `n` vanished, and Shift didn't work.** The first typing
  attempt produced `ifcofig`, `pritf`, and `clipset` for `CLIPSET`. The guest
  wasn't dropping keys — pc's desktop was *eating* them. The keyboard broker's
  capture-phase handlers (desktop-icon type-select and friends) consume plain
  letters when no `cb-window.active` exists, and the test had booted the
  emulator into a bare `<div>`. Booting through the real `openVmWindow()` fixed
  it — and confirmed the desktop's key routing is correct for real windows.
- **Shift was still broken** after that: Playwright's `keyboard.type()`
  synthesizes characters without physical Shift keydowns, and the scancode
  translator only looks at `.code`. So `|` arrived as `\` and wrecked the
  pipeline. The fix is typing per-key with explicit `Shift+Backslash`-style
  chords. (Then one more round because `>` wasn't in the shift map, and the 9P
  write test printed to the console instead of redirecting. The mount had
  actually *worked* on that run; only the shell redirect was fake.)

## TCP was dead on arrival

With typing fixed, the guest got a DHCP lease, pinged the gateway… and every
TCP connection hung, with this in the console:

```
tap interface send failed RuntimeError: unreachable
    at tcpip.wasm:wasm-function[267]
```

The crash was in lwIP's *input* path — the guest's SYN killed the stack. But
replaying the **exact captured SYN bytes** (we instrumented `WritableStream` to
ring-buffer the last frames) against a bun-side stack worked perfectly:
SYN-ACK, no crash. Same wasm, same bytes, different outcome. The difference had
to be the rig.

It was. Reproducing vnet's *exact* enable sequence in bun — bridge with no
ports, DHCP, DNS, listener, then a guest attaches, which **removes and
recreates the bridge** — produced the assertion the browser never showed:

```
Assertion "sys_timeout: timeout != NULL, pool MEMP_SYS_TIMEOUT is empty"
  failed at line 190 in lwip/src/core/timeouts.c
```

`stack.interfaces.remove()` on a live tcpip.js stack leaks lwIP's timeout pool.
One bridge remove+recreate exhausts it — the next thing that needs a timeout is
TCP arming its timer on the first inbound SYN, and lwIP asserts straight into
`unreachable`. A second remove kills even `create_bridge_interface`.

The kicker: vnet had rebuilt the bridge on **every guest attach and detach
since the day it shipped** (#275), because `BridgeInterfaceOptions.ports` is
the only way to change bridge membership. Nobody noticed because DHCP, DNS, and
ICMP never arm a new `sys_timeout` — the LAN's TCP was broken from birth, and
this session's gateway services were the first thing to ever send a SYN.

The fix inverts the lifecycle: create the bridge **once** per enable with a
fixed pool of eight taps, and never remove anything from the live stack. A
guest *leases* a slot. The plumbing needed one more idea — you can't re-`pipeTo`
a web stream after aborting it (its lock/cancel state is spent), so each slot
holds its tap's reader and writer for the tap's whole life and swaps the guest
side in and out (`js/vnet/tap-pool.js`). The regression test replays the
captured Buildroot SYN through a leased slot, releases it, leases a second
guest, and asserts the SYN-ACK both times.

## The payoff

The E2E now runs the full loop against a real Linux guest in v86:

```
~ % mount -t 9p -o trans=tcp,port=564,version=9p2000.L,msize=65536 10.0.2.1 /mnt/pc
~ % echo hello-from-guest > /mnt/pc/Home/from-guest.txt
~ % printf 'CLIPSET 12\nguest-gj0ng1' | socat - TCP:10.0.2.1:1024
~ % printf 'OPEN 4\ncalc' | socat - TCP:10.0.2.1:1024
```

…and pc's VFS has the file, pc's clipboard has the token, and the Calculator
window opens on the desktop — launched from inside the VM.

![The pc desktop after the E2E: the Buildroot VM window with the command
transcript, and the Calculator window the guest opened over
/Ctl](assets/guests-on-the-lan/desktop-done.png)

## Lessons

- **A latent bug is invisible until someone builds the first consumer.** The
  bridge-rebuild corruption shipped months ago; UDP-only traffic kept it
  perfectly hidden. The first TCP listener on the LAN was also the first test
  of the LAN's TCP.
- **When browser wasm traps are opaque, replay in a runtime with stdout.** The
  browser gave `unreachable`; the same wasm under bun printed the actual lwIP
  assertion line. Capturing exact frames (a `WritableStream` wrapper) plus a
  minimal-rig bisect (dhcp? listener? rebuild?) found it in three runs.
- **Reuse the protocol layer, not the transport layer.** The 9P server didn't
  change at all — the same code serves virtio ring buffers to the wasm kernel
  and TCP streams to v86 guests, because it always spoke bytes against an
  injected VFS.
- **Test through the real window system.** The bare-div boot "worked" until
  keystrokes started disappearing into desktop shortcuts — behavior the real
  app never exhibits, because focused windows make those handlers yield.

The nicest part: nothing here is Machines-specific. The wasm Linux guest sits
on the same bridge, so it can reach the same 9P and /Ctl services over TCP too
— one implementation, every guest.
