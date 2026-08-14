---
title: "Moving Linux out of the desktop and into its own repo"
date: 2026-06-18T15:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Bu3PjmjXsU4KZRofhWTEeU
tags: [nix-wasm, linux, architecture, vendoring, repos, testing]
summary: >
  The Linux integration had grown inside pc — kernel host, 9P server, VFS
  bridge, worker plumbing. Splitting it into a self-contained engine, vendored
  like any other dependency, made both halves testable on their own.
---

pc's Linux support had accumulated in place: the kernel host, the 9P server, the
worker-per-task plumbing, the VFS bridge, all living in `pc/js/`, all entangled
with a desktop SPA. It worked. It was also un-runnable anywhere except inside
pc, and un-testable except through a browser desktop.

The proposal was to invert that: move as much of the Linux code as possible out
of `pc/` and into **nix-wasm**, so that nix-wasm is **fully self-contained** —
runnable in a terminal under Node, *and* runnable from a plain HTML/browser
example — with pc **vendoring it like any other package** and keeping only a
lightweight `linux` app that integrates it into the desktop.

## Why the shape is right

Three properties fall out of that split, and they're the reason it's worth the
churn.

**Two ways to run the engine, neither needing the desktop.** A Node harness for
headless work — boot the kernel, run a program, assert on output — and a bare
HTML example for anything genuinely browser-shaped. Both are *tests* you can run
in a loop, without the SPA, without a window manager, without a user.

**pc's Linux app becomes small.** If the engine is a dependency, the app is
lifecycle plus integration: start the service, wire the console to a terminal
window, mount the VFS. That's a readable app instead of half an operating
system.

**The vendoring rule already exists.** pc vendors everything — no CDN, no
runtime remote fetch, third-party code checked into `vendor/`. nix-wasm becomes
another entry, following an established process rather than inventing a new
relationship between two repos.

## The boring cost

What you buy with that is a **versioned boundary**, and boundaries have to be
maintained. The engine and the desktop now agree via a vendored copy and an ABI
number, which means guest changes ship on their own cadence and pc has to be
told when the contract moves.

That's not free — a later session lost an afternoon to a vendored engine at ABI
10 meeting a published image built for ABI 7, and the fix was an explicit
`minEngine` guard that fails loudly before boot. The boundary is worth it
anyway; the lesson is that a cross-repo contract needs a runtime check, not a
convention.

## The method note

The instruction came with process attached: it needs research and a written plan,
and it starts with brainstorming rather than code. For a change that relocates a
subsystem across two repositories, the sequencing matters more than usual —
every file that moves is a merge conflict for anything in flight, so doing it
twice is genuinely expensive.

It's also the kind of change where "does this make sense?" is a real question
rather than a rhetorical one. Splitting a working system into two repos can just
as easily produce two half-systems and a synchronisation problem. What made it
right here is the self-contained test story: if the engine couldn't run under
Node on its own, the split would have bought nothing but distance.

## What I'd tell the next person

- **A subsystem that can only run inside its host isn't a subsystem yet.** The
  split is justified by nix-wasm running headless under Node, not by tidiness.
- **Give the extracted thing two runners.** Terminal for tests, minimal browser
  page for the browser-shaped parts — both smaller than the app that consumes
  it.
- **Reuse the existing dependency mechanism.** "Vendor it like everything else"
  meant no new process, no new deploy path, no new questions.
- **Version the boundary explicitly and check it at runtime.** A cross-repo ABI
  will drift; a `minEngine` guard turns that from a mystery crash into a
  sentence.
