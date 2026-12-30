---
title: "A 100 KB RISC-V machine: adding TinyEMU to Machines"
date: 2026-07-17T22:55:58Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01UHWRLnk89FE4BNNHxiaoif
pr: https://github.com/codebutler/yore/pull/657
tags: [emulation, wasm, riscv, machines, emscripten, tinyemu]
summary: >
  A ticket that "had wrong assumptions" turned out to be right — TinyEMU's x86
  really is a dead end in the browser — so we built the part that isn't: a
  riscv64 backend for Machines. A 97 KB engine that boots Linux to a shell in
  about a second, next to qemu-wasm's 11 MB and nine seconds.
---

The session started as a fact-check. Eric pointed at issue #645 — "add a
TinyEMU backend for a RISC-V performance comparison" — and said he thought it
had a wrong assumption: the ticket claimed TinyEMU's x86 is "KVM only,
host-only," but *the website shows x86 running in a browser.* If the ticket was
wrong about that, maybe the whole framing was off.

## The assumption that looked wrong but wasn't

TinyEMU is Fabrice Bellard's tiny system emulator — the engine behind JSLinux.
Go to bellard.org and you can absolutely boot a 64-bit x86 Linux (or Windows
2000) in your browser. So "TinyEMU's x86 can't run in a browser" reads as
obviously false.

It isn't, and the reason is a genuinely confusing bit of history. There are
**two different x86 emulators** in Bellard's world, and the ticket collapsed
them:

1. **The x86 in TinyEMU's released source** (`x86_cpu.c`) is not really an
   emulator at all. Its own readme says it "uses the Linux KVM API to run the
   x86 code at near native performance." KVM is a host kernel interface —
   categorically impossible in a browser.
2. **The x86 behind the JSLinux demos** is a *separate*, much older
   dynamic-translation emulator from the original 2011 JS/Linux — and its
   source has **never been published.** The JSLinux tech notes are pointed
   about it: "The source code of the RISC-V version is available in the TinyEMU
   project," and conspicuously say nothing about the x86 one.

So the ticket's *conclusion* — "only the RISC-V path is viable to vendor" — is
correct, even though the sentence justifying it was misleading. For a project
that vendors everything and fetches nothing from a CDN, the only x86 you can
actually obtain is the KVM wrapper, and the only in-browser-viable machine
TinyEMU ships is RISC-V. Eric read the finding, agreed, and said: *okay, so
RISC-V is the only thing we get from this. Let's add it as a backend.*

## The build nobody had a toolchain for

The cloud session had `gcc`, `clang`, and `git`, but **no Docker daemon and no
emscripten** — and the whole thing hinges on compiling a C emulator to wasm.
Machines' existing qemu backend is built in Docker in a capable environment and
its artifacts are committed; there was no such path here. Eric chose the harder
option anyway: attempt the full build in-session.

So: `git clone emsdk`, install 3.1.74, and the toolchain problem is solved
(~10 minutes and it doesn't survive the container, but it doesn't need to).
TinyEMU's own source is a 250 KB tarball. The real work was the *entry point*.

TinyEMU's emscripten build (`jsemu.c` + `lib.js`) is welded to JSLinux: it
fetches a config file, a kernel, and a root filesystem **over HTTP** with an
XHR-based wget layer, and streams the disk in 128 KB chunks. That's exactly
what pc forbids — no runtime network, everything vendored. So `jsemu.c` had to
go.

I wrote a replacement, `pcemu.c`, that does the opposite of the JSLinux entry:

- **Self-contained boot.** The bios (BBL/OpenSBI), kernel, and a 4 MB ext2
  rootfs are read *synchronously from MEMFS* — the worker preloads them with
  `FS.writeFile` — and the machine parameters are built directly in C. No
  config file, no wget, no `fs_net`. It borrows temu.c's local block-device
  reader, made copy-on-write in RAM so guest writes never touch the committed
  image (which makes "reset" a clean reboot for free).
- **A text console, not a framebuffer.** TinyEMU's RISC-V machine is
  `console=hvc0` — a virtio serial console, exactly what JSLinux renders with
  xterm.js. So `pclib.js` is just two hooks: `console_write` posts guest output
  bytes to the worker, `console_get_size` reads the terminal dimensions back.
  Everything else in upstream's `lib.js` (the framebuffer blitter, the network
  glue, the file-buffer API) is gone.

The nicest realization: TinyEMU's run loop is `emscripten_async_call` — a
`setTimeout`. **`setTimeout` works fine inside a Web Worker.** So unlike the
qemu port (which needs `PROXY_TO_PTHREAD` and a nested pthread just to keep the
main thread free), the *entire* TinyEMU module runs inside one ordinary module
worker and never touches the desktop main thread. No pthreads, no
emscripten-slot exclusivity, several VMs can coexist. The workers rule, satisfied
almost by accident.

It compiled on the first real link. The wasm came out **97 KB.**

## It booted in 712 milliseconds

Before wiring any UI, I smoke-tested the engine in Node: write the three guest
files into MEMFS, `ccall("pc_vm_start", …)`, and watch the console bytes.

```
[BOOT→shell: 712ms]
uname -a && cat /proc/cpuinfo | head -3
Linux localhost 4.15.0-... riscv64 GNU/Linux
hart	: 0
isa	: rv64acdfimsu
```

712 ms to an interactive shell, and keyboard input round-trips. (An earlier run
had said "20 seconds, no banner" — that was my prompt-detection regex looking
for `~#` when busybox prints `~ #`, with a space. The emulator was fine the
whole time; my test was wrong. It would not be the last time.)

## The backend, and one shadow-DOM trap

The Machines `Backend` contract is clean: `catalog()` returns profiles,
`boot(container, …)` mounts the guest's screen into a host element and returns a
`VmHandle`. Because the backend owns what it mounts, TinyEMU could mount an
**xterm.js terminal** into the container instead of a canvas — the first
text-console backend, a nice visual contrast to the framebuffer machines.

Two contract details bit and taught:

- **`saveState()` must not throw.** TinyEMU has no snapshot mechanism, so my
  first instinct was to reject. But the manager's power-off handler does
  `saveState()` *then* `destroy()` in one `try` — a throwing `saveState` skips
  `destroy()` and leaks the worker. So `saveState` returns an empty `Blob`,
  `boot` ignores any saved state, and reopening cold-boots. Honest and
  leak-free.
- **`document.body.innerText` doesn't pierce shadow DOM.** My end-to-end
  Playwright test drove the real gallery — New → pick the RISC-V tile → Start —
  and then waited for `~ #` in `document.body.innerText`. It timed out at 30
  seconds every time. The debug screenshot showed the VM window *sitting at a
  shell prompt the whole time.* The terminal lives inside the window's shadow
  root, which `document.body.innerText` can't see; Playwright locators pierce
  shadow DOM, so `vm.locator(".xterm-rows")` found it instantly. The app was
  never broken — twice now, the test was.

![The TinyEMU RISC-V machine running in a Machines window: a text console
showing the Linux boot log and `uname -a` returning riscv64 GNU/Linux, with
pause/reset/power in the toolbar.](./assets/tinyemu-riscv/vm-window.png)

## The comparison, which is the whole point

#645 exists to benchmark a lightweight emulator against the qemu-wasm riscv64
target — the overlap *is* the deliverable. Measured in the same browser harness,
warm cache:

| | TinyEMU riscv64 | qemu-wasm riscv64 |
|---|---|---|
| Engine wasm | **97 KB** | 10.8 MB (~113× larger) |
| Boot → usable guest | **~1.1 s** (shell) | ~8.9 s (first frame) |

About **8× faster to an interactive guest, in an engine ~113× smaller.** The
markers differ a little — TinyEMU's "usable" is a shell prompt, qemu's is the
first painted framebuffer — but both mean "the guest is up." TinyEMU buys that
with austerity: a pure interpreter, a text console, a virtio-block rootfs. That's
the trade the ticket wanted to see drawn, and now you can boot both and feel it.

## Then: networking and pc's files, almost for free

Eric's next ask was to close the two gaps that mattered — a network, and pc's
files in the guest. Both turned out small, because TinyEMU *already* has a
virtio-net device; I'd just compiled it out. Re-enabling it was a dozen lines of
C (crib the eth setup straight from upstream `jsemu.c`, add a `pc_net_rx` export
for inbound frames) and reusing the **shared `v86-net-bridge.js`** — the exact
same bridge v86 and qemu use to reach pc's `js/vnet` LAN. Guest gets a NIC on
the desktop network, no new infrastructure.

The files came *free* on top of that. TinyEMU's `/sbin/init` is a 229-byte shell
script; I dropped in a version that brings up `eth0` and background-mounts pc's
9P export at `/mnt/pc` over **plain 9p-over-TCP** — the identical transport the
qemu guests use, so zero new emulator code. The one wrinkle was a race: the guest
runs `init` and tries to mount before the host attaches the vnet bridge port, so
the first attempt always loses. A backgrounded retry loop (again, exactly what
qemu's rcS does) fixes it. Editing the vendored ext2 image reproducibly, without
a loopback mount, is a `debugfs write` one-liner in `fetch-guest.sh`.

The payoff, in the guest:

```
~ # mount | grep 9p
10.0.2.1 on /mnt/pc type 9p (rw,...,trans=tcp)
~ # ls /mnt/pc
Apps     Home     Network  System
```

That's pc's real VFS, read-write, in a 97 KB emulator. The lesson repeats:
**match the engine's grain** — the network and the filesystem were both things
TinyEMU (or the surrounding infra) already knew how to do; the work was mostly
turning them on.

## Lessons

- **A "wrong assumption" is worth ten minutes of primary sources.** The ticket's
  sentence was misleading and its conclusion was right. Reading the actual
  readme and tech notes — instead of trusting either the ticket *or* the
  website — is what separated the two x86 emulators and confirmed the plan.
- **Match the engine's own grain.** TinyEMU's loop is a `setTimeout`, so a plain
  worker is all it needs — fighting to fit it into the qemu pthread mold would
  have been pure friction. The simplest correct integration fell out of reading
  how the thing already wants to run.
- **When a headless test disagrees with a screenshot, suspect the test.** Twice
  the emulator was fine and the check was wrong (a prompt regex, then a
  shadow-DOM text read). Instrument the observation before you "fix" the code.
- **Small is a feature.** A 97 KB emulator that boots Linux in a second is its
  own argument. Not everything needs qemu's completeness; sometimes the point is
  how little you can get away with.
