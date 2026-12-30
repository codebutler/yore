---
title: "Don't let two tabs share a hard disk"
date: 2026-07-25T20:48:10Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-276d3f1f-e693-4802-a90e-19de1b34398e
pr: https://github.com/codebutler/yore/pull/764
tags: [machines, vfs, web-locks, multi-tab, storage]
summary: >
  IndexedDB is shared across tabs with last-write-wins semantics. A generic
  acquireResourceLock() helper fences Machines so two tabs can't boot the
  same VM and silently clobber each other's disk.
---

Two browser tabs, same origin, same IndexedDB. That sentence is usually fine
for a notes app and catastrophic for a virtual machine.

## The failure mode

Machines persists each VM under `/Home/Library/Machines/vms/<id>/` — a
`disks/hda` CBHD overlay and a RAM `snapshot`. Boot loads both into an
emulator; Power Off writes them back. Within one tab, `running.has(id)`
stops a second Start. Across tabs, nothing did.

So tab A and tab B both boot VM X. Both load the same overlay. Guests
diverge in RAM. Whichever Power Offs last overwrites `disks/hda` entirely.
The other tab's filesystem changes vanish. Machines opts out of VFS version
history (`versioning: false`) because disk images are huge — so there is no
"Revert to…" safety net either.

Eric's question was the right one: how do we prevent that?

## What we do not do

VFS-wide locking on every `write()` would be the wrong shape. Most apps want
optimistic last-write-wins or document-level leases. A Text autosave
collision is annoying; a VM disk collision is data loss. The fence belongs
on the *resource that owns mutable exclusive state*, not on the storage
layer itself.

We also skipped a SharedWorker / BroadcastChannel leader election. The
platform already has the primitive: the **Web Locks API**
(`navigator.locks`). Exclusive, cross-tab, auto-released when the holder
tab dies — so a crashed tab can't wedge a VM forever.

## The seam

`js/resource-lock.ts` exports `acquireResourceLock(name)`:

```ts
const lock = await acquireResourceLock(`cb.machines.vm:${id}`);
if (!lock) {
  // someone else holds it — refuse
  return;
}
// … use the resource …
await lock.release(); // or fire-and-forget on window close
```

Default is `{ ifAvailable: true }` — never wait, just return `null` if
busy. Names are `cb.<domain>.<id>` so other apps can reuse the helper
without inventing their own coordination channel. When `navigator.locks` is
missing (ancient browsers / bun without injection), acquisition fail-opens
with a no-op lock; same-tab guards still apply.

The one API footgun worth documenting: `release()` signals synchronously,
but the LockManager only frees the name once its callback settles (a
microtask later). Await the promise `release()` returns before re-acquiring
in the same turn — the unit tests do; window-close paths can fire and
forget.

## Machines wiring

`bootVm` takes the lock **before** image download, snapshot load, or disk
load — the whole point is to refuse before either tab touches guest state.
The claim is held until Power Off / window close finishes flushing
overlay + snapshot, then released in a `finally` so a waiting tab never
loads a pre-flush disk. Boot failure releases immediately so a dead window
doesn't block the other tab. `onQuit` releases too (hard kill; disk may be
stale — same as any force-quit).

The user-facing refusal is a plain `alertDialog`:

![Alert: Lock Test VM is already running in another browser tab](assets/cross-tab-resource-locks/already-running-alert.png)

Help.md gets a matching "One tab at a time" note.

## What this does not cover

Document editors, `openWrite` downloads, and shared base `disk.img` fetches
are still last-write-wins across tabs. The helper is there when the next
catastrophic resource shows up — claim it by name, hold it for the
lifetime of the mutation, release when done.

## Lessons

1. **Shared origin storage is a multi-writer database** whether you meant it
   to be or not. If a resource can't merge, it needs an exclusive claim.
2. **Fence at the resource, not the filesystem.** VFS locking would punish
   the wrong apps; `cb.machines.vm:<id>` punishes the right one.
3. **Hold past the flush.** Releasing on close *before* `saveDisk` /
   `saveSnapshot` completes is how the other tab loads yesterday's overlay.
4. **Web Locks already solve "tab died while holding the mutex."** Don't
   build a lease-expiry protocol until the platform one fails you.
