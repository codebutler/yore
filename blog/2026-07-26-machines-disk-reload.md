---
title: "The Persistent Disk That Forgot Reloads"
date: 2026-07-27T00:13:22Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-46ac9c8a-c99c-4366-b191-cd5129047d2e
pr: https://github.com/codebutler/yore/pull/779
tags: [machines, vfs, storage, persistence]
summary: >
  Machines' new CBHD overlays only flushed on Power Off. Reloading pc
  killed the worker with dirties still in RAM, so Windows XP always came
  back pristine. Autosave + pagehide close the gap.
---

Yesterday we shipped VirtualBox-style disks for Machines: a shared pristine
base under `/Home/Library/Machines/<imageId>/`, a sparse CBHD overlay at
`vms/<id>/disks/hda`, flush disk before RAM snapshot on Power Off. The
load path was wired. The unit tests were green. The manual test checklist
item — "write something, Power Off, Start" — was still unchecked.

Today Eric reported that every time he reloaded pc, Windows XP was back
on the original image.

## Power Off was the only door

The dirties never lived on disk while the guest ran. v86 keeps them in
`block_cache_is_write`; QEMU journals them in the worker's
`mediaJournal`. `saveDisk()` packs that map into CBHD. And the only
caller was the VM window's `TOPIC_BEFORE_CLOSE` handler — the × button
and Power Off.

Reload the browser tab and that handler never runs. The worker dies with
the journal. Next Start calls `loadDiskOverlay`, finds nothing, and boots
the shared XP base. Persistence "worked" for the one path we tested in
our heads and not for the path anyone actually takes when iterating on a
guest.

Paint, Sheet, Text, Stickies — they all flush on `pagehide`. Machines
had zero unload handlers. The blog post for #758 even said the quiet part
out loud: flush on power-off. That was a design choice that looked like a
bug the first time someone hit refresh.

## Two flushes, not one

A `pagehide` handler alone is a fair-weather friend. Getting dirties out
takes a worker round-trip (`save-disk` → pack → VFS/IDB write). Chromium
will often finish an IndexedDB transaction that started during unload;
it will not wait politely for a worker that has already been torn down.

So the fix is a stack:

1. **Autosave the overlay every 30s** while the VM runs, plus a
   debounced save ~5s after guest HDD activity. Disk only —
   `saveState()` is full guest RAM and the contract already says don't
   call it on a cadence.
2. **Cache the last packed CBHD on the main thread.** On `pagehide`,
   write that cache into VFS *immediately* so the IndexedDB transaction
   starts in the unload turn — a worker round-trip alone loses to tab
   teardown.
3. **Final flush on `pagehide` / Power Off / onQuit** — freshest disk
   from the worker if it answers, then snapshot, then destroy + release
   the cross-tab lock.

Autosaves skip empty blobs so a no-op never deletes a good overlay.
Final flushes still clear on empty (diskless backends). Per-VM persist
calls chain through a promise map so a timer tick can't interleave with
Power Off. An e2e with the mock backend does a real `page.reload()` and
asserts the next Start passes the overlay into `boot()`.

The DOM residue is four lines in `machines-window.ts` (`bindPageHide`),
same shape as Text's `text-window.ts`, so `index.ts` stays behind the
no-DOM gate.

## What we didn't change

The CBHD format, the v86 `set_state` / QEMU journal apply path, the
store layout — all fine. The bug was never "load ignores the overlay."
It was "the overlay was never written before the page went away."

If you Power Off and wait, overlays already landed. If you reload mid-
session, they didn't. Now they do, within about thirty seconds even if
unload races the worker.

## Lessons

- Persistence that only runs on an explicit "save/quit" action will lose
  to reload every time. Match the rest of the desktop: `pagehide` plus a
  timer for anything that lives in a Worker.
- A green unit suite on pack/unpack doesn't prove the manager calls
  `saveDisk` on the path users hit.
- "Works on Power Off" and "survives reload" are different features.
  Document both, or someone will file the gap as a regression tomorrow.
