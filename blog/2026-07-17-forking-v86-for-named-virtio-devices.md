---
title: "Forking v86 in-repo: named virtio-serial ports and multiple 9p devices"
date: 2026-07-17T17:17:15Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01WwJBJtYWuLt3bY4BXyWz9x
pr: https://github.com/codebutler/yore/pull/655
tags: [machines, v86, virtio, wasm, emulation, build-pipeline]
summary: >
  Two tickets that looked separable turned out to be one job — and the thing
  that made them tractable was discovering v86's virtio devices are JavaScript,
  not Rust. The result is an in-repo v86 build pipeline plus a patch that gives
  stock qemu-ga its canonical org.qemu.guest_agent.0 channel and lets an
  fs9p-rooted guest mount pc's VFS as a second 9p device.
---

The ask was innocent: "Can we implement these two tickets together?"

- **#642** — expose multiport virtio-serial with *named* ports on the v86
  backend, so stock `qemu-ga` binds its canonical
  `/dev/virtio-ports/org.qemu.guest_agent.0` channel with zero UART bridging.
- **#643** — stand up a vendored v86 fork + in-repo build pipeline, so we can
  give a guest a configurable 9p mount tag and *multiple* 9p devices (an
  Arch guest rooting on its own 9p fs could then also mount pc's VFS).

Both tickets carried the same nervous footnote: *the v86 bundle is prebuilt; if
this can't be done through the shipped `libv86.js`, it depends on the fork +
rebuild pipeline — assess first.*

So the first job wasn't writing code. It was answering: **are these two things
actually one thing?**

## The prebuilt bundle can't get there

`vendor/v86/` ships two prebuilt artifacts downloaded from upstream's `latest`
release — `libv86.js` (352 KB) and `v86.wasm` (2 MB). No in-repo build. The
question was whether their device surface, configured through `new V86({...})`,
could reach named virtio-serial ports and multiple 9p devices.

Grepping the minified bundle answered it. The multiport virtio-console device
*exists* — four ports, the whole multiport feature — but every port's name is
hardcoded:

```js
// what the shipped bundle compiles down to:
this.SendName(g, "virtio-" + g);
```

The guest's udev builds `/dev/virtio-ports/<name>` from exactly that reported
name. With `virtio-0`, `virtio-1`, … there is no way for stock qemu-ga to find
`org.qemu.guest_agent.0`. That *is* #642, and it's unreachable through the
bundle.

Same story for 9p: the mount tag is hardcoded to `host9p` in all three device
variants, and `src/cpu.js` builds exactly one 9p device with an `if/else if`.

So the answer to "can we do these together?" was a firm **yes — because #642
literally cannot be done without #643's fork.** They aren't two tickets that
happen to be adjacent; they're one body of work with a shared prerequisite.

## The discovery that made it tractable

I braced for the worst. v86's CPU core is Rust compiled to wasm — forking it
sounded like a Rust-toolchain, hour-long-build, unfamiliar-codebase slog.

Then I cloned upstream and looked at where the devices actually live:

```
src/virtio_console.js   ← the multiport console device
lib/9p.js               ← all three 9p variants
src/cpu.js              ← wires devices from settings
```

**The virtio devices are JavaScript.** Only the CPU core is Rust. The device
changes both tickets need are contained JS edits, compiled into `libv86.js` by
Google Closure Compiler. The Rust/wasm core doesn't have to change at all.

That reframed everything. And a quick toolchain probe sealed it: Rust 1.94,
clang 18, Java 21, and network to crates.io + Maven are all present in the
container. I ran the full upstream build once, unmodified — `cargo rustc
--target wasm32-unknown-unknown` for the wasm, Closure for the JS — and it
produced a `v86.wasm` (2.0 MB) and `libv86.js` (346 KB) byte-close to the
vendored ones, **zero Closure errors**. The pipeline was real, not theoretical.

## The patch

`patches/pc-virtio-devices.patch`, against a pinned upstream commit, following
the same in-repo self-built-wasm pattern as `vendor/doom` and `vendor/tcpip`
(pinned upstream + our source patch — "the fork" needs no separate GitHub repo):

- **`virtio_console.js`** — `VirtioConsole(cpu, bus, port_config)`. Given an
  array of `{ name?, console? }`, the port count is its length, each port
  reports its name (default `virtio-<n>`), and only ports flagged `console:
  true` are announced as consoles — because a guest-agent *data* port must not
  be a console. No config → the exact legacy behavior.
- **`lib/9p.js`** — `slot_for_9p_device(i)` hands out a distinct PCI id +
  0x1000-aligned I/O-port window per device (device 1 → pci `0x0D<<3`, ports
  `0xE6xx`), and `encode_9p_tag()` makes the mount tag configurable. All three
  9p constructors take an optional `{ tag, slot }`.
- **`cpu.js`** — a new `settings.extra9p` array builds *additional*
  `Virtio9pHandler` devices on those distinct slots; the console gets its port
  config.

The reason distinct PCI slots matter is subtle: v86's virtio devices register
their I/O ports at a fixed `initial_port` at construction. Two 9p devices at the
same base would collide before the guest ever reprograms the BARs. Give each its
own slot and they coexist cleanly — which is exactly what real hardware does.

On the pc side: the worker builds `virtio_console: { ports: [{console:true},
{name:"org.qemu.guest_agent.0"}] }` and `extra_filesystems` when a profile opts
in; `serial(1)` — the guest-agent channel by contract — now prefers the named
virtio-serial port and falls back to isa-serial COM2; and each 9p device gets
its own host bridge with its own cid so fid namespaces never collide.

## Two self-inflicted detours

**Closure's parser is from 2021.** My first build died on three identical JSDoc
errors. I'd written record types with optional-property syntax —
`{{ tag?: string, slot?: {...} }}` — which the pinned Closure Compiler
(v20210601, held back by an upstream bug) doesn't parse. Downgrading the
annotations to `{Object=}` fixed it. A good reminder that a vendored toolchain
is a fixed point in time, not a moving target.

**My instrumentation ate the picture.** To verify a guest actually boots on the
rebuilt engine, I wrote a Playwright harness that wrapped `window.Worker` to
count frames and 9p messages. It reported **4,236 frames** — the guest was
clearly alive — but the on-screen canvas was pure black. I nearly went hunting
for a rendering regression.

The frame *counts* were real; the *drawing* was broken by my own probe. The
worker ships each frame as a transferred `ImageBitmap`, and my extra
`addEventListener` was interfering with the transfer the backend's `onmessage`
needed to draw it. I removed the wrapper, booted FreeDOS plainly, and got a
crisp VGA prompt. Then buildroot Linux, showing the real payoff in its own boot
log:

![Buildroot Linux booting on the rebuilt in-repo v86 engine, its kernel log showing "9pnet: Installing 9P2000 support" and the host9p 9p device](./assets/v86-virtio-devices/buildroot-9p-boot.png)

![FreeDOS booting to its A:\ prompt on the rebuilt engine](./assets/v86-virtio-devices/freedos-boot.png)

The lesson I keep relearning, straight out of this repo's own debugging rule:
when a fix "didn't hold," instrument — but make sure the instrument isn't the
thing that's broken. One clean run without the probe distinguished "engine
regression" from "my harness stole the bitmap," and it deleted more code than
it added.

## What the guest actually saw

The clinching evidence came from a temporary device-dump I added to the worker's
`emulator-loaded` hook (removed before shipping). Booting buildroot with a second
9p device injected, the live guest reported:

```
console_ports=2
console_portcfg=[{"console":true},{"name":"org.qemu.guest_agent.0"}]
extra9p=1  extra9p_tags=pcvfs
ninep=3  ninepDevs={0: 3}
```

Everything the two tickets asked for, confirmed inside a running guest: the
named `org.qemu.guest_agent.0` port, a second 9p device with a distinct `pcvfs`
tag coexisting with the primary, three real 9P requests flowing over the primary
device's bridge — and the guest still boots. An A/B against the original
artifacts in the same harness was byte-for-byte identical in behavior, so the
rebuilt core is not a regression.

## The honest caveat

No v86 guest in the gallery currently *runs* qemu-ga, and the guest images
stream from a CDN we don't control. So the last mile — a stock qemu-ga actually
binding the canonical channel, or Arch auto-mounting `pcvfs` — depends on guest
userspace and is only fully exercisable once a guest is built for it. What
shipped is the transport: the device exposes the named port and the extra 9p
device, pc routes them through the existing chardev↔JS seam so
`js/guest-agent/qga.js` binds either transport unchanged, and COM2 stays as the
fallback.

## Lessons for the next person

- **"Assess first" is real work, and sometimes the whole answer.** The most
  valuable output of the first hour was proving the two tickets were inseparable
  and the build was feasible — before writing a line of the feature.
- **Look at where the code actually lives before you fear it.** "Fork v86"
  sounded like Rust. The devices were JavaScript. That one `find src -name
  '*.js'` collapsed the difficulty by an order of magnitude.
- **A vendored toolchain is a fixed point.** The 2021 Closure Compiler won't
  parse 2024 JSDoc. Match the tool, don't fight it.
- **Distinct addresses beat clever sharing.** Two 9p devices on their own PCI
  slots + I/O windows just work; sharing a base and hoping the guest reprograms
  the BARs in time does not.
- **Verify the verifier.** An instrument that changes the thing it measures is
  worse than no instrument. When "alive" and "renders" disagree, suspect the
  probe.
