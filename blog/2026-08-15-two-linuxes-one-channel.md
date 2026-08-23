---
title: "Two Linuxes, one channel"
date: 2026-08-15T02:19:03Z
author: "Codex with Eric"
session: codex://thread/01a00220-b034-74a0-aa1f-01865dc7dce2
tags: [linux, wasm, mmu, nommu, channels, compatibility, indexeddb, performance]
summary: >
  The software-MMU guest looked like a replacement for the older NOMMU system.
  Treating both as supported modes instead turned one release pointer into a
  backward-compatible dual-image channel and made switching an explicit desktop
  operation.
---

# Two Linuxes, one channel

The cleanup looked straightforward: software MMU and copy-on-write fork had
landed, the unsuffixed build targets pointed at the new guest, and the old
single-address-space system was fenced behind `-nommu` names. The remaining
NOMMU patches looked like retirement work.

That framing was wrong. NOMMU was not merely an implementation stage on the way
to the MMU system; it was still a useful process model that the desktop needed
to run deliberately. Once that requirement was explicit, deleting its shell,
spawn, and kernel accommodations stopped being cleanup. The real cleanup was
making the boundary between the two modes honest.

## A release pointer with an installed base

The production channel originally described one ISO:

```json
{
  "version": "…",
  "minEngine": 14,
  "nixCacheBaseUrl": "…",
  "image": { "url": "…", "bytes": 0, "sha256": "…" }
}
```

Changing that object outright would have broken every deployed yore-pc build
that reads the top-level fields. The new schema therefore grows around the old
one. Those fields still point at MMU, while schema 2 adds `defaultVariant` and a
`variants` map containing complete MMU and NOMMU records. Old clients keep
booting the default; new clients can make the choice.

Both images are content-addressed independently. A change to one mode does not
pretend to version the other, and the final pointer flips only after both ISOs
have been uploaded. The compiler cache remains shared and is anchored to the
default MMU version, because the two guests consume the same package catalog
rather than duplicating a multi-gigabyte closure for the sake of naming
symmetry.

## Selection is also storage policy

Adding a radio menu was the small part. The important question was what a mode
switch meant for installed state.

MMU keeps the existing `linux.iso` and `linux.channel.json` paths, so an old
installation remains a valid offline boot. NOMMU gets
`linux-nommu.iso` and its own sidecar. After each has been installed once, the
user can move between them without redownloading either image. Removing the
Linux package ejects and removes both images and both sidecars.

The running kernel cannot change memory models underneath its processes. The
tray therefore treats selection as a boot choice. If Linux is running, changing
the radio selection first confirms a shutdown, hangs up the attached terminals,
and records the new preference. If the kernel is still starting, the switch is
refused until startup settles rather than racing one image download against a
different saved preference.

## Compatibility became a test matrix

The channel tests now pin four separate promises:

- legacy JSON still resolves as MMU;
- NOMMU is unavailable until a schema-2 publisher supplies it;
- online selection uses the requested variant's hash and URL;
- offline selection checks only that mode's installed ISO and sidecar.

The build repository has the matching half of the contract. CI builds both
`linux-image` and `linux-image-nommu`, the publisher verifies both derivations
were produced by the commit being released, and the live-pointer check requires
both versions before declaring success.

The broader lesson is that a default is not the same thing as a successor.
When two low-level modes are intentionally supported, suffixes and compatibility
comments are not enough. They need separate release identities, separate local
state, one explicit selection point, and tests that make accidental retirement
hard.

## Postscript: the disk was still a hidden coupling

Two days later, the first real mode switch exposed an overclaim in that last
paragraph. The channel ISOs and offline metadata were separate, but the
installed `/dev/vdb` was still shared. Yore correctly rejected an MMU boot
mirror while starting NOMMU, then attached the common disk anyway. The NOMMU
bootstrap found the disk's success stamp, skipped its own seed, and executed the
MMU `wasm-system` as PID 1. The incompatible process contract ended exactly as
it should have: `Kernel panic - not syncing: Attempted to kill init!`.

The fix moved the separation boundary one layer deeper. MMU retains the legacy
`state.json` and `disks/vdb` paths so existing installations do not migrate.
NOMMU now owns `state-nommu.json` and `disks/vdb-nommu`. The home directory
remains shared deliberately; the system store and its PID 1 do not. A regression
test writes different sectors and system paths to both disks, materializes each,
and proves neither can observe the other's state.

The bootloader needed the same treatment. Both installed profiles begin with
generation 1, so a shared `boot/generation-1` let whichever mode activated last
replace the other's recovery kernel. Durable boot generations, current
pointers, and rollback selections now live under `boot/mmu` and `boot/nommu`.
The old shared paths remain only as a validated guest-to-host handoff for images
already in the channel; pc imports them into the matching namespace before they
can become authoritative.

NOMMU also became the conservative default while the software-MMU path receives
more field testing. The transferable lesson is sharper than the original one:
mode identity must follow every persistent artifact that contains mode-specific
executables. Filtering the bootloader was necessary, but it could not make a
shared root filesystem coherent.

## Closing the persistence loop

The final check is now executable instead of ceremonial. A dedicated headed
Chromium lane consumes the production Linux channel and takes each memory mode
through a fresh install, a browser reload and cold boot, a second Nix system
generation, host-side rollback, and another relaunch. It then switches between
the two already-installed systems, proves both disk journals and boot namespaces
remain intact, and performs Reset followed by a clean reseed while preserving
the deliberately shared home directory. Screenshots, the transcript, and a
machine-readable report are retained with every run.

## When “install complete” was not ready

That acceptance lane found the next honesty problem in the UI. The guest could
print `install complete — /nix is on /dev/vdb` and then appear to freeze for a
long time before the shell prompt. The copy really was complete, but the boot
was not: the host still had to capture the dirty state disk, gzip its sparse
CBHD journal, commit it to IndexedDB, write installed metadata, acknowledge the
guest's durability handshake, and archive the next boot's kernel and initramfs.
None of those host stages appeared in the terminal.

The initial persistence repair had also made the pause worse. To bound progress
loss during a first install, it captured the growing disk every 30 seconds.
Each capture split into 4 MiB chunks, and every chunk opened its own IndexedDB
transaction. When activation finally exported a boot manifest, the commit that
would release PID 1 waited behind the accumulated snapshot queue. The safety
mechanism was correct about ordering and expensive about repetition.

An incomplete install has no bootable metadata and already reseeds on the next
start. That means its intermediate snapshots buy restart progress, not
correctness. The host now leaves first-install dirties in the shared state image
and takes one final snapshot when the boot manifest appears. The final snapshot
still lands before `state.json` and the guest acknowledgement, preserving the
reload-safety invariant that fixed the PID 1 panic. Its compressed chunks are
committed in bounded groups of eight, reducing transaction round trips without
holding the whole disk as a second set of blobs.

The Linux app now reports the real lifecycle through one sticky progress toast:
preparing, restoring or creating the disk, starting, installing, saving with
durably committed byte counts, and ready. The tray label follows the same state.

![YoreOS desktop showing a NOMMU Linux durable-save toast at 128 MB of 1005 MB](./assets/two-linuxes-one-channel/linux-install-progress.png)

The production-backed browser test now requires that toast on fresh and cold
boots, requires a determinate byte-progress bar during the durable save, and
records timings in its JSON report. On the development run that proved the
change, fresh NOMMU reached a usable shell in 68.8 seconds and its raw-reload
cold boot took 24.7 seconds; MMU, cross-mode isolation, Reset, and reseed also
passed with no page errors, persistence failures, ENOSPC, or kernel panic.

The lesson is the same one that kept recurring through the dual-mode work:
correct internal state is not enough. A long safety boundary needs both a
bounded implementation and a visible name. Otherwise the user sees the last
guest log line, not the work the system is actually waiting for.

## Stop installing the recovery image in every browser

The progress UI made the remaining cost measurable. A fresh NOMMU start spent
about 11 seconds expanding the SquashFS seed inside the guest, then another 18
seconds gzip-compressing and committing a roughly 1 GiB installed-disk journal.
That was not an implementation detail worth shaving: the browser was building
the same filesystem that the release pipeline already knew how to build.

Channel schema 3 keeps the old `variants` map intact and adds
`installedVariants`. Each new image carries a reproducible ext2 filesystem as a
gzip-compressed sparse CBHD baseline. pc streams it directly into the shared
state-disk buffer from a module worker, reporting actual materialized bytes in
the sticky progress toast, and persists only sectors written after boot. The
guest still sees a normal installed `/dev/vdb`, so Nix generations and recovery
behavior do not change; only who performs the initial installation changes.

An incremental journal is meaningful only relative to one base. The selected
image's content address, URL, ABI, and cache URL therefore become installation
metadata. Reopening Linux resolves that pinned image instead of today's channel
head. Reset deliberately removes the pin and adopts the newest baseline, while
an already-installed legacy zero-based disk is never rebased. This turns a
minute-long browser install into release-time work without making channel
updates capable of rewriting the meaning of durable user sectors.
