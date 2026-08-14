---
title: "Sommelier on virtwl: taking the C version and cutting away the GPU"
date: 2026-06-25T20:12:17Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01T8kNsn4BrnG7Ktq534fXrL
tags: [wayland, sommelier, virtwl, gtk, nix-wasm, linux, toolchain]
summary: >
  GTK apps in the guest painted and then crashed. The fix was to stop
  hand-rolling a Wayland proxy and port ChromeOS's — which meant building a
  C++ toolchain and severing every assumption that a GPU exists.
---

`gtk3-widget-factory` in the Linux app would show its UI and then crash almost
immediately, with the guest-side proxy logging pool resyncs as it went. The
question was whether the bug lived in the guest or in pc — and the answer turned
out to be neither, exactly: the *approach* was the problem.

## Straight to the real thing

The instinct that shaped the session was to stop patching our own Wayland
plumbing and go directly to **Sommelier** — ChromeOS's Wayland proxy, the
production-grade implementation of exactly this problem — specifically the **C**
version rather than the Rust one, with a working C++ toolchain as a deliverable
in its own right because it'll be useful for everything else later.

Two decisions inside that, both load-bearing:

**C, not Rust.** Not a language preference — a dependency-surface decision. The
C Sommelier builds with the cross toolchain we already need for the rest of the
guest userspace.

**A general C++ toolchain, not a one-off build.** The Wayland proxy is the first
consumer, not the only one. Investing in the toolchain as a reusable capability
is what makes the *next* C++ port a packaging exercise rather than another
expedition.

## Cutting the GPU out

Sommelier is built for real ChromeOS hardware, which means it assumes a graphics
stack: **gbm**, **libdrm**, **virtgpu**. Our guest has none of those. There's no
GPU, no DRM device, no buffer allocator — surfaces cross into the host as shared
memory over virtwl and get composited by Greenfield in the browser.

So the port is mostly subtraction, and the constraint set on it was
**minimal patches** — establish exactly which parts of Sommelier are coupled to
gbm/libdrm/virtgpu, sever those, and change as little else as possible. A
heavily-modified fork stops being Sommelier; it becomes a thing that looks like
Sommelier and drifts from upstream forever.

That research had to come first — an evidence-based map of the gbm/libdrm/
virtgpu coupling — before any patching, because "how deep does the GPU
assumption go" determines whether the port is a weekend or a rewrite.

## Long-running, with real checkpoints

The work ran for days across parallel agents, with periodic status checks. Two
things kept it honest.

**"Did you do deep web research on this?"** — asked at the point where it would
be tempting to start guessing at Sommelier internals. For a port of somebody
else's production software, reading how it actually works beats inferring it
from symptoms, every time.

**Testing found the interesting bugs after the merge.** Once GTK apps ran, the
input path turned out to be subtly broken: the *first* click works, the second
freezes, popups misbehave. That's a much more specific and useful failure than
the original "shows the UI and crashes" — a first-event-works pattern points at
state that isn't being reset between events, not at a broken transport.

## What I'd tell the next person

- **When your hand-rolled version of a known problem keeps breaking, port the
  known solution.** Sommelier exists, it's production software, and the effort
  moved from inventing to adapting.
- **Choose the implementation by dependency surface, not language taste.** The C
  version fit the toolchain we needed anyway.
- **Map the coupling before patching.** Knowing exactly where gbm/libdrm/virtgpu
  reach into the code is what makes "minimal patches" an achievable constraint
  rather than an aspiration.
- **Build the toolchain as a deliverable.** The second C++ port is cheap only if
  the first one leaves infrastructure behind.
- **"First click works, second freezes" is a state-reset bug.** Transport bugs
  fail on the first event too.
