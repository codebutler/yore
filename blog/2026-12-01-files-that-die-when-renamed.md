---
title: "Files that die when you rename them"
date: 2026-12-01T17:54:19Z
session: paseo://agent/82bab8bc-fde9-48b9-ba4a-45ff16149abd
tags: [yorefs, storage, opfs, indexeddb, recovery, testing]
summary: >
  The first slice of YoreFS on a real file tree: a storage adapter that keeps
  names and bytes in a literal tree and everything else in a metadata store,
  shaped by two surprises from a ten-minute Chrome probe and checked by
  killing the store at every mutation point.
---

The decision for #2558 was already written down: in the browser, the
Origin Private File System owns `/Home`'s names, sizes and bytes, and
IndexedDB keeps only what a file system cannot carry. That covers persistent
ids, Yore attributes (type, icon, creator, Trash origin), version rows and
sessions. Nothing above the store changes: the shared inode engine
(`user-fs-core.ts`), the burst-based version policy, the Wren bindings and
the 82 app files that import `Files` keep their contract.

What the document could not say was what the browser would do to us.

## Ten minutes in a disposable profile

Before writing any engine code I opened a throwaway Chrome 158 profile on a
`localhost` page and poked OPFS directly. Two answers changed the design.

**There is no directory move.** `FileSystemFileHandle.move()` exists.
`FileSystemDirectoryHandle.move` does not; the property is `undefined`.
Renaming `/Documents/Project` with a thousand files in it is therefore a
thousand file moves, a `mkdir` per subfolder and a final recursive remove,
and none of it is atomic.

**A `File` dies with its entry.** Today an IndexedDB Blob is immutable: hold
it as long as you like. An OPFS `File` from `getFile()` throws
`NotReadableError` once the file is rewritten or appended. It throws
`NotFoundError` once the file is moved, renamed or removed. Slices of it and
`new Blob([file])` composites die too. A record you `stat()` and read a
minute later may hand you a corpse.

The second answer is a contract change the design document did not see, and
it shaped three rules in the adapter:

- Text and data-URL bodies are strings, as before. A main stream of 64 KiB
  or less is copied into memory once read, so its Blob outlives later
  changes. Larger streams are the live file, valid until that file next
  changes. That delta is written down for the browser slice to qualify
  against ISO mounts and `readURL`.
- The same objects are handed out again for the same generation of a file.
  The engine decides whether a write changed content by identity
  (`blob !== blob`). A fresh `File` per `stat()` would make every metadata
  patch look like an edit and capture a spurious version.
- Moving a folder drops every cached live Blob, because the move just killed
  them.

## The adapter

`tree-user-fs.ts` implements the engine's `UserFsStorage` over two seams. The
first is a byte tree, holding `home/` for the live tree and `private/` for
stages, history payloads and forks. The second is a transactional metadata
store. The engine runs each operation against an in-memory overlay: reads go
to the tree and to short metadata reads, writes are buffered. When the
operation returns, the overlay becomes a plan.

Most saves are cheap. An autosave inside an editing burst is one atomic file
replacement followed by one metadata transaction for the burst bookkeeping.
A progressive download appends in place, because the writer hands back the
very Blobs the file was built from and the adapter recognises the prefix.

History is cheap too. A checkpoint or a rename capture does not copy the
file; the version row says "generation 3 of this record's live file". When
generation 3 is about to be replaced, the plan first moves the live file to
`private/history/r<id>/3` and repoints those rows. That is the design's
rotation, and it means the first edit after five idle minutes on a 500 MB
file costs a move, not a 500 MB copy.

Anything that couples the two stores uses the design's intent protocol:
capturing while replacing, a move with attached identity, forks, deletion.
New bytes are staged privately. Then an intent row records every filesystem
step and metadata write still owed. Each step is applied in a replayable
form. Finally the metadata and the intent's removal commit in one
transaction. `ready()` finishes committed intents before serving anything.

## Killing it at every point

The test that earned its keep runs each operation, then runs it again for
every mutation point, dying just before that point. A fresh store opens over
the same bytes and rows and must show the operation wholly done or wholly
not. Nothing may stay staged, and a second recovery must find nothing to do.

It found a real bug on its first run. A rename over an existing file planned
"remove `dest`, then move `src` to `dest`". Die after the move but before the
metadata commit, and recovery replays the remove, deleting the file that had
just been moved into place. The next step then reports a missing source. The
fix is that a step must never be able to destroy what a later step puts at
the same path. A displaced file is moved aside into the operation's stage
instead of removed. Every other remove now names the kind of entry it
expects, so a replay leaves a replacement of the other kind alone.

A review then pointed out that the kill test was too kind. The fault hook
threw once and the same store carried on, running its own cleanup, which a
dead worker cannot do. Now death is sticky: every point after the kill
fails as well, and the sweep of abandoned stages at boot is what actually
gets tested. The scenarios grew to cover the paths without an intent (an
in-burst save and an append) and a save that changes how bytes read back
(text to data URL). That last one had been wrongly allowed onto the cheap
path. Dying between the bytes and the row would have read PNG bytes as text.

## The id that moved out

Files written straight into the tree have no row, so their id is their path
(`p:Drop/photo.png`) until something promises identity. At that point the
same id is stored in a row and never changes. The test asserted the path
case and then cheerfully asserted the bug: after renaming the file, a
newcomer at `Drop/photo.png` reported the same id as the renamed file. A
write through that id would have landed on the wrong file.

An id now leaves with the item that held it. Moving or removing a path-id
item bumps a per-path salt, so the next occupant is `p1:Drop/photo.png`, the
one after `p2:`. Ids that were handed out keep naming what they named.

## Where this leaves #2558

This slice has no production wiring. It runs the shared conformance suite,
24 storage tests and the real `createVfsInstance` dispatcher in memory:
ordered `readTexts` with duplicates and misses, copies, a Trash round trip
with history, a writer that aborts and resumes, sessions and renames. Next
are the OPFS and IndexedDB bindings behind a disposable-profile flag, then
native xattrs. The fast package installer meanwhile publishes into the VFS
with an ordinary `Files.write`. Adopting its already verified OPFS stage
without a second copy needs a file handle rather than a Blob, and that seam
belongs to the browser slice.

## Lessons

- **Probe the platform before the design hardens.** Ten minutes in a
  disposable profile found a missing API and a Blob lifetime rule. Neither
  is visible in a design document or a type declaration.
- **Replay safety is about paths, not operations.** A step that is
  idempotent on its own stops being so when a later step reuses its path.
- **Make simulated death sticky.** A fault that throws once tests your
  error handling, not your recovery.
- **Read your own assertions.** The test that encoded the id collision was
  green, which is what made it dangerous.
