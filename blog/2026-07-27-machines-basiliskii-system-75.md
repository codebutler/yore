---
title: "Basilisk II joins Machines — System 7.5 from Infinite Mac"
date: 2026-07-27T04:01:26Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-6cf934a1-387e-4f58-bc77-b13654b1ce02
pr: https://github.com/codebutler/yore/pull/784
tags: [machines, basiliskii, wasm, classic-mac, infinite-mac]
summary: >
  Machines gets a Basilisk II backend — Quadra-class System 7.5 beside Mini
  vMac — by borrowing Infinite Mac's Wasm port, teaching js/wasm-worker a
  second SAB dialect, then wiring ethernet→vnet, ExtFS, audio, CD-ROM, and
  clipboard (plus an ether_js MAC-filter rebuild so IP actually works).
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

## Wiring the stubs (same session)

v1 left ethernet/audio/CD/clipboard/ExtFS as intentional stubs. The follow-up
was "all of the above, clipboard too." The constraint that shapes every one of
them: Basilisk's emul loop **never returns to the worker event loop**. Guest→host
can `postMessage`; host→guest must be a SharedArrayBuffer the engine drains
when it polls (`etherRead`, `getClipboardText`, CD mailbox in `idleWait`).

| Seam | Host→guest | Guest→host |
|---|---|---|
| Ethernet | SAB ring (1522×16) + `ethernetInterruptFlag` | `postMessage` → `createNetBridge` → vnet |
| Clipboard | 10 KiB SAB, null-terminated JSON `{text}` | `setClipboardText` → `copyText` |
| CD-ROM | Control SAB + 128 MB image SAB, drained in `idleWait` | status ack |
| Audio | `audioContextRunningFlag` after canvas gesture | MessagePort PCM (s16le @ 22050) |
| ExtFS | Seed `/Home/Documents` into MEMFS `/Shared` at `preRun` | Walk `/Shared` on `stopFlag`, write back |

Ethernet had one more boss fight. Infinite Mac's `ether_js.cpp` only forwards
TX unicasts whose destination MAC starts with `0xb2` (their generated peer
prefix). Our vnet gateway is `52:54:00:…`, so every IP packet after ARP died
with `eMultiErr` before JS ever saw it. Broadcast/AppleTalk worked; DHCP
discover worked; the first unicast to the gateway didn't. No Docker in the
cloud agent, so we installed emsdk 4.0.22 (Infinite Mac's pin), built mpfr into
`/emlibs`, patched `ether_write` to stringify every destination, and rebuilt
the wasm. The patch lives at
`vendor/basiliskii/patches/0001-ether-forward-all-destinations.patch` and
`build.sh` applies it on regenerate.

One boot hang followed the I/O wiring: the Happy Mac progress bar froze near
zero. Cause was us — `enqueueAudio` posted PCM into a MessagePort during
Welcome-to-Macintosh *before* any user gesture unlocked the AudioContext.
Infinite Mac gates that on `audioContextRunningFlag`; without the gate,
`AudioRefresh` spams IRQs and extension load starves. Fix: return a "buffer
full" size and no-op enqueue until the host marks the context running; also
cap ether reads per interrupt burst and shrink the pre-allocated CD SAB
(32 MiB).

Still no SheepShaver, no RAM snapshot, no live SyncVfs ExtFS (seed/flush is the
honest MVP — The Outside World is a copy, not a mount).

## The click that froze for two seconds

After I/O landed, every mouse click stalled the page for a couple of seconds and
double-click never worked. Two bugs stacked:

1. **Clipboard on the pointer path.** We called `navigator.clipboard.readText()`
   from every canvas `mousedown` to push host text into the guest SAB. In
   Chromium that IPC regularly blocks the renderer for 1–3s — even when the
   promise is fire-and-forget — which also destroys the double-click interval.
   Fix: push the sync pc mirror (`getClipboardText()`) on click; refresh the OS
   clipboard only on canvas `focus`, never from the pointer path.

2. **Mousemove clobbering button state.** Host input acquired the UI lock per
   event and wrote `mouseButtonState = -1` ("no change") on every move. A
   pending mousedown that the emul hadn't drained yet got overwritten before
   the guest saw it — clicks dropped. Infinite Mac's pattern is an input queue
   with coalesce + `setTimeout(0)` retry: latest mouse position, at most one
   button change and one key per flush so a down+up in the same tick can't
   collapse to "up only."

After the fix, Playwright measured click wall times under 80ms and a host
`dblclick` under 130ms; double-clicking Macintosh HD / Infinite HD opens
folders again.

## Lessons

1. **Borrow the Wasm fork, not just the native upstream.** kanjitalk755 is the
   right *lineage*; mihaip's Infinite Mac branch is the right *artifact*.
2. **Don't unify SAB layouts across engines that disagree.** Parallel protocols
   are cheaper than a lowest-common-denominator that breaks both.
3. **Guest disk images carry host assumptions.** An Infinite Mac HD expects
   Infinite HD. Mount the stub; don't fight the alias.
4. **Frozen pixel histograms are a boot oracle.** When uniqueColors stops
   climbing, look for a modal — not a hung wasm loop.
5. **A blocked emul thread makes `postMessage` a one-way street.** Anything the
   guest reads mid-loop (ether RX, clipboard get, CD insert) needs a SAB — the
   same lesson as Mini vMac's disk.
6. **Filter bugs hide behind "network is stubbed".** The C++ MAC allow-list
   looked like our JS stubs were the whole story until ARP succeeded and IP
   didn't.
