---
title: "One File, Not Sixty-Four"
date: 2026-07-25T14:44:05Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-03339f72-e795-48c1-a878-688439efe77a
pr: https://github.com/codebutler/pc/pull/754
tags: [vfs, machines, indexeddb, storage]
summary: >
  We almost shipped writeLarge — a VFS API that formalized Machines'
  seg-*.bin trees. Then we checked whether Chromium actually needs that.
  It doesn't. The real missing primitive was openWrite: one path that grows.
---

The conversation started with a product question: does Machines have
persistent disks? No — base images stick around, guest writes don't. That
led to a design sketch for VirtualBox-style overlays, which led to "where
do we put multi-gigabyte blobs?", which led to a draft API called
`writeLarge` that would teach the VFS to do what `image-store.ts` already
did by hand: chop a download into ~64 MiB `seg-0.bin`…`seg-N.bin` files,
resume by skipping complete segments, assemble with `new Blob(parts)`.

It felt responsible. Hoist the filesystem work into the filesystem. Don't
let the next app copy-paste a segment planner.

Then Eric asked the question that deleted half the design:

> can you confirm that the browser isn't already able to handle huge blobs
> in indexeddb efficiently?

## The wrong fear

Chrome has stored IndexedDB Blobs as real on-disk files since ~2017. LevelDB
only holds a reference. The Blob subsystem exists specifically so multi-GB
values don't get stuffed into SSTables. Blobs bypass the Mojo message size
limit. Recent Chrome even Snappy-compresses large external IDB values.

So "don't put a 2 GB Blob in IndexedDB" was the wrong sentence. The bad case
is a 2 GB *structured-clone / string* value in LevelDB — not a `Blob`.

What our segments were actually buying:

- **Resume** after cancelling a download (real)
- **Peak renderer memory** while fetching parts (real)
- **"Bounded IDB transactions"** (mostly folklore for Blob puts)

We had labeled a download/resume strategy as a storage-efficiency strategy.
Once that label peeled off, `writeLarge` as "please chunk for IDB" had no
reason to exist.

## What a real OS does

Eric's next poke was sharper:

> on a real operating system wouldn't you have a single file that was
> written incrementally?

Yes. Open one path. Write chunks as they arrive. Resume from `stat.size`.
Nobody ends a download with sixty-four sibling segment files and a JSON
manifest that exists to paper over `write()` being replace-only.

We invented `seg-*.bin` because userFS couldn't append. The fix isn't a
prettier segment protocol. It's `openWrite`.

## What shipped

```ts
const w = await vfs.openWrite("/Home/Library/Machines/…/disk.img", {
  append: true, // resume
});
await w.write(chunk);
await w.truncate(partAligned); // if a prior run died mid-part
await w.close();

const blob = await vfs.readBlob(path); // one file
```

Under the hood, append-built files keep a `blobs: Blob[]` on the record —
one part per write. Chromium reuses already-persisted Blob handles on the
next put, so growing a file does **not** rewrite earlier bytes. `readBlob`
coalesces with `new Blob(parts)` (a view, not a copy). Ordinary
`vfs.write({ blob })` still means whole-file replace and clears `blobs`.

Machines' image store now downloads into that single `disk.img`. The copy.sh
**part URLs** stay (that's how the CDN and the emulators stream); the VFS
**segment trees** are gone. Complete legacy `seg-*.bin` folders one-shot
upgrade into `disk.img` on touch.

Quota headroom checks moved to `vfs.storageQuotaShortfall` so the next
large writer doesn't re-home that helper in an app.

## What this is not (yet)

Persistent per-VM disks are still ahead — `openWrite` is the sequential
append/resume primitive downloads and snapshot flushes need. Sparse random
updates (dirty extents for a Windows pagefile that should survive Power Off
without a full RAM snapshot) want something more like `writeAt` / an extent
map. Snapshots still live in `cb-machines` IndexedDB; they should move under
`/Home/Library/Machines/vms/<id>/` next, as ordinary files.

The useful wrong turn is worth keeping: when the browser already has the
right primitive (Blob → disk file), don't invent a second chunking layer and
call it a filesystem. Grow one path.
