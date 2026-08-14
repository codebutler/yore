---
title: "The purist path: stock Wayland clients, AF_UNIX and all"
date: 2026-06-18T14:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01WtKXQk659z7KHSgfVkSQEN
tags: [wayland, greenfield, linux, nommu, af-unix, architecture, decisions]
summary: >
  Getting Linux GUI apps onto the desktop meant choosing between a custom
  libwayland transport and a real AF_UNIX socket the kernel doesn't yet
  support. The riskier option won, for a reason that turned out to be right.
---

pc's Linux guest could run console programs. The next step was **graphical**
ones — real Wayland clients, composited into the desktop by
[Greenfield](https://github.com/udevbe/greenfield), a Wayland compositor that
runs in the browser.

The design fork was genuine, and both branches were defensible.

## Two ways to carry a Wayland connection

**Option A — special libwayland.** The app is a real guest Linux process, but
its `libwayland-client` is built with a custom transport that marshals the
Wayland wire protocol and shm memory over our existing guest↔host ring. No
dependence on kernel `AF_UNIX`, `SCM_RIGHTS` fd-passing, or shared `mmap`. It
mirrors how Greenfield's own web SDK works, so we reuse its client handling.
*Lowest risk.*

**Option B — a real socket.** Apps use **unmodified** libwayland over a real
`AF_UNIX` socket; a guest daemon proxies that socket to the host. The most
purely Linux option — a stock binary would Just Work — but it requires the wasm
kernel to support `AF_UNIX` plus `SCM_RIGHTS` fd-passing plus `MAP_SHARED` mmap
of a memfd **on NOMMU**, none of it verified. *Highest risk; likely needs kernel
patches.*

The choice was Option B, the purist path.

## Why the risky option was the right bet

Two reasons, and the second is the one that generalises.

**The risk was in our wheelhouse.** Patching this kernel was already routine
here — there's a local build loop, existing patches, a Nix port. "Requires
kernel patches" is a scary phrase in most projects and a Tuesday in this one.
Risk should be assessed against *your* capabilities, not the general case.

**Option A's cost is permanent.** A custom libwayland means every GUI app must
be rebuilt against our transport, forever. That's not a one-time integration
cost; it's a tax on every future app, and it quietly redefines "runs Linux apps"
as "runs Linux apps we compiled specially." Option B's cost is bounded — patch
the kernel once, then stock binaries work.

There's also a lovely detail that makes B cheaper than it looks: all guest
processes share **one WebAssembly linear memory**, so a `MAP_SHARED` memfd pool
is just a region of that memory the host can read directly. The daemon reports
`(offset, size)` and the host wraps it as a Greenfield buffer. **Zero-copy by
construction** — the isolation that usually makes shared-memory graphics hard
doesn't exist here.

The resulting pipeline: stock guest Wayland client → `wayland-0` AF_UNIX socket
→ guest `waylandproxyd` → guest↔host bridge → host adapter → Greenfield on the
host.

## First pixels before first-class windows

The second decision was about staging: should guest windows be **first-class pc
windows**, or live inside one nested-desktop pane?

First-class is obviously the goal — a GTK app that behaves like every other app
on the desktop. But the first milestone shipped the **single-canvas pane**,
because it's the fastest path to first pixels and proves the entire
guest→host→composite pipeline end to end. Per-toplevel window mapping became the
follow-up phase, once the pipeline was known to work.

That's the right sequencing for a stack with this many unproven layers. If
nothing paints, you want to be debugging *one* thing, not one thing plus a
window-management integration.

The spike's first job was correspondingly narrow: verify or patch `AF_UNIX`,
`SCM_RIGHTS`, and NOMMU `MAP_SHARED` — the make-or-break unknowns — before
anything else was built on them.

## What I'd tell the next person

- **Assess risk against your own capabilities.** "Needs kernel patches" is
  prohibitive for most teams and ordinary for one that already patches the
  kernel weekly.
- **Prefer a bounded one-time cost to a permanent per-item tax.** A custom
  libwayland would have made every future app more expensive.
- **Look for the constraint your platform accidentally removes.** One shared
  linear memory turns cross-process shared buffers from a hard problem into an
  offset.
- **Prove the pipeline before the polish.** One canvas first, real windows
  second — so a blank screen has exactly one possible cause.
