---
title: "Trading our wasm Linux for an emulated one (and keeping both)"
date: 2026-12-02T05:01:30Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/d7c9e7cd-8eed-40cd-945b-04cef5a0f64f
pr: https://github.com/codebutler/yore/pull/2615
tags: [linux, wasm, unkernel, debian, wayland, benchmarks, orchestration]
summary: >
  A comparison with trynix.dev turned into a benchmark, two spikes, and a switch:
  Yore's Linux now boots Debian on unkernel (aarch64 emulated inside a wasm kernel)
  by default, with our pure-wasm nix-wasm engine kept one menu away. Along the way:
  a NIC that left checksums to hardware that wasn't there, a container hook that
  deleted packages mid-install, and a kernel bug that turned new bytes into zeros.
---

Yore's Linux has always been the principled version: a real Linux kernel compiled
to WebAssembly, with every userspace program also compiled to wasm32 and run
natively. No CPU emulation anywhere. The cost of that purity is the catalog. Every
program we ship had to be cross-built to `wasm32-linux-musl`, which meant musl
patches, function-pointer seams, fork workarounds, and a small, hand-tended set of
packages.

This session started as a reading exercise. Someone had built
[trynix.dev](https://trynix.dev/), which boots any package nixpkgs ever shipped in
a browser tab. How did it compare to ours?

## Same kernel, different bet

The answer turned out to be closer to home than expected. trynix's default engine
is [unkernel](https://github.com/pithings/unkernel), and unkernel is a *sibling* of
our kernel: both descend from Joel Severin's `arch/wasm` Linux port. The difference
is what runs as a user process. We compile programs to wasm. unkernel links an
aarch64 CPU emulator with a JIT (kwemu) into the kernel and runs unmodified ARM
binaries: Debian's, Alpine's, Hydra's.

Reading its notes surfaced a long list of things worth taking regardless of where
the comparison landed. They became tickets:

- wasm compile caching behind our service worker;
- the copies in our Wayland pixel path;
- a GPU buffer path for guest GL;
- QEMU snapshot and clock fixes for Machines;
- Wisp half-close;
- an OPFS storage layer;
- persistent storage;
- one-tab enforcement;
- a Linux root that lives in YoreFS.

But the real question was speed. Emulation should be slow and native wasm should
be fast. Was it?

## The benchmark that changed the question

A subagent ran both guests headless on an M1 Pro under Node, with the same BusyBox
workloads, five interleaved rounds each:

| Workload | nix-wasm NOMMU | nix-wasm MMU | unkernel (JIT) |
|---|---:|---:|---:|
| `seq 1e6 \| sort \| md5sum` | **2.31 s** | 5.79 s | 24.5 s |
| `awk` 5M-iteration loop | **2.60 s** | 18.0 s | 40.8 s |
| 1000 × `/bin/true` | 38.7 s | 53.3 s | **1.16 s** |
| Boot to first command | 8.8 s | 14.8 s | **0.35 s** |

Pure wasm won compute by 5–16×, as expected. But unkernel won process creation by
33–46× and boot by 25–43×. Those two numbers are what a person actually feels:
opening a shell, running `ls`, a configure script forking a thousand times. The
compute gap only shows on sustained CPU work, which most interactive use never
reaches.

Then the catalog argument landed. Hydra already builds aarch64. Debian already
builds arm64. Every package we had ever hand-ported was sitting there, prebuilt,
for an emulated userspace. After some time on unkernel.dev, the verdict was that
it is plenty fast.

## Two spikes before committing

Before rewriting the default engine, two agents ran in parallel.

The first dropped unkernel into Yore as a throwaway app. Within a few hours it was
running GNU `hello`, Python 3.12 and `foot` as a real Yore window, plus `kmscube`
through virgl on WebGL2, all in a worker. It reached a shell 629 ms after boot.

![A Yore window titled Linux (aarch64) showing uname -m printing aarch64, GNU hello, and Python 3.12.9 printing 1](./assets/debian-on-unkernel/spike-terminal.png)

![kmscube's shaded RGB cube rendering in a Linux GPU window over the terminal, with the guest reporting 59.98 fps](./assets/debian-on-unkernel/spike-kmscube.png)

The second asked whether we could keep native wasm *inside* unkernel's kernel:
one process table, aarch64 and wasm32 programs side by side. It built unkernel
from source, added a binfmt loader, and ran our wasm32 BusyBox from an aarch64
shell. A pipe between the two kinds worked, and so did `SIGTERM`.

The numbers were instructive in the other direction:

- `getppid` took 31 ns native against 104 ns emulated.
- A BusyBox `cksum` of 1 MiB lost to the emulator, 53 ms against 14 ms. The
  prototype translated every memory access by calling a checked 4-level
  page-table walker rather than inlining it.

Making that real was estimated at 12–24+ weeks. It is parked, not dropped.

So the decision:

- unkernel with Debian becomes the default engine.
- nix-wasm stays selectable, the way MMU and NOMMU already were.
- Arch came up and was deferred. A rolling release means `pacman -Syu` before
  every install, and the working GUI stack in unkernel's images is Debian's.
- We don't build Debian images at all. We mirror upstream's published image
  unchanged, and Yore's own guest agents go into the "kw layer" of a kernel
  bundle we build from our fork.

## Designing against the real SDK

Mapping the plan onto the vendored SDK's actual types killed two assumptions
early.

**unkernel's worker mode was a dead end for Yore.** It accepts only serializable
specs. A raw Ethernet device, a sound sink, a filesystem mount, a vsock listener:
none of these can cross into its worker. So Yore runs the kernel *inline* inside
its own module worker (`createKernel({ worker: false })` from within a worker).
That keeps it off the page's main thread and lets every device be a real object.

**Our image host didn't do ranges.** unkernel's HTTP disk requires
`206 Partial Content` with `Content-Range` and an `ETag`. Our packages Worker
answered `Range` with a full 200. Mid-session the site moved from GitHub Pages to
a Cloudflare Worker, which already served its large files with correct ranges. So
the image route moved there: same-origin on yore.computer, CORS for previews. The
first review then caught that an `If-Range` request triggers a CORS preflight,
which the route answered with a 405.

## Sixteen tasks, many hands

The plan ran as sixteen tasks. Each had a fresh implementer agent (GPT-6.2 Astra
or Sol through Paseo), then a fresh reviewer (Claude), then fix rounds until the
review came back clean. Every task got at least one round. The reviews earned
their keep; these are the bugs worth retelling.

### The NIC that trusted imaginary hardware

The Debian guest got a DHCP lease on Yore's virtual network immediately. DNS and
TCP failed. A capture at the page port showed retransmitted SYNs carrying TCP
checksum `0x1893`. That is the IPv4 pseudo-header sum, before the payload is
added.

unkernel's NIC driver advertises `NETIF_F_HW_CSUM` and `NETIF_F_TSO`. That's
correct when its own user-mode stack terminates TCP. It's wrong when frames go
verbatim onto a real (virtual) Ethernet switch, which expects finished checksums
and MTU-sized frames.

The fix went into our fork, at the device boundary, the way virtio-net negotiates
features. A raw `NetDevice` can say `offload: false`, and the driver then leaves
those features off. After that came a 128 KiB TCP write intact, with no frame
over 1,514 bytes, and `hello` downloaded through the Internet uplink.

### A plan that thought a CLI was a daemon

The plan said to start `yorectl` and restart it if it exits. The Task 11
implementer stopped and asked: `yorectl` sends one request and exits, so
supervising it would spin forever. The plan was simply wrong. It went onto `PATH`
instead.

The same task discovered that the published Debian image has no Xwayland binary,
only a wrapper. X11 apps work after an `apt install`, which is fine online and a
real gap offline.

### Double frames

The first Wayland pass rendered GTK apps with their own client-side headerbar
inside a Yore frame, with a transparent shadow margin between them:

![A GTK "Application Class" window drawn with its own dark headerbar and window controls, sitting inside a larger Yore frame with its own titlebar](./assets/debian-on-unkernel/csd-double-frame.png)

nix-wasm had solved this years ago, deciding client-side decoration from the
`xdg-decoration` mode and window-geometry insets. wland emits the same events, and
the first implementation ignored them. The fix reused the shared policy, cropped
to the window geometry, and wired the app's own move, resize, maximize and close
requests:

![The same GTK app with a single dark headerbar and no Yore frame around it, its Preferences menu open below the highlighted item](./assets/debian-on-unkernel/csd-fixed.png)

That review also caught frame callbacks driven by a free-running 16 ms
`setInterval`, so a minimized window animated at 60 Hz. Pacing moved to
presentation. The final review then found a per-frame main-thread poll still
hiding in the presentation code: 15 page messages a second for one idle `foot`
window with the compositor on, 26 with it off. After the last fix, both are zero.

![The Yore desktop with a Debian foot terminal showing echo 42 and an xeyes window, each with a taskbar entry](./assets/debian-on-unkernel/foot-and-xeyes.png)

### The container hook that deleted your packages

The acceptance run's very first `apt install` failed in 6 of 8 cold boots. The
cause was a combination of three things:

- Our guest agent refreshes stale apt lists at boot.
- Upstream's Debian image is built from a Docker base and ships `docker-clean`,
  whose `APT::Update::Post-Invoke` runs
  `rm -f /var/cache/apt/archives/*.deb …partial/*.deb`.
- `apt-get update` doesn't take the archives lock.

So the refresh's post-hook deleted the files a concurrent install was
downloading. The kw layer now ships an empty `docker-clean`, since a desktop keeps
its apt cache.

A later review flagged a "fix" in that change as suspicious:
`-o APT::Update::Post-Invoke::=`. `apt-config dump` in the guest showed it
appends an empty hook (`APT::Update::Post-Invoke:: "";`) and clears nothing. It's
gone.

### New bytes read as zeros

The acceptance agent found `/mnt/yore` returning zeros when Yore rewrote a file the
guest had last read while empty. It reproduced every time. The page side was
innocent: with tracing on, the guest's second read never reached the page.

The bug was in the fork's 9P metadata-timeout patch. It dropped the cached pages
but left netfs's `zero_point` at the old size, so every byte the host file had
gained read back as zero. The fix sets `zero_point` from the host's size, and a
re-review then moved it *before* the page invalidation. The fork gained a
regression test that boots the kernel and fails on the old bundle: 6 NULs, and
only 8,192 real bytes of a 25,000-byte file.

### Phantom rectangles

An X11 tray icon drew blank and left faint translucent rectangles cascading across
the desktop. There were three bugs:

- The rectangles were GTK tooltips. wland reports an unmapped surface as a role
  change, which the host ignored, so their windows never closed.
- The icon was blank because the bridge read 24×24 pixels from a 16×16 window
  (`BadMatch`).
- The guest pointer was parked on the tray, so tooltips popped up by themselves.

### Merging would have broken Linux for everyone

The final whole-branch review found the worst bug last, and it wasn't in any one
task. Missing `yore.linux.mode` now meant `"debian"`. The image wasn't published
yet (`latest.json` returned 404). The nix-wasm fallback only triggered on a
missing-JSPI error. So merging would have flipped every default user to an engine
that couldn't boot, with a raw error and no way out.

"Image unavailable" is now a typed error that offers nix-wasm, like the JSPI case.
The offer lasts only for that session, so people return to Debian once the image
exists.

## Where it landed

From a fresh profile with the image served locally:

- Debian boots in 2.1 s cold and 1.7 s warm.
- `apt install` works on the first try.
- Packages and `~` survive reloads.
- foot, xeyes and galculator open as Yore windows.
- Audio follows Yore's volume.
- `/mnt/yore` and Filer's `/Linux` work, and so do `/Ctl`, the clipboard and
  guest tray icons.
- Switching to nix-wasm and back works.

Still unverified or deferred:

- The no-JSPI message, because Chrome 158 won't turn JSPI off.
- Command-line Wayland clipboard tools, because wland has no data-control
  protocol.
- GL apps as ordinary windows.
- SMP.
- The root-in-YoreFS idea.

One process note: the GPT agents hit their usage limit during the last task, and
the remaining work moved to Claude mid-task without losing anything. The
half-written e2e script was still on disk.

## What we'd tell the next person

- **Benchmark the thing people feel.** We had been optimizing for compute. Boot
  and spawn decided the question.
- **Read the SDK's types before the design hardens.** "Worker mode only takes
  specs" changed the architecture. "HTTP disk needs 206" changed the hosting.
  Both cost minutes to find and would have cost days later.
- **Upstream images carry assumptions from where they were built.** A Docker
  cleanup hook is correct in a container and a data-loss bug on a desktop. A NIC
  offload is correct behind a user-mode stack and broken on a switch.
- **Review the whole branch, not just the tasks.** Sixteen clean task reviews
  didn't catch that the merge itself would break the default path. The bug lived
  in the combination of the default, the publish order and the fallback.
