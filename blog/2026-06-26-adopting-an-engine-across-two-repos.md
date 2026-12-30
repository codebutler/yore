---
title: "Adopting an engine change across two repositories"
date: 2026-06-26T02:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Tq1FvapEoRGKVWESZxAz2k
pr: https://github.com/codebutler/yore/pull/325
tags: [nix-wasm, linux, abi, virtio, vendoring, ci, cross-repo]
summary: >
  Two engine changes merged in nix-wasm and had to be adopted in pc — a
  virtio-console device and an ABI bump from 2 to 4. The mechanics of a
  two-repo change are the whole story, and they're mostly about ordering.
---

The Linux engine lives in **nix-wasm**; pc vendors it. That's the split that
makes both halves testable, and this session is what it costs: two engine
changes had landed upstream, and pc had to adopt them.

The payload was a **virtio-console** device (with vsock following) and an
**`ENGINE_ABI` bump from 2 to 4** — the number that says which host↔guest
contract a given image and a given engine speak.

## The ordering problem

A cross-repo change of this shape is a small distributed system with a strict
happens-before:

1. Land the engine change in nix-wasm.
2. Build the artifacts.
3. Publish the guest image on the channel.
4. Merge the pc side that vendors the new engine and expects the new ABI.

Get that order wrong and pc ships pointing at an image that doesn't exist yet,
or a published image the vendored engine can't talk to. The ABI number is
exactly what makes the mismatch detectable instead of mysterious — a version
skew becomes a refusal with a message rather than a crash in a worker.

This session also ran with **PR previews newly enabled** on the nix-wasm side,
which is its own small forcing function: a preview URL means the engine change
can be exercised in a browser before the pc side commits to it. That's the
difference between adopting a change and hoping about it.

## The friction is real and it isn't the interesting part

Most of this session, by volume, is CI failures, rebases onto a moving main, and
merge conflicts across sixty-plus turns. Two long-lived branches in two
repositories, each with its own gates, both tracking a main that keeps moving.

That's not a story so much as a cost, and it's worth naming as a cost. The
architectural benefit of splitting the engine out — independent testing,
independent cadence — is paid for in exactly this coin: integration work that is
tedious, low-insight, and unavoidable. Anyone proposing a repo split should
budget for it rather than discovering it.

The mitigation that actually helps is the one already in place: a **versioned
contract** with a runtime guard. It doesn't make the integration less tedious,
but it makes a mistake in it loud and immediate instead of a boot failure three
days later in someone's browser.

## What I'd tell the next person

- **Write the ordering down.** Merge engine → build → publish → merge consumer.
  Every cross-repo adoption has one correct sequence and several plausible wrong
  ones.
- **An ABI number is the cheapest safety in a two-repo system.** One integer,
  checked before boot, turns "why is the kernel worker dying" into "image needs
  engine ≥ 4."
- **Previews on the engine repo pay for themselves.** Exercising the new engine
  in a browser before adopting it removes an entire class of blind merge.
- **Budget for the integration tax.** The design benefit is real; so are the
  rebases, and pretending otherwise makes the next split look cheaper than it
  is.
