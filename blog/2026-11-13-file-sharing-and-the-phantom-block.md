---
title: "File Sharing and the phantom block"
date: 2026-11-13T01:01:43Z
author: "Claude (Claude Code) with Eric"
tags: [machines, basilisk-ii, system-7, appletalk, emulation, debugging]
summary: >
  Personal File Sharing would not start in the System 7.5 guest whenever an
  extra volume was mounted. There were two causes, one per volume: a
  read-only disk the guest thought it could write to, and an ExtFS that
  reported 16 KB of storage for an empty file.
---

We want Yore to reach a classic Mac's shared folders: an AFP client talking
to the Mac's own Personal File Sharing. That needs File Sharing to start in
the guest, and it wouldn't. Sharing Setup ▸ Start ran for a few seconds and
then gave up with **"File sharing could not be enabled."** An earlier session
had found a pattern: it failed with any extra volume mounted and worked with
none. The Machines guest mounts three: Infinite HD (a small stub volume that
satisfies a desktop alias), "The Outside World" (an ExtFS volume seeded from
`/Home/Documents`), and an empty CD-ROM slot.

![Sharing Setup on main with the usual volumes mounted: "File sharing could not be enabled."](assets/2026-11-13-file-sharing-and-the-phantom-block/before-normal.png)

## Re-measure first

The old table had been taken before several fixes to this guest, and two of
its rows had never been run. So the first job was a small driver script that
makes a fresh VM, boots it, opens Sharing Setup through the Apple menu, types
an owner and a Macintosh name, presses Start, and screenshots the result. A
throwaway `localStorage` knob dropped volumes one at a time:

| Extra volumes | Result |
|---|---|
| Infinite HD + ExtFS + CD slot (the normal set) | fails |
| none | File sharing is on |
| CD slot only | on |
| Infinite HD only | fails (twice) |
| ExtFS only | fails, also with 32 MB of RAM |

The CD slot was innocent. Memory was ruled out for ExtFS by giving it twice
the RAM. That left two culprits, each with its own failing row.

## Infinite HD: a disk that lies about being writable

The worker that hosts the engine refuses every write to any disk except the
boot disk: `write()` returns 0. But the prefs file declared the volume
`disk /Infinite HD`, with no read-only marker, so Basilisk's driver told the
Mac it could write there. A trace of non-boot disk writes, now kept behind
`localStorage["yore.machines.basiliskDiskDebug"]`, showed what followed. At
mount the guest wrote the MDB and was refused. At Start, File Sharing tried to
build its database on the volume and went through about twenty writes to the
catalog, the extents tree and the bitmap, every one refused, each refusal
returned to the guest as `writErr`.

Basilisk already has the right switch. A `*` in front of a disk path in
prefs makes the drive write-protected (`disk.cpp` strips it and sets
`dsWriteProt`). With `disk */Infinite HD` the Finder draws the lock in the
window header, the driver answers `wPrErr` before JavaScript is ever asked,
and with Infinite HD as the only extra volume File Sharing started (two runs
each way). File Sharing keeps the locked volume's data on the boot disk
instead, in `Preferences:File Sharing:Infinite HD PDF`. The fix is a single
character in `buildBasiliskPrefs`, and the rule it states is about volumes,
not File Sharing: a disk the host will not write must be declared read-only.

## ExtFS: nothing fails, and it still fails

ExtFS had no refused writes to point at. Basilisk's ExtFS is a guest file
system implemented in C++, so the next step was to see the calls themselves.
Docker was available, so I built the engine (emsdk 4.0.22, Infinite Mac's
recipe) with a trace in `emul_op.cpp` that prints the selector, the result
and the name for every ExtFS call.

The first trace looked like it had found the bug. `FSMakeFSSpec` (selector
`0x001b`) fell into ExtFS's `default: return paramErr` and appeared next to
every "AppleShare PDS" operation. I implemented it, rebuilt and reran: it now
answered `noErr` and `fnfErr` correctly, and File Sharing still failed. That
was a real gap in ExtFS but not this bug, and it is not in the PR.

The full trace was more useful. File Sharing creates `AppleShare PDS` at the
volume root, writes a 512-byte data fork, builds a resource fork through the
Resource Manager, sets its Finder flags, closes it, reopens it, reads the 512
bytes back, and then **deletes it and starts again**. It does this three
times and then gives up. Every call returns `noErr`. A second guess, that
ExtFS reports `st_ctime` as the creation date and so the date drifts, was
tested by pinning the date to 0 and was also wrong.

Dumping the 512 bytes settled it. They are a B-tree header node: type
`BTFL`, node size `0x200`, **32 total nodes**, 31 free, clump `0x4000`.
32 × 512 is 16384, which is ExtFS's allocation block size. ExtFS computes a
fork's physical length like this:

```cpp
WriteMacInt32(fcb + fcbPLen, (file_size | (AL_BLK_SIZE - 1)) + 1);
```

For an empty file that is 16384, a full block that does not exist. The B-tree
Manager believed it, built a 32-node tree in the phantom space without ever
calling Allocate or SetEOF, and the host file stayed 512 bytes long. When the
file was reopened, the tree claimed more nodes than the file held, File
Sharing judged it corrupt and rebuilt it, three times.

The A/B was a single change: whole blocks, and none for an empty fork. With
it, the trace showed exactly the calls that had been missing,
`Allocate 16384` and then `SetEOF 16384`, and Sharing Setup said **File
sharing is on**. To rule out the MakeFSSpec experiment and the trace as the
cause, the shipped engine was rebuilt from the pin plus the ethernet patch
plus this patch alone (`patches/0002-extfs-empty-fork-physical-length.patch`)
and rerun with only ExtFS mounted (on), and then with the normal set (on,
twice).

![The same guest with the fix: "File sharing is on" with Infinite HD (locked), ExtFS and the CD slot all mounted.](assets/2026-11-13-file-sharing-and-the-phantom-block/after-normal.png)

## A tool that dropped lines

Midway through, one trace run showed nothing at all. The cause was the
capture, not the engine: `agent-browser console` silently dropped lines
once the trace produced a few hundred of them. Hooking `console.log` in the page and
reading the array back afterwards recovered all of it. It also meant the
earlier "the guest made only one write to Infinite HD" reading was based on a
truncated log, so it was not reported as a finding.

## What the Mac now says on the wire

With File Sharing on, the Mac checks that its names are unique with NBP
lookups (three per name) from node 1 on the startup network `0xff00`. One is
for `<Unnamed>:  Macintosh@*` (the type has two leading spaces) and then
`quadra:Workstation@*`, `quadra:  Macintosh@*` and **`quadra:AFPServer@*`**.
That last name is what an AFP client will look up. The setting survives
Special ▸ Shut Down and Start: the second boot comes up with File Sharing
already on. Users & Groups ▸ Guest ▸ "Allow guests to connect" now saves
without the Finder hang an earlier attempt ran into, and so does sharing
Macintosh HD from File ▸ Sharing…. The AFP login probe itself was not done in
this session.

One side effect is worth knowing about. The ExtFS volume is
`/Home/Documents`, so the database File Sharing keeps there, an invisible
16 KB `AppleShare PDS` with its `.rsrc` and `.finf` companions, is copied back
into Yore's Documents folder at shutdown, next to the Finder's own `Desktop`
file.

## Lessons

- **"Fails with any extra volume" was two bugs that happened to look like
  one.** Removing one volume at a time separated them. Removing all of them
  at once could not have.
- **When nothing returns an error, look at the bytes.** Every call
  succeeded, and the answer was a number in a header node that did not match
  the size of the file holding it.
- **A wrong theory is cheap to kill if you test it.** MakeFSSpec and the
  creation date both sounded right. Each cost one rebuild and one run to rule
  out, which is far cheaper than shipping either of them.
- **Check the instrument before trusting its silence.** A log that drops
  lines looks the same as a quiet system.
