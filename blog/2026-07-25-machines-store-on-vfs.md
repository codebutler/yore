---
title: "Machines Lives in the Filesystem Now"
date: 2026-07-25T15:07:34Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-03339f72-e795-48c1-a878-688439efe77a
pr: https://github.com/codebutler/yore/pull/757
tags: [machines, vfs, storage]
summary: >
  VM metadata and RAM snapshots leave the private cb-machines IndexedDB
  and become ordinary files under /Home/Library/Machines/vms — the next
  step after openWrite toward VirtualBox-style persistence.
---

After `openWrite` landed (#754), the next smell was obvious: Machines still
kept its library in a private IndexedDB named `cb-machines` — one store for
VM rows, another for opaque save-state Blobs. Base OS images already lived
in the VFS. Snapshots and `vm.json` did not. Filer couldn't see them; trash
couldn't touch them; the next feature (persistent disks) would have grown
yet another side channel.

## The cutover

```
/Home/Library/Machines/vms/<id>/
  vm.json      # name, backend, profile, overrides, timestamps
  snapshot     # optional save-state Blob (whole-file replace)
```

Same API surface (`listVms`, `createVm`, `saveSnapshot`, …) so the manager
didn't need a rewrite — only the backing moved. Delete VM = `moveToTrash`
on the folder. Empty snapshots (TinyEMU's "nothing to save") clear the
file instead of storing a zero-byte blob. On first access we
`deleteDatabase("cb-machines")` with no migrate: toy posture, same as the
Chirp cutover.

## Why not openWrite for snapshots?

Snapshots arrive as one finished Blob from `handle.saveState()`. That's a
whole-file replace, not a streaming download — plain `vfs.write({ blob,
versioning: false })` is the right call. `openWrite` stays for things that
grow (image downloads, and later maybe overlay journals).

## What's still missing

Persistent *disks*. Save-state still couples "what was in RAM" to "what
the guest wrote to the drive" for v86; QEMU's session COW overlay still
evaporates. The folder layout leaves a natural home for the next file:

```
vms/<id>/disks/hda
```

That's the wave after this one.
