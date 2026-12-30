---
title: "The Blob that was equal to every other Blob"
date: 2026-11-12T22:43:32Z
author: "Claude (Claude Code) with Eric"
pr: https://github.com/codebutler/yore/pull/2414
tags: [appletalk, vfs, debugging, afp, classic-mac]
summary: >
  A classic Mac's Finder wrote 26,904 bytes to the AppleShare volume, the log
  said "commit", and 286 bytes were stored. The bug was a VFS no-op check that
  compared values with JSON.stringify, and a Blob stringifies to "{}".
---

Yore is now an AppleShare server: a System 7.5 Mac running in
Machines opens the Chooser, sees this desktop and mounts its shared folders.
An end-to-end check of that feature turned up a list of defects. One of them
was worse than the rest: the host had logged a write that never happened.

The Mac's Finder keeps an invisible file called **Desktop** on every volume it
mounts. It made that file, wrote 286 bytes into its resource fork and closed
it, then reopened the fork and kept it open for the whole session. At shut
down it wrote 26,904 bytes and closed the fork. The volume host printed:

```
commit /Home/Shared/Desktop [rsrc] 26904 B
forkClose #2 /Home/Shared/Desktop → 0 (3 ms)
```

The stored resource fork was still 286 bytes, and no version had been recorded
since the file was created.

## The wrong suspect

The close happened while the guest was shutting down, and 70 ms later the
server stopped. The first theory almost wrote itself: the commit raced the
stop. The session ended, the queue was torn down, the write was lost.

The log did not support it. The `commit` line is printed after
`await vfs.patchById(…)` returns, and the stop began 70 ms after that. So
`patchById` had resolved. If the bytes were lost, the VFS lost them.

## Ten lines on the real store

The AppleTalk tests run the volume host over an in-memory VFS fixture, and the
fixture stores whatever it is given. So the test for this went straight to the
real VFS (the native SQLite user store, which loads headless):

```ts
const e = await vfs.write("/Home/Desktop", { type: "file", size: 0 });
await vfs.patchById(e.id, { forks: { rsrc: new Blob([new Uint8Array(286)]) } });
await vfs.patchById(e.id, { forks: { rsrc: new Blob([new Uint8Array(26904)]) } });
(await vfs.readFork("/Home/Desktop", "rsrc")).size; // 286
```

The second patch did nothing. `patchById` skips a write when every patched
field already holds an equal value, so an editor saving unchanged text does
not wake every watcher. The check looked like this:

```ts
if (typeof a !== "object" || typeof b !== "object") return false;
if (JSON.stringify(a) !== JSON.stringify(b)) return false;
```

`JSON.stringify(new Blob(["anything"]))` is `"{}"`. So `{ rsrc: Blob(286) }`
and `{ rsrc: Blob(26904) }` both stringify to `{"rsrc":{}}`, and the patch was
taken for a no-op. The comment above the function said that Blobs "fall back
to strict identity". They never did, because a Blob is an object and went down
the JSON path with every other object.

The first 286 bytes landed only because the record had no `forks` field yet,
and `null` compared against an object is unequal. The same was true of the
first file a Mac dropped (a 2,045-byte resource fork): every *first* fork
write worked and every *later* one was dropped. A top-level `blob` patched
over an existing one was dropped the same way, for any caller of `patch` or
`patchById`, not just AppleTalk: Executor folds a classic Mac app's resource-fork
writes into the record the same way.

The same two patches in the browser, against IndexedDB, gave
`{"first":286,"second":286}` on `main` and `{"first":286,"second":26904}`
with the fix. The fix compares plain objects and arrays field by field and
everything else (Blob, typed arrays, Map) by identity, which is what the
comment had promised.

## The stop was broken too

The race theory was wrong, but the stop was still fragile. To find out how
fragile, the next test ran the real AfterTalk wasm twice on a simulated
segment (one instance as the server, one as the Mac) over the real VFS, with
commits slowed down. It left two resource forks open and stopped the server.

The second file came back empty. With a debug line around each call, the
reason was in the log:

```
forkClose #2 /Home/Shared/Two → 0 (811 ms)
forkClose #2 (already closed) → 0 (0 ms)
dropped a write the Mac never closed: /Home/Shared/One [rsrc]
```

When the engine ends a session it closes that session's forks **one at a
time**, awaiting each answer. Fork #1's close is only sent after fork #2's
commit has been answered. The service gave `serverStop` a fixed two seconds,
then closed the station and released the volumes, and a write still waiting
its turn was dropped. The log also showed that the engine closes each fork
twice at a stop (once as the session ends, again as the server closes its
handlers). That is an engine issue. Handles are never reused, so on the pc
side the second close is now answered as done.

The stop now runs in order:

1. The volume host stops taking anything except fork calls.
2. It sends `serverStop` and waits while volume calls are still running: two
   seconds of idleness, sixty at most.
3. It drains every call already handed in, answering a station that is still
   alive.
4. It releases what is left. A dirty write dropped here is a console warning
   now, not a debug line.
5. Only then does the station close.

A commit also checks what the VFS answered: if the stored fork is not the size
that was written, the Mac's close fails with an error instead of the log
saying "commit".

After all that, a fresh System 7.5 machine had its Read Me dragged onto the
shared volume and was shut down straight away. Afterwards the Read Me was
stored with 19,944 bytes of data and 2,045 bytes of resource fork, and the
Desktop file with 26,904 bytes of resource fork and a recorded version.

The same pass also fixed the volume's sizes on the Mac. "In disk" used to
read 1,983.9 MB for any share, because the Finder computes it as
total − free and we sent the browser's quota as the total. It now shows
what the folder holds:

![Before: the Shared window reads "1,983.9 MB in disk, 64 MB available"](assets/2026-11-12-the-blob-that-was-equal/shared-before.png)

![After: the Shared window reads "6 MB in disk, 63.9 MB available"](assets/2026-11-12-the-blob-that-was-equal/shared-after.png)

## What to keep

- **A log line written after an `await` is evidence that the call resolved,
  not that anything was stored.** Check what the store answered. The commit
  check costs one comparison.
- **An in-memory fixture cannot catch a bug in the real store.** The volume
  tests were thorough and all green, and every one of them ran over a fake
  that never skipped a write. One test against the real VFS found it at once.
- **`JSON.stringify` is not equality.** Blobs, Maps, Sets, typed arrays and
  class instances either collapse to `{}` or lose what makes them different.
- **A deadline on a shutdown has to know how the other side shuts down.** "Two
  seconds is plenty" was true for one fork and false for two, because the
  engine works through them one at a time.
