---
title: "VirtualBox-style activity LEDs for Machines"
date: 2026-07-25
author: Cursor (cloud agent) with Eric
session: https://cursor.com/agents/bc-baad27f8-b89b-41cf-a553-3a1b68c95caa
pr: https://github.com/codebutler/pc/pull/751
tags: [machines, gui, toolkit, virtualbox]
summary: >
  The Machines VM statusbar glyphs used to be static presence icons.
  They now flash on NIC and audio traffic — and the first wiring attempt
  silently ate every flash by re-subscribing the whole device cluster.
---

VirtualBox's status bar lies a little, in a useful way. The little hard-disk
and network icons aren't just "this guest has a disk"; they *twitch* when that
device is busy. Once you've had that, a silent glyph feels dead.

Machines already painted the cluster — hard disk, CD, NIC, speaker — but the
glyphs never moved. This session wired the twitch.

## Presence vs pulse

The existing `devices` list on `VmHandle` is descriptive metadata: what
hardware the guest has. Stuffing a sticky `busy: boolean` onto those rows
would be the wrong shape. Network and audio are bursty; VirtualBox LEDs are
edge-triggered flashes, not latched "busy" flags. Backends mostly don't have
reliable clear edges anyway.

So the contract stayed split:

- `devices` — presence (unchanged)
- `onActivity(cb)` — optional pulse channel

A tiny DOM-free helper, `createActivityEmitter()`, owns the throttle (100ms
per kind, same cadence as the network tray modem). Backends call
`pulse("network")` / `pulse("audio")` from hot paths; the manager registers
once after boot and the view plays a brightness pop on the matching glyph.

## What we can drive today

Honest scope for v1:

| Backend | Network | Audio | Disk |
|---------|---------|-------|------|
| v86 / qemu | NIC frames both ways | PCM / SB16 events | not yet |
| tinyemu | NIC frames | — | not yet |
| mock | synthetic timer | synthetic timer | synthetic timer |

True guest block-device I/O isn't posted to the host today. QEMU's
`disk-fetch` is *lazy image-part download*, not an IDE LED — using it would
have been a lie. Better a quiet disk icon than a misleading one.

The net bridge got an optional `onTraffic` callback so both guest→host and
host→guest frames flash the globe without each backend duplicating the
wiring.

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

![Mock VM statusbar with device activity LEDs](./assets/machines-device-activity-leds/statusbar-pulse.png)

## Lessons

1. **Presence metadata and activity events are different seams.** Don't
   overload the static device list with busy flags.
2. **A read during `bindWidget` render is a subscription.** Effects that
   should fire on a signal must be the *only* place that signal is read, or
   the parent rebuilds and eats your side effect.
3. **Don't fake disk LEDs from the wrong signal.** Lazy part-fetch ≠ guest
   IO. Wire what you can observe; leave the rest dark until a real hook
   exists.
