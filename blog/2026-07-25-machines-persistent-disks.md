---
title: "VirtualBox-Style Disks for Machines"
date: 2026-07-25T19:28:13Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-03339f72-e795-48c1-a878-688439efe77a
pr: https://github.com/codebutler/yore/pull/758
tags: [machines, vfs, storage, v86, qemu]
summary: >
  Guest disk writes finally persist: shared pristine base images plus a
  per-VM sparse CBHD overlay under vms/<id>/disks/hda — separate from
  RAM snapshots, for v86 and QEMU.
---

For a long time Machines had a polite fiction of persistence. Base OS
images lived forever under `/Home/Library/Machines/`. RAM snapshots came
back on Start. But anything you *wrote* inside the guest — installed a
package, saved a file, changed a setting — vanished when the window
closed. QEMU's lazy disks even advertised the lie in argv: `snapshot=on`,
a temporary qcow2 COW that died with the worker.

The model we wanted was VirtualBox's: one shared pristine base, one
sparse dirty overlay per VM, and a RAM snapshot that is allowed to be
thrown away without losing the hard disk.

## Disk ≠ snapshot

That separation is the whole design. Changing hardware in Settings used
to (and still does) discard the saved state, because a v86 snapshot is
full guest RAM tied to the old config. With ephemeral disks that meant
"also lose your install." With a durable overlay, Settings can keep
`disks/hda` and only drop `snapshot`.

Power-off order matters too: **flush disk, then save RAM**. If the
snapshot write fails or is later deleted, the hard disk still landed.

```
/Home/Library/Machines/
  <imageId>/disk.img          # shared pristine base
  vms/<id>/vm.json
  vms/<id>/disks/hda          # CBHD sparse overlay
  vms/<id>/snapshot           # RAM / device save-state
```

## CBHD

The overlay format is deliberately boring: magic `CBHD`, version, block
size, then `{ index, data }×N`. v86's async buffers already think in
256-byte dirty blocks (`buffer.get_state()` / `set_state()`); QEMU's
lazy parts are 256KB–1MB. Same container, different `blockSize`. Pure
helpers in `disk-overlay.ts` — pack/unpack, plus the v86 and QEMU shape
adapters — so bun can test the wire format without an emulator.

## v86: the API was already there

libv86's `ya`/`za`/`Ba` buffers only serialize *writes* in `get_state`.
The worker grew a `save-disk` message; the host packs that into CBHD.
On boot, if an overlay is present we set `autostart: false`, wait for
`emulator-loaded`, `buffer.set_state(…)` on the primary HDA, then
`run()`. That also covers the "Settings deleted the snapshot but kept
the disk" path — cold boot with dirties applied to a fresh base.

## QEMU: delete `snapshot=on`

The lazy MEMFS file used to be read-only on purpose: writes went into
QEMU's temp qcow2. Persistence meant making `createLazyPartsFile`
writable, COW-ing touched chunks into a journal, and packing that
journal on power-off. Whole-fetch HDAs take the same path (Blob-backed
lazy file) so small disks get the journal too. Cdroms stay read-only.
The catalog test that required `snapshot=on` for lazy hda flipped to
the opposite assertion.

## Reset Hard Disk

Settings gained a Storage section with **Reset Hard Disk…** — deletes
`disks/hda` and `snapshot`, leaves the shared base alone. help.md now
describes the shared-base / per-VM overlay story instead of "temporary
overlay for the session."

## Mini vMac and TinyEMU came along for the ride

Mini vMac never had a RAM snapshot — `saveState()` was already
`readDisk(0)` mislabelled. It now exposes that as `saveDisk()` (whole
`.dsk`, a few MB) and returns an empty RAM blob. Legacy VMs that stuffed
the disk under `snapshot` still boot; the next power-off migrates into
`disks/hda`.

TinyEMU's rootfs COW lived only in C (`sector_table`). Three small
exports (`pc_disk_dirty_count` / `export_dirties` / `apply_dirty`) plus a
rebuild let the worker pack 512-byte cells into the same CBHD format.
Apply seeds the table after `pc_vm_start` (and again after guest Reset)
so a later flush doesn't forget the previous overlay.

## Lesson

When the guest already tracks dirty blocks, don't invent a second
journaling layer — export theirs and put a boring header on it. And if
something is already persisting under the wrong name (Mini vMac's
"snapshot"), rename the seam before you grow a second store.
