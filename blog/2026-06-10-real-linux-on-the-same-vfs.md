---
title: "Real Linux, same /Home: starting the kernel behind the same terminal"
date: 2026-06-10T02:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01CouVJxZ7AyijnLKDuGu9FM
pr: https://github.com/codebutler/yore/pull/93
tags: [linux, 9p, wasm, terminal, vfs, architecture, pr-stacking]
summary: >
  Terminal V2 is an actual Linux kernel compiled to wasm, with pc's filesystem
  mounted over 9P, behind the terminal app V1 already uses. The build strategy
  mattered as much as the design: test the protocol before the kernel exists.
---

V1 of pc's Terminal is a JS shell supervisor driving WASI binaries, and it works
by carefully engineering around the fact that WASI has no `fork`. V2 removes the
problem instead: **a real Linux kernel**, compiled to wasm as an architecture
port rather than an emulator, where `fork`, `exec` and `clone` simply exist.

The two design commitments that make it more than a curiosity:

**pc's VFS is mounted into Linux over 9P.** The kernel's in-tree `v9fs` client
talks to a **JS 9P2000.L server** backed by `vfs.*`. So `ls /Home` inside Linux
lists the same files Filer shows — not a copy, not a sync, the same records. A
guest OS operating directly on the desktop's own filesystem is the entire point.

**It reuses the V1 terminal app.** The Linux console is just another
`TerminalSession` backend, so the same window, the same xterm/Ghostty renderer,
the same tabs. The seam drawn during V1's design pays off immediately: V1 and
V2 are alternative backends, not competing apps.

The launch behaviour follows pc's app model rather than inventing one. Opening
Linux starts the kernel as a **background service** with a tray icon — an
idempotent singleton that survives all its windows closing, because booting a
kernel is expensive — and opens a terminal window onto it. Relaunching gives you
another window on the same kernel. The tray menu offers New Terminal and Shut
Down. That's exactly how a service-backed app is supposed to behave here, and
getting it right from the start avoids the usual "why is there a second kernel"
bug.

## Building what can be tested where you are

The most useful strategic call came early and had nothing to do with Linux:
*keep going with what you can test here first.*

The kernel needs a whole toolchain and a browser to run in. But the design doc
had already identified the piece that's fully testable **headless, with
`bun test`, with no kernel at all**: the 9P2000.L protocol codec, the
VFS-backed 9P server, and a fake in-JS transport, exercised against a seeded
VFS.

That's a substantial, load-bearing chunk of the system — and it's pure logic
over a well-specified wire format. Building it first means that when the kernel
does boot, a whole class of "is it the protocol or the kernel?" questions is
already answered.

Choosing work by *what the current environment can verify* rather than by
architectural order is one of those habits that repeatedly turns out to be
faster.

## A stack, not a boulder

The other process decision: **create a PR stack and keep stacking.** V2 is
enormous — kernel integration, protocol server, userspace, terminal backend — and
a single branch would be an unreviewable wall by day two.

Stacked PRs keep each piece reviewable, let the protocol work land while the
kernel work is still in flight, and mean a problem in one layer doesn't block
merging the layer beneath it. For a multi-day epic driven partly by agents, it
also gives each unit a place to be finished rather than perpetually in progress.

## What I'd tell the next person

- **Removing a constraint beats engineering around it — if you can afford the
  substrate.** V1 works hard to fake `fork`; V2 has `fork` because it has a
  kernel.
- **Mount the real filesystem, don't sync a copy.** 9P over the existing VFS is
  what makes the guest part of the desktop instead of a sandbox next to it.
- **Design the seam once, then reuse it.** `TerminalSession` made "a Linux
  kernel" a backend swap rather than a new app.
- **Start with the part your environment can test.** The 9P codec and server
  needed no kernel, no toolchain, and no browser — and they're the layer
  everything else depends on.
