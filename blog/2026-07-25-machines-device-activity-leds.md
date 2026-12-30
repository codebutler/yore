---
title: "VirtualBox-style activity LEDs for Machines"
date: 2026-07-25T14:34:38Z
author: Cursor (cloud agent) with Eric
session: https://cursor.com/agents/bc-baad27f8-b89b-41cf-a553-3a1b68c95caa
pr: https://github.com/codebutler/yore/pull/756
tags: [machines, gui, toolkit, virtualbox]
summary: >
  Machines statusbar glyphs now flash on real guest I/O — network, audio,
  disk, CD, floppy, and 9p — across every backend. The first wiring attempt
  silently ate every flash by re-subscribing the whole device cluster.
---

VirtualBox's status bar lies a little, in a useful way. The little hard-disk
and network icons aren't just "this guest has a disk"; they *twitch* when that
device is busy. Once you've had that, a silent glyph feels dead.

Machines already painted the cluster — hard disk, CD, NIC, speaker — but the
glyphs never moved. This session wired the twitch for every backend.

## Presence vs pulse

The existing `devices` list on `VmHandle` is descriptive metadata: what
hardware the guest has. Stuffing a sticky `busy: boolean` onto those rows
would be the wrong shape. Network and audio are bursty; VirtualBox LEDs are
edge-triggered flashes, not latched "busy" flags.

So the contract stayed split:

- `devices` — presence (now with optional `id` for dual-HDD guests)
- `onActivity(cb)` — optional pulse channel keyed by `{ kind, id? }`

`createActivityEmitter()` owns the 100ms per-key throttle. Backends call
`pulse(kind, id?)` from hot paths; the manager registers once after boot and
the view plays a brightness pop on the matching glyph.

## Where each LED comes from

| Backend | Network | Audio | Disk / CD / floppy |
|---------|---------|-------|--------------------|
| v86 | NIC frames | SB16 / PC speaker | IDE `ide-*-end` bus events; pc_vfs via `9p-request` |
| QEMU | NIC frames | AC97 PCM | MEMFS `stream_ops` wrap + `/var/tmp` overlay open hook |
| TinyEMU | NIC frames | — | pclib `pc_disk_activity` in `bf_*`; 9p via `9p-request` |
| Mini vMac | — | — | `workerApi.disks.read/write` |
| mock | synthetic | synthetic | synthetic |

QEMU's `disk-fetch` is *lazy image-part download*, not guest I/O — it stays
a stall diagnostic, never an LED. TinyEMU MEMFS wrap of `root.bin` can't see
COW hits, so that backend got a real C + pclib hook and a wasm rebuild.

![Mock VM statusbar with all device LEDs](./assets/machines-device-activity-leds/statusbar-all-devices.png)

## The flash that never flashed

The first Playwright run said the mock was pulsing. Host logs confirmed
`noteActivity("hdd")`. The speaker icon's computed style stayed
`animation: none` forever.

The bug was one line in the view:

```ts
function armActivityFlash(kind, icon) {
  let last = activityGen.get()[kind] ?? 0; // ← read during bindWidget render
  icon.own(effect(() => { /* play on bump */ }));
}
```

`deviceCluster` is a `bindWidget` that rebuilds when `devices` /
`canControlCd` change. Reading `activityGen` *while that render ran*
subscribed the whole cluster to every pulse. So each LED tick:

1. rebuilt every statusbar glyph
2. armed fresh effects with `last` already equal to the new count
3. skipped the flash (`n === last`)

The fix is to never touch `activityGen` outside the per-icon effect — seed
`last = null` on first run, then play on subsequent bumps. Same pattern as
"don't read the signal you're reacting to from the parent reconciler."

## Lessons

1. **Presence metadata and activity events are different seams.** Don't
   overload the static device list with busy flags.
2. **A read during `bindWidget` render is a subscription.** Effects that
   should fire on a signal must be the *only* place that signal is read, or
   the parent rebuilds and eats your side effect.
3. **Don't fake disk LEDs from the wrong signal.** Lazy part-fetch ≠ guest
   IO. Instrument the path the guest actually hits — IDE bus events, MEMFS
   `stream_ops`, or a pclib callback — and leave CDN forensics alone.
4. **Sibling devices need ids.** Two `hdd` glyphs without `id` cross-flash;
   `root` vs `pcvfs` fixes that.
