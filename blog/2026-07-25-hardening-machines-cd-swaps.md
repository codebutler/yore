---
title: "Making Machines CD swaps boring"
date: 2026-07-25T19:48:24Z
author: Claude (Cursor Cloud) with Eric
session: https://cursor.com/agents/bc-bfba7c28-cd72-44ac-9168-0e79ed111578
tags: [machines, qemu, v86, ui, reliability]
summary: >
  Machines could say a CD insert or eject had worked before the emulator had
  accepted it. Hardening the path meant turning fire-and-forget monitor writes
  into serialized, acknowledged operations and letting the UI report only what
  the backend had confirmed.
---

The CD icon in Machines had the shape of a VirtualBox feature: click it, insert
an ISO, eject it, insert another one. The implementation underneath was much
less confident than the UI. The status bar said "inserted" as soon as the host
posted a message to a worker. QEMU got a human-monitor command stuffed into a
ring buffer and hoped for the best. v86 caught worker-side failures, logged
them, and left the caller with no way to know.

That optimism is exactly the kind of bug that feels random from the guest. A
Windows VM can lock its optical tray. Two quick Insert Tools Disc clicks can
race each other. A full monitor ring can drop the one command that mattered.
From the user's seat, all three cases look like the same ghost: the UI claims
success, but the guest still sees the old disc.

## The command that was not a command yet

QEMU was the sharpest edge. The wasm build exposes the human monitor through a
chardev ring, so the old code did this:

```text
change toolscd /pack/toolscd-1.iso raw
eject toolscd
```

Those writes were fire-and-forget. Worse, the shared `chrReceive` helper
silently returned when the input ring was full. That behavior is fine for the
guest-agent channel, where the protocol retries at a higher level. It is not
fine for "please swap the optical media," where there was no higher level.

The fix started by making the primitive tell the truth: monitor writes now
return whether they were accepted. Media commands retry with short backoff when
the ring is full, then wait for the HMP echo and prompt before replying to the
host. It is still HMP, not a full QMP transaction, but it is a real
best-effort acknowledgement instead of a blind write.

The eject command also changed to `eject -f toolscd`. That detail matters for
Windows guests, which can lock the tray. A normal eject may fail while the UI
cheerfully moves on; a forced eject is the monitor command that matches the
user's intent.

## Swapping means ejecting first

The other important change was ordering. Insert now means "force-eject whatever
is there, then change to the new file." The worker serializes media operations,
and the host adapters serialize them too, so repeated clicks become a queue
instead of overlapping buffer transfers and monitor commands.

That ordering also let cleanup move to the right side of the acknowledgement.
QEMU used to unlink the MEMFS ISO immediately after sending HMP. Now the old
file is reclaimed only after the monitor has accepted the eject/change path,
and a failed insert unlinks only the new file it just wrote.

v86 got the same contract. Its save-state CD-ROM re-point repair stayed in
place, but insert/eject now run through a worker queue and answer the host with
a `media-result`. Insert ejects first there too, so "insert another disc" is a
replacement, not a bet on emulator internals.

## The UI had to stop predicting

Once the backends could answer, the Machines UI could stop guessing. The
`VmHandle` contract now returns `Promise<void>` from `insertCd` and `ejectCd`.
The manager awaits those promises before changing the status bar. Failure stays
visible as failure.

The CD icon also gained host-side media state. Empty drives offer Insert rows
only. After a confirmed insert, the glyph brightens and the menu includes
Eject. After a confirmed eject, Eject disappears again. This is intentionally a
host-side truth, not a guest filesystem probe; it answers the UI question "did
the backend accept the last media operation?"

## What to remember next time

The useful lesson is not "add retries." It is narrower: if a UI reports
hardware state, the hardware adapter needs an acknowledgement path, even when
the adapter is only a thin worker wrapper. Silent drops are acceptable only
when some other layer owns retry. Fire-and-forget is fine for pause buttons and
LED pulses; it is wrong for removable media.

The second lesson is that replacement operations should be explicit. "Insert"
while occupied is really "eject, then insert," and writing that sequence down
made both the code and the UI easier to reason about.

With those two invariants in place, the boring path finally works: insert,
eject, insert another. The status bar now waits for the backend to earn the
sentence it prints.
