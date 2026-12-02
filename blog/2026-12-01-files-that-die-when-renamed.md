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

## The Blob contract, kept

The browser binding sits behind a flag (`?yorefs=tree`). It keeps live files
in OPFS under `yorefs/` and metadata in a new `yore-files` database, and it
never opens the old store. Its first real-page A/B against IndexedDB made the
probe's second answer concrete. The rest of the desktop treats a Blob from
`stat` or `readBlob` as something it may keep, and with a literal tree a kept
Blob dies with its file.

The adapter's first answer had been to read small files into memory and hand
out large ones live. Review rejected it: an arbitrary caller cannot be
classified as short-lived. A single-record read now hands out an independently
stable copy, streamed once per file generation into the browser's own
disk-backed blob store. That cost 572 ms for 304 MB in the probe, and an OPFS
rewrite does not touch the copy. A listing leaves tree Blobs out instead,
because nothing reads bytes from one. The engine's identity rule still holds:
a stable copy counts as the same content as the File it was copied from, so a
metadata patch through it is not an edit.

Internal readers get something cheaper. `openReadSource` pins the generation
it opened. While the pin is held, an overwrite, append, truncation or removal
first moves those bytes to a private name, and a rename is followed by id. A
read that races a change retries on the same generation, never a newer one.
The real check used a mounted ISO: a disc file's Blob and fresh reads survived
the ISO being renamed, replaced, trashed and removed. The old store passed the
same check.

## Making it fast enough to argue about

The first A/B was humbling: 300 note creates took 48.5 s against 4.2 s.
Every metadata read was its own IndexedDB transaction, and every path walk
re-resolved OPFS handles from the root. One tab owns a profile (#2568), so
the metadata store is now an indexed in-memory mirror that writes through. Handles
and stats are cached and invalidated exactly, because every change passes
through the tree. Creates commit their row and then write the file, with no
intent. Only the intent row, the decision to roll forward, waits for a strict
commit.

Two OPFS facts set the rest. A main-thread `createWritable({ keepExistingData
})` copies the whole file to append to it: about a second per append on a
300 MB file. Appends therefore go through a worker's sync access handle, in
place. But a small whole-file write is cheapest through `createWritable`
itself, because its swap file already makes the replacement atomic: 15 ms
against 31 ms for a worker write plus a move. After those changes an 8 KiB
autosave took 6.5–9 ms against IndexedDB's 4.6 ms, and appends matched. A
sequential burst of creates is still 5–7× slower. One small `createWritable`
costs the same whether calls are spaced or back to back; in parallel it costs
a third. That cost belongs to OPFS, not to this code, so the remedy is a
decision for the cutover, not a tweak.

Reloading the page at fourteen points during a checkpoint and a 20 MB replace
never left a torn file. The debug log showed both recoveries: an abandoned
stage swept when the kill came before the decision, an intent replayed when
it came after. A second tab taking the profile mid-loop found all 52 writes
the first tab had acknowledged, and nothing half-written.

The native half started in parallel. Yore attributes on real files go through
`getxattr` and its relatives via `bun:ffi`, and a save copies them onto its
staged replacement before the rename. A real file's icon and desktop position
now survive saves. An automated security review then pointed out that an
attribute can arrive on a file from anywhere. Only type-checked display
fields are read now, so nothing in an attribute can choose an app or an
alias target.

## Moving a download instead of copying it

The package installer already streams and verifies each disc into OPFS
scratch before publishing it. On IndexedDB the publication then copied every
byte again. On a literal tree the verified file can simply move into `/Home`.
The handoff was negotiated with the installer's owner before any code
existed:
- Ownership passes at the moment the file lands in the storage's private
  stage.
- A durable intent carries the installer's attempt id.
- A retry after a lost acknowledgement gets its receipt, never a second
  publish.
- `replaces`, the digest the installer expects to overwrite, makes the
  publish a compare-and-set.

The installer's owner then caught a hole in it. `replaces: null` was meant
to mean "nothing is there", but a user's own digest-less file compared equal
to null and would have been overwritten.

In a real Setup run with the 355 MB Atlas disc, publication went from about
7 s to 25 ms. The time from clicking Install to painted roads fell from 26.6
to 21.6 s.

## Ids that outlive a save

A standalone Mac app names a real file `real:<device>:<inode>`, and every
save replaces the inode. The backend re-pointed the id at the new inode, but
only in memory, so a document's id lasted one session in one process.
Reopen the app, or open the same file in a second app, and the document had
a new name.

The design document says to put identity in an extended attribute. Reading
the packaged app's launcher changed the plan: it never binds the attribute
calls at all, because the ScriptC build has no `dlopen`. The private
fallback was therefore the path that actually ships. Several apps run at
once, each in its own process, so the records went into one shared SQLite
file, `Yore/files.sqlite3`, in WAL mode next to the settings and identity
stores. A record names a file by device and inode, checked by birth time,
and follows the document to each new inode.

The first version was too generous, and three rounds of review took it
apart. The records also kept each document's last path. When a document's
inode was gone, the next session gave its id to whatever file now sat at
that path, on the theory that another app had saved it atomically. Copies
that carried the id attribute could claim it too, once the original was
gone. Review asked what happens when the user deletes a document while no
Yore app is running and then makes an unrelated file with the same name.
The new file inherited the old id. Any stale write by that id would have
overwritten it. A differing birth time showed the file had changed, and the
id was handed over anyway. Eight regression tests, run on a fake volume
that chooses its own inode numbers and birth times, failed on the head that
review saw.

The rule is now that an id goes back only to a file that is certainly the
one it was given to: the same inode, born at the same moment. A path, an
attribute, or the fact that nothing else claims the id do not count as
evidence. Review then asked the same question about a running session, and
main had the same flaw there. Thirteen in-session cases failed on main:
delete and recreate, with a fresh or reused inode, with and without birth
times, before and after the watcher reported it. The old id followed the
new file every time.

An atomic save by another app looks exactly like a delete and a recreate.
It now leaves the old id naming nothing, and the file, opened again by its
path, gets a new id. A new id is safe where a wrong one is not. For one
round I let a replacement that kept the document's birth time keep its id.
I reasoned that an editor's safe save keeps the creation date. Review asked
whether a birth time is evidence at all. It is not. On APFS, setting a
file's modification time earlier than its birth moves the birth back, so
two ordinary `utimes` calls gave an unrelated file of the same length the
document's birth and modification times, equal to the microsecond. A
restore from a backup does the same, and a coarse clock repeats them.

Ordinary ids carry the birth time too (`real:<device>:<inode>:<birth>`), so
an inode number given out again never matches an old id. A quick probe in a
Linux VM showed Bun reading real birth times there through statx, so Linux
now gets them as well. That leaves volumes that report no birth time at
all, where an inode number proves nothing once its file may have been
deleted. Even the file's length and modification time can match. The
evidence there is a held file. The backend keeps each file it hands out
open, up to 128 of them. While a file is held, no other file can be given
its inode number, and its link count goes to zero once it is deleted or
replaced. Renames and edits in place keep the id. A delete and a remake do
not, even with the same length, times and inode number.

The first version of that held every file a listing handed out. Review
asked two questions. What does a folder of 200 files do to an editor that is
open? Does `Promise.all` open 200 descriptors at once? The answers were that
it evicted the editor's hold, and it did open them all. So listings now hold
nothing, holds are opened one at a time, and an id that has been let go is
never held again. An automated security review spotted the last gap: a hold
re-taken later could bind an old id to whatever file had the number by
then.

Review also asked what happens to a dirty editor when another app saves the
same file. The packaged app's test harness answered it. On main, Yore's next
autosave silently overwrote the other app's save. On the strict head, the
window vanished, taking the user's unsaved text with it, because the
replacement was announced as a removal. The fix is to announce a removal
only when the path is empty. The window now stays, the other app's file
stands, and Export can still write the unsaved text elsewhere. That left
one gap in the editor: Text only logged that its save failed. The document
chrome now says so once, in a notice that stays until it is dismissed. The
window is marked unsaved, so quitting or closing asks first. For Text, the
notice offers Save a Copy, a Plain Text export of exactly what is in the
editor. The harness drives it to a second file and reads back the edited
text, and the other app's file is left intact. Page's nearest export is a
web page, which freezes theme colours and is not a Page document, so its
notice calls it an export and says what it lacks.

Review also found two bugs that a Mac could never show. APFS never reuses
inode numbers, but ext4 hands a freed number to the next temporary file. A
document saved back onto the inode number its id came from was being given
a salted `~1` id, because the session had forgotten that the id belonged to
that inode. The second bug was a broken `files.sqlite3`, which would have
failed every save and every listing in every app. Identity is now best
effort: records that cannot be read or written leave ids lasting for the
session, as they did before. Storing display fields still reports its
failure, so nothing is ever said to be stored when it was not.

## The same files, compiled ahead of time

The packaged macOS app ships as a ScriptC executable. That compiler has no
`dlopen`, so `bun:ffi` was never available to it: neither the attribute calls
nor anything else. The attribute logic moved into a core that takes four
calls. Bun binds those calls through `bun:ffi`, and ScriptC through a small
static C shim. A probe then compiled the whole file stack (real files, held
files, the SQLite records and the identity rules) and ran it under both
runtimes on disposable files.

The pinned probe compiler refused it at once (`BlobPart` is a DOM type it
lacks). The newer compiler that packaged builds use went further, and
showed that the packaged real-file path did not compile with it at all.
It had generic helpers nested in a closure, an overloaded `fs.watch`
passed as a value, and options objects that were not literals. Each one
needed a small change. The last difference was the most instructive. Every
line matched Bun except one: following a file that another app had renamed.
ScriptC's `realpath` does not resolve macOS's `/.vol/<device>/<inode>`
paths, the trick the backend uses to find a file by its inode. The shim now
asks the kernel directly (`fcntl(F_GETPATH)` on the opened `/.vol` path).
Now the two runtimes print the same lines. Each can also reopen a document
the other saved and keep saving it under the same id.

Making the types line up also exposed an old bug. A file's icon is a
`FileIcon` object, but the real-file backend only accepted a bare glyph
string, so every icon set on a real file had been dropped silently. The
tests never type-checked their arguments, so they had been passing strings.

One of those small changes was a regression, and review caught it.
ScriptC's promise `open` takes only string flags, so the held-file open
became `open(path, "r")`. That lost `O_NONBLOCK`. The path is checked to be
a regular file before it is opened, but another process could swap in a
FIFO between the check and the open. A blocking open of a FIFO then waits
for a writer forever, and holds are opened one at a time, so every later
hold would wait behind it. The old open, pointed at a FIFO, was still
blocked after three seconds. There are now two openers. ScriptC's uses
`openSync` with numeric flags, which its synchronous API accepts. Bun keeps
an asynchronous one on its thread pool. Both open without blocking and call
`fstat` on the descriptor they got, and they keep it only if it is a regular
file. Checking the path told us what was there a moment ago; checking the
descriptor tells us what we actually opened. Both return null for a FIFO in
under two milliseconds.

## Running out of room for real

Every quota failure the tree storage had been tested against was simulated.
The in-memory byte tree refuses a write that would not fit before it writes
anything. A real browser does not. Chrome's DevTools can give one origin a
small quota (`Storage.overrideQuotaForOrigin`), and the browser then enforces
it itself, so the qualification filled a disposable profile until writes
failed and injected nothing. One driver held the DevTools session for the
whole run, because the override ends with the session. It also reapplied
the quota before navigating after a browser restart, so the reopened desktop
booted still out of room. `navigator.storage.estimate()` kept reporting the
real 10.7 GB quota throughout; only the writes knew.

Most of it held. A failed overwrite left the old text and its id. A failed
Setup download left the installed disc, its receipt and its mount alone,
and an update that ran out mid-download kept version 1 installed. Every
reopen found no intents, an empty stage and a swept download folder, and
everything succeeded once space was freed.

Two things did not, and both came from the gap between the fake and OPFS.
OPFS creates a file before it writes a byte, so a create that ran out of
room left an empty file at its path. The listing then showed it as a file
nobody had made, with a path-derived id. And an append through a sync access
handle is written in 64 KiB pieces. When the handle ran out after the first
piece, that piece stayed. A 1,024-byte file became 66,560 bytes, and a retry
once there was room stored the new bytes after the stray piece: 2,163,712
instead of 2,098,176. The writer behind `openWrite` also kept a failed chunk
as if it were stored. The fixes remove the empty file and truncate a failed
append back to where it started, and the writer forgets a chunk it could not
store. The fake now leaves an empty file behind, as OPFS does. The same run
then left 1,024 bytes after the failure and 2,098,176 after the retry.

Review then found the writer fix was not enough. Two writes on one writer
could overlap: B started while A's save was still in flight, so B's save
included A's chunk. A then failed, but the file already held AB, and a
retry made it ABA. Rolling back A's chunk only helps if nothing else has
read it first. The writer now runs its saves one at a time, so each change
starts from what the previous one actually stored. The worker's append
logic moved into a module that takes the handle as a parameter, so a test
can hand it a fake that runs out of room. If cutting a failed append back
also fails, it now says so: the caller gets an I/O error naming the partial
tail instead of an out-of-space error that implies nothing was written.

## A file half made

Handing the profile from one tab to another held up. The tab giving it up
waited for its writes, and the next one read them byte for byte. Killing
the owner in the middle of creating a large file did not hold up. The
file came back as an empty tracked file, neither absent nor whole. A
create commits its metadata row first and writes the bytes afterwards,
and OPFS creates the file empty before it writes a byte. Nothing at
startup checked whether a create had finished.

The same in-memory fake had hidden this too. It ran its fault hook before
it created anything, so a killed create left no file at all, and the
kill-point test for creates passed. Once the fake made an empty file
first, as OPFS does, that existing test failed the way the browser did.

The fix is a marker, written in the same transaction as the row. It is
deleted only by its own create, after the bytes or the folder land, and
only then does the caller hear back. At startup, a marker still present
means the create was never acknowledged. Its file and row go, unless the
row has since moved to a newer generation, and a folder that exists stays,
since making one is atomic. Length is never the test: an empty file can be
empty on purpose. Creates that land together share one marker commit.

Two harness mistakes cost time. A dev server left over on the reference
port had served the candidate to both arms of the first comparison. It
showed the fix doing nothing, because the "baseline" was the fix. And
closing a tab through DevTools is not a crash: the closing page ran the
failed write's cleanup, so the timing of a kill decided the result. A
temporary gate that held one create after its row commit, plus a real
renderer crash, gave the same answer every time. On main the file came
back as a tracked empty file; with the fix it was gone. Both arms checked
the code they served first.

Review then caught the fix's own cleanup. A create that failed in-session
removed its file and then dropped the row and marker, but it ignored a
failed removal. A file that could not be removed would then outlive the
only record that would ever remove it. Now the row and marker go only
after the removal succeeds. Otherwise they stay for the next start, and a
start that still cannot remove the file keeps the record and opens the
rest of `/Home` normally. The fake had hidden this one as well. Its
`remove` threw before returning a promise, so the cleanup's `.catch` never
ran, and the old code passed a test written to catch it. OPFS rejects
instead, and the fake now does too.

Keeping the record was not enough, either. Review found the half-made file
still listed and readable, with whatever bytes had landed, until a
restart removed it. Now such a file reads as absent: no listing, path or
id lookup shows it. A change aimed at it, or at a folder holding it, tries
the removal again first and is refused with a clear error while that still
fails. The first test of a folder rename found the reason the folder case
matters. The file's row followed the folder to its new name while the
file stayed behind at the old one. A new file saved under that name was
then removed at the next start, as if it were the unfinished one. A plan
that moves or removes such a folder now retires the file first. The same
gap had a second door: a cleanup that removed the file but could not drop
the record left the record waiting for the next start, with nothing
stopping a new file from landing at its path. That path is now reserved
the same way until the record goes.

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
- **A contract includes how long a value lives.** Blob lifetime was in no type
  and no doc, and callers depend on it anyway.
- **Profile before optimizing, and keep the platform's floor in view.** A
  mirror, a few caches and one fewer stat closed most of a 10× gap. The rest
  is OPFS's per-file cost, which needs a decision rather than more code.
- **Find out which path ships before choosing the primary one.** The
  fallback was the only path the packaged app could take.
- **A metadata store is a dependency of every read.** Decide up front what a
  failing store costs. Here the answer was session-only ids, not a failed
  save.
- **An identity rule must prefer forgetting to guessing.** A path, an
  attribute or a timestamp is a hint. When the hint is wrong, a write meant
  for one file lands on another.
- **Check that the evidence cannot be forged before trusting it.** Two
  `utimes` calls were enough to fake a birth time.
- **A second compiler is a second reviewer.** ScriptC's stricter types and its
  narrower standard library found a dropped-icon bug and a `realpath` gap
  that the Bun tests had passed over.
- **A fake must fail the way the real thing fails.** A test store that
  refuses a write up front cannot show what a half-done write leaves behind,
  and a real one always leaves something.
- **Check what a baseline actually serves.** A port that answers is not
  necessarily the server you started on it.
