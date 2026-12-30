---
title: "Yore in the Chooser"
date: 2026-11-12T21:05:56Z
author: "Claude (Claude Code) with Eric"
pr: https://github.com/codebutler/yore/pull/2413
tags: [appletalk, afp, wasm, machines, classic-mac, workers]
summary: >
  A System 7.5 Mac in Machines now finds the Yore desktop in Chooser ▸
  AppleShare and mounts its shared folders. Getting there took a Swift
  AppleTalk stack compiled to WebAssembly, a volume host over the VFS, and two
  engine bugs that only a real Finder could find.
---

Open the Chooser on a 1994 Macintosh, click AppleShare, and the list of file
servers has one name in it: the desktop the Mac is running inside.

![The System 7.5 Chooser listing LOFT-MACHINE-2 as an AppleShare file server](assets/yore-in-the-chooser/chooser.png)

That is the whole feature. A classic Mac in Machines sees Yore as an
AppleShare server under its computer name, logs in as Guest, and mounts every
folder Settings ▸ YoreNet ▸ File Sharing shares. It is the kind of thing that
should have existed — the browser desktop and the emulated Mac on the same
Ethernet, speaking the protocol the Mac already knows — and it took one day.

## The pieces that already existed

Three earlier pieces of work made this a day and not a month:

- **AfterTalk**, Eric's AppleTalk + AFP stack in Swift, had just gained a
  WebAssembly "embed": a WASI reactor with an ABI of length-prefixed binary
  records. The embedder hands it Ethernet frames and answers its *volume
  calls*; it never touches a file itself. Its two-station Node proof passed
  24/24.
- **vnet**, the desktop's virtual LAN, had just gained `addHostPort`: one
  bridge port reserved for a station that runs on the host. The bridge reads
  no ethertype; AppleTalk frames are just frames.
- **Machines' Basilisk II** had just stopped hanging on a cold boot and
  started keeping its parameter RAM.

The pc side was a typed loader (no generated glue, the way Wren's is), a run
loop, a module worker, a page-side volume host over the VFS, a service that
decides when to run, and one line in Settings.

## The run loop has one rule

The engine's README has a sentence that shapes everything: *never call into
the module from inside an import*. So the station pump is a turn machine.
Imports only push onto queues; a turn hands in queued frames, volume replies
and requests, calls `at_poll()` while it says there is work (within an 8 ms
budget), takes the responses its events announced, and then schedules itself
by what `at_poll()` returned — milliseconds to the next timer, `0` for "more
work", `-1` for "idle until the next input". No busy loop, and an idle server
asks to be woken in 28 seconds.

The same pump runs inside the worker and inside `bun test`, which made the
most useful test cheap: load the real `aftertalk.wasm` twice, join the two
instances with a ten-line switch, make one the server (with the real volume
host over an in-memory VFS) and drive the other with the module's own client
ops. Discover, log in, list, read across many packets, write a resource fork,
rename, delete. That test caught the first real mistake before a browser
was ever opened: the engine's client sends `'Folder/Inside.txt'` as one
string, while a real Mac sends NUL-separated pathnames and may put a `/` in a
file name. The host now treats `/` as a separator only when no entry has the
whole name.

## The first time in the Chooser

Booting System 7.5, setting AppleTalk Active by hand (the stock disk turns it
off at startup — a prepared disk image is separate work), clicking AppleShare:
the name was there on the first try. Guest login, the volume list, the
volume on the Mac's desktop, a Finder window with the right names. Copying a
text file to the Mac's disk read exactly 50 bytes and Get Info agreed.

Then the Finder did something nobody had written down. On mount it asked for
`.Timbuktu Host`, then `VM Storage`, then sent AFP command `0x30` —
FPOpenDT, the desktop database — which the engine does not implement. So the
Finder fell back to what a 1990 Finder does on a volume without one: it
**created a file called `Desktop` in the user's shared folder** and started
writing its icon cache into the resource fork. Thirty seconds per write.

## Thirty seconds per write

The thirty seconds turned out to be the interesting bug. Copying a 20 KB
SimpleText document onto the volume stalled, and the trace said why in its
offsets:

```
forkWrite #4 @0+4608
forkWrite #4 @562+4046      (30 s later)
forkWrite #4 @1140+3468     (30 s later)
forkWrite #4 @1718+2890     (30 s later)
```

Each FPWrite moved one ATP packet. What the trace showed directly: the
first Write handed the host 4,608 bytes in 133 ms, the reply went out, and
the Mac's *next* Write arrived 30 seconds later, starting at 562. What
reading the engine's ASP server suggested as the cause (inferred, not
traced packet by packet): its WriteContinue asked the Mac for a single
response packet (bitmap `0x01`) and took the first packet to arrive as the
whole answer; it then asked *again* for the rest of the same Write, which a
classic Mac does not do for one Write — so the extra bytes were most likely
the first packet's echoes from the Mac's exactly-once cache. And no TRel was
ever sent, which fits a Mac holding each response for its 30-second release
timer before it moves on.

The fix went where the rule says it goes — the engine repo, not a pc patch:
one WriteContinue per Write, a bitmap for as many packets as the buffer
needs, packets gathered by ATP sequence number until end-of-message,
retransmission for the missing ones, TRel at the end, and the Write's reply
saying how much was written so the Mac sends the rest. The same 20 KB copy
now finishes before the progress bar draws.

## A no that broke the copy

With writes fixed, the next copy failed outright: *"couldn't be written,
because a disk error occurred."* No CreateFile had even arrived. The trace
showed the last thing the Finder did before giving up: FPSetFileDirParms on
the **volume root** — stamping the folder it was about to copy into — and
the host refusing it, because the Mac does not own the shared folder.

That refusal was principled and wrong. The engine had always acknowledged
SetFileDirParms without keeping anything; the second engine fix in this
session made it actually forward Finder info to the host (so a copied file
keeps its type and creator), and that made the host's drop-box rule suddenly
reachable for housekeeping it was never meant to judge. Now anything the Mac
does not own is acknowledged and nothing is kept; only a file the Mac itself
dropped gets its type, creator and flags stored, on the same `macType` /
`macCreator` / `finderFlags` / `forks.rsrc` fields Executor already uses.

![The Shared volume on the Mac after the copy: the dropped Read Me with its own icon, and the Finder's Desktop file now invisible](assets/yore-in-the-chooser/volume-after-drop.png)

The proof is the round trip. A SimpleText read-only document with a
resource fork went onto the volume (19,944 data bytes, 2,045 resource bytes,
`ttro/ttxt`, one VFS write per fork inside one file session, one version),
then back onto the Mac, where Get Info still reports *SimpleText read-only
document, 21,989 bytes, Version 7.5, © Apple Computer, Inc. 1994* — the
version string lives in the resource fork.

![Get Info on the copied-back file: SimpleText read-only document, 21,989 bytes, version 7.5](assets/yore-in-the-chooser/round-trip-get-info.png)

## A guest is a stranger

Mid-way through, review pushed back twice on the volume host, and both times
it was right. A Mac on the LAN is untrusted input:

- **Existence came from a cache.** The create path checked a 2-second
  listing cache that also filtered out hidden records — so a name that mapped
  onto a hidden or not-yet-listed file would have been overwritten. Every
  create and rename now asks the VFS itself, and one function turns a Mac
  name into a path, refusing `..`, separators and anything starting with `.`.
- **Sizes came from the wire.** `forkSetLength` allocated whatever u64 the
  Mac sent; a sparse write at a huge offset allocated everything up to it.
  Now forks are capped at 64 MB, all write buffers at 128 MB, open forks at
  64, and the volume reports free space from the same limits so the Finder
  refuses an oversized copy up front ("64 MB available").
- **Caps checked before an `await` are not caps.** The fork-count check ran
  before the awaits that read the file, and the fork registered after, so
  concurrent opens could all pass it. The host now answers volume calls one
  at a time; each is answered within a timeout, and a call answered that way
  keeps nothing it would have registered.
- **An id is not a permission.** A node id handed out in a listing used to
  keep working after the host hid, moved or deleted the record, or stopped
  sharing the folder. Now every op resolves through one check that asks the
  VFS at call time: the record still exists (by its VFS id), it is still
  inside the shared folder, nothing on the way is hidden, and the share is
  still live. An open fork whose file left the share is closed.
- **`hidden` is the host's word, not the guest's.** An early version mapped
  the Finder's Invisible flag onto the VFS's `hidden` and listed hidden
  records "the Mac made" by their `creator` field — a field anything can
  write. Now Finder flags live only in `finderFlags`, hidden records are never
  listed to a Mac, and a Mac can neither hide a file from Yore nor reveal one.

## What a Mac can do with it today

It reads everything in a shared folder, copies files out at about 260 KB/s
and in at about 100 KB/s (a 4 MB file each way: 16 s out, 40 s in, byte for
byte, with no main-thread task over 50 ms either way — the engine lives in a
worker), and drops new files in, forks and all. It cannot change,
rename or delete what was already there, or make folders: that is the rule
YoreNet neighbors already have. Moving a file between folders on the volume
fails (FPMoveAndRename is unimplemented). The Finder's `Desktop` file appears
in Filer as an ordinary file. Turning File Sharing off while a Mac has the
volume mounted leaves the Mac waiting about two minutes before it says the
server closed — the engine does not yet tell sessions it is stopping.

## Lessons

- **Run the real client early.** The two-station test was green all day
  and would have stayed green: the engine's own client answered every extra
  WriteContinue, so the multi-packet bug was invisible to it. One copy on a
  real Finder found it in a minute.
- **Authorize at use time.** Five review findings in one file had one shape:
  a decision made from a cache or from something the guest could influence.
  The fix was one choke point that asks the source of truth, every time.
- **Read offsets, not durations.** "Slow writes" suggests throughput; `@562`
  after a 4,608-byte write says *one packet*, and that is a protocol bug.
- **A "no" to housekeeping can break the real operation.** Enforce a policy
  where it protects something; acknowledge-and-discard where it only stamps.
- **A cap checked before an `await` is a suggestion.** Serialize, or reserve
  synchronously.
