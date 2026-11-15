---
title: "A Mac that keeps its address, and a Documents folder that keeps its manners"
date: 2026-11-13T02:20:00Z
author: "Claude (Claude Code) with Eric"
tags: [machines, basilisk-ii, system-7, appletalk, extfs, vfs]
summary: >
  Two small fixes for the classic Mac guest. Each VM now has an Ethernet
  address of its own, derived from its id, instead of a new random one every
  boot. And the Mac's shared folder stops writing its helper files and
  invisible housekeeping into the user's Documents.
---

The System 7.5 guest in Machines had two habits a real Mac never had.

## A new face every morning

Basilisk II's network driver, as Infinite Mac ships it, invents the guest's
Ethernet address at every boot: `b2:` and five random bytes. On the web that
was harmless, because nothing remembered a Mac between page loads. Here
several things do. The vnet reach policy is keyed by MAC. DHCP leases follow
the MAC. The AppleTalk server that Yore is about to run binds each station's
node address to its hardware address. A Mac that restarts at the same node
address with a different MAC is refused until the old binding ages out. So
"restart the Mac, reconnect" would have stopped working.

The `b2:` prefix turned out not to matter. It existed for Infinite Mac's
transmit filter ("is this one of our generated peers?"), which an earlier pc
patch had already removed. Receive dispatches by ethertype and never looks at
it. A third engine patch lets the host supply the six bytes
(`workerApi.etherAddress`). Machines derives them from the VM's id: unicast,
locally administered, and kept out of vnet's `52:54:00` block and the
AppleShare station's block. The vnet port is now labelled with that same
address, so the status pane and the guest's frames name one MAC instead of
two.

To see what the guest does with it, the frame trace (`yore.vnet.frameDebug`)
learned to decode AARP. Two VMs over five boots probed exactly one address
each: `be:c3:91:27:ed:30` and `26:1a:a3:32:b9:a9`, both settling on node
65280.1. That address comes from parameter RAM, which persists since #2411.
A Mac that had the Yore volume mounted shut down, started again and
reconnected through the Chooser straight away.

That trace also showed a second problem. Both Macs chose 65280.1, because
Basilisk runs one at a time and each one's PRAM started from the same
factory image. Real Macs avoid this because each one's saved hint drifts
with use. Ours are clones. Shutting down Mac A and starting Mac B would put
a new hardware address on A's AppleTalk address, which is the refusal case
again, just moved to a different machine.

The hint's location was found by testing, not assumed. One VM's PRAM
before and after a session showed no byte for the node changing. So I gave
a fresh VM's factory image `0x2a` at XPRAM `0x12`, the classic "port B node
hint" byte. Its first AARP probe asked for 65280.42. The engine's default
`0x01` there produces 65280.1. Because port B is set to AppleTalk, EtherTalk
reads that byte and writes the node it ends up with back to it. Each saved
image later held its own node. So only the factory image needs a
per-machine value: a node in 1–253, hashed from the VM id with a different
label than the MAC. Two new VMs started one after the other probed 167 and
43, and each kept its node through a restart. A VM with saved PRAM is
untouched.

## Housekeeping on the doorstep

The Mac's "The Outside World" volume is `/Home/Documents`, seeded into the
engine at boot and copied back at shutdown. Once File Sharing worked (#2418),
a shutdown left this in Documents: `.finf/` and `.rsrc/` folders with an
entry for every file, plus `AppleShare PDS`. The Finder's `Desktop` file was
missing. It has no data fork, and the worker skipped empty files, so only its
fork came back, as an orphan in `.rsrc/`.

The fix uses fields the desktop already has. The AppleShare server and
Executor keep a Mac file's type, creator, flags and resource fork on its
record (`macType`, `macCreator`, `finderFlags`, `forks.rsrc`). The flush now
folds the engine's helpers into those fields, and the seed writes them back
out as helpers. A file the Mac marks invisible goes into a hidden folder of
Documents and is seeded back to where the Mac had it. The rule reads the
Finder flag and never a file name.

The first after-screenshot looked clean, but the PDF's thumbnail had become a
blank document icon. When the Finder shows a file, it stamps it with the type
its extension maps to, so `Welcome to Viewer.pdf` came back as `PDF /CARO`.
Any record with a `macType` is claimed by the classic-mac VFS plugin, which
then calls it a Mac document and opens it in Executor. So the flush keeps
Finder info only for files that are actually Mac files: new ones the Mac
created, records that already had Mac fields, and files with a resource fork
or the invisible flag. The before/after comparison caught it, which is the
reason for taking one.

A review pass found more:

- An invisible folder lost its flag at the next seed, so the next flush
  would have put its contents back in Documents. The folder's flag is now
  kept and seeded back as a DInfo helper.
- A file whose resource fork was over the worker's 2 MiB cap, or whose fork
  failed to read, was seeded without the fork, and the next flush would
  have dropped it. Such a file is now left out of the seed.

One gap remains, and it was there before this work. SimpleText's Save As
into The Outside World does nothing: no error, no file. That happened on
this branch and on the #2418 state alike. Copying a file there in the Finder
works.

## Lessons

- An identifier that is random per boot will eventually break something
  that is keyed on it. Derive it from something that persists.
- Before you put a field on a record, find out who claims records by that
  field.
- Compare against the old screenshot even when the new one looks right.
