---
title: "Basilisk II joins Machines — System 7.5 from Infinite Mac"
date: 2026-07-27
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-6cf934a1-387e-4f58-bc77-b13654b1ce02
pr: https://github.com/codebutler/pc/pull/784
tags: [machines, basiliskii, wasm, classic-mac, infinite-mac]
summary: >
  Machines gets a Basilisk II backend — Quadra-class System 7.5 beside Mini
  vMac — by borrowing Infinite Mac's Wasm port and teaching js/wasm-worker a
  second SAB dialect.
---

Mini vMac already gave Machines a Mac Plus running System 6. The obvious next
step is a color Mac II / Quadra that boots System 7. That engine is Basilisk II
— and the Wasm port worth using is Infinite Mac's, not a fresh Emscripten
adventure against kanjitalk755/macemu from scratch.

## The lineage trap

Eric pointed at [kanjitalk755/macemu](https://github.com/kanjitalk755/macemu).
That's the maintained *native* fork. It has no browser target. The browser
port lives in [mihaip/macemu](https://github.com/mihaip/macemu) on the
`infinite-mac-kanjitalk755` branch — the same Infinite Mac lineage we already
pulled Mini vMac from. So the plan was: vendor Infinite Mac's committed
`BasiliskII.{js,wasm}` + Quadra ROM, reimplement a thin `workerApi` host, and
leave their React UI / chunked-disk service worker on the floor.

## Two SAB dialects

`js/wasm-worker/` already speaks Mini vMac's `OSGLUESC.c` input layout. Basilisk
speaks Infinite Mac's `InputBufferAddresses` — different indices, a cyclical
four-state lock (`READY_FOR_UI` → `UI_LOCK` → `READY_FOR_EMUL` → `EMUL_LOCK`),
plus `idleWait()` / `sleep(seconds)` / richer `disks.*`. Sharing one protocol
would mean lying to one of the engines. Parallel files won:
`basilisk-protocol.ts`, `basilisk-worker.ts`, `basilisk-host.ts`. Keymap and
the audio bridge stay shared.

The Mini vMac lesson still applies: the disk lives in a SharedArrayBuffer so
`saveDisk` never needs a worker round-trip (the emulator loop parks the worker
in `Atomics.wait`). At 40 MB, full-image autosave would hammer IDB, so the
worker sets bits in a dirty-bitmap SAB (4 KiB cells) and the Machines adapter
packs CBHD overlays via the existing `disk-overlay.ts`.

## The Infinite HD dialog

First boot painted a perfect System 7.5 desktop — and then a modal:

> The alias "Infinite HD" could not be opened, because the disk "Infinite HD"
> could not be found.

Infinite Mac's System 7.5 image ships with a desktop alias to their library
volume. Without that volume, Finder parks on the dialog forever (our color
histogram froze at 11 unique colors — a useful "stuck on modal" signal). The
fix was not to strip HFS metadata; it was to vendor their 5 MB
`Infinite HD.dsk` stub as a second read-only disk and emit an extra
`disk /Infinite HD` prefs line. Cold boot now lands on Finder with Macintosh HD,
Infinite HD, and The Outside World (ExtFS) all present.

![System 7.5 Finder running under Basilisk II in Machines](./assets/machines-basiliskii-system-75/finder.png)

## What we deliberately didn't ship

No SheepShaver, no Ethernet→vnet, no ExtFS↔`/Home` bridge, no CD-ROM, no RAM
snapshot, no disc-package for the 40 MB HD (vendored next to the engine —
same offline/COEP posture as Mini vMac; QEMU's vendor tree is already larger).
Those are follow-ups. v1 is: gallery tile, worker boot, dirty-block disk
persistence, Finder.

## Lessons

1. **Borrow the Wasm fork, not just the native upstream.** kanjitalk755 is the
   right *lineage*; mihaip's Infinite Mac branch is the right *artifact*.
2. **Don't unify SAB layouts across engines that disagree.** Parallel protocols
   are cheaper than a lowest-common-denominator that breaks both.
3. **Guest disk images carry host assumptions.** An Infinite Mac HD expects
   Infinite HD. Mount the stub; don't fight the alias.
4. **Frozen pixel histograms are a boot oracle.** When uniqueColors stops
   climbing, look for a modal — not a hung wasm loop.
