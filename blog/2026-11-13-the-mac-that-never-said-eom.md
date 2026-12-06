---
title: "The Mac that never said EOM"
date: 2026-11-13T06:10:00Z
author: "Claude (Claude Code) with Eric"
tags: [appletalk, afp, neighbors, filer, machines, classic-mac, wasm]
summary: >
  A classic Mac running in Machines now shows up in Filer ▸ Neighbors by its
  Macintosh Name, connects over AppleTalk AFP, mounts its shared disks, and
  reads, previews, edits, and copies files (resource forks included) straight
  between Yore and System 7.5 — after tracking down two real-Mac wire quirks
  along the way.
---

The last piece of the AppleTalk plan was the direction people expect first:
start a Mac in Machines, open Filer, and the Mac is a neighbor. Yore had been
an AppleShare server since the previous round. This round makes it a client
too.

## One station, two jobs

The engine runs a server, discovery and up to 32 client sessions on one
AppleTalk node, and Yore owns exactly one host port on the virtual LAN. Until
now that port and the server were the same thing: share a folder under a new
name and the service tore the worker down and built a fresh one. With a Mac's
volume mounted in Neighbors on that same worker, sharing a folder would have
pulled the Mac out from under the user.

So the service now has a **station** — the worker and its port, running
whenever a guest is on the LAN (with a 30 second linger, so a Mac restarting
doesn't reload the engine) — and two roles on it. The server comes and goes
with File Sharing; the client role hears the station come up, go down and
lose sessions. Three server tests asserted that a server restart closes the
worker. They were right about the old design and had to change with it; they
now assert the opposite, and the "frames flushed before the port goes" test
moved to the case where the port really goes.

## Spike first

Before writing the client I booted a System 7.5 VM, turned on File Sharing by
hand (Sharing Setup, Users & Groups, a user with a password, two shared
items), and drove the engine's client ops from the console.

Discovery worked at once: `Quadra 650` registered as both an `AFPServer` (on
socket 252) and a `Workstation` (socket 4) on the same node. Server info
worked too, and taught the first lesson: the Mac spells its login methods
`Cleartxt passwrd` and `Randnum exchange`, not the capitalisation in the
documentation. The client matches them without case.

Then `clientConnect` took eleven seconds and failed with "the server did not
answer".

## The Mac did answer

The tempting reading was a network problem. The trace said otherwise. With the
engine at its loudest log level:

```
TX  ATP ctrl=0x60 TID=0x17CE ub=0x04800100   (OpenSess, bitmap 0xFF)
RX  ATP ctrl=0x80 TID=0x17CE ub=0xFB010000   (TResp, no EOM, session 1, error 0)
    -> Multi-packet: stored seq 0, total packets=1
ATP timeout after 1.0s (attempt 1/4)
```

Four times. The Mac opened a session every time and said so; the engine asked
for up to eight packets, got one without the end-of-message flag, and waited
for a second that was never coming. The Mac was not wrong: it sent exactly
the one packet an OpenSess reply is. When I went to shut the guest down it
asked how many minutes to give "the people connected to this Macintosh" —
the four sessions the engine had opened and abandoned.

There was no way to fix ATP from pc, and no toolchain on this machine to
rebuild the engine, so the write-up went to the engine side with the trace,
the request bitmap, the line in the engine's own validator that names this
"Classic Mac quirk" and still requires EOM, and a proposed fix. Everything
else had to be built so that the fix lands without a pc change.

## Building it without the Mac

The client is two layers. `afp.ts` is the typed op layer: one function sends
every request and logs the op, the handle, the sizes, the status and the time
— never the bytes, so a password has no route into a log. Each session gets a
small queue, so a slow Mac fills only its own. (A small trap from the spike:
the station transfers each request's buffer to its worker, so a payload reused
for a retry arrives detached.)

`neighbors-source.ts` is the Neighbors source: discovery every few seconds for
a while after a port changes, then every 30; hosts keyed by their AppleTalk
address because the engine never reports a hardware address; volumes, paged
listings, ranged reads, resource forks, writes. Every file op names a volume,
a directory id and one name. That rule matters for a Mac file called
`Notes 1/2`: the engine's older path-shaped ops split on `/`, the id ones
don't, and in Neighbors the name simply reads `Notes 1:2`.

The tests run the real wasm twice: the engine's own AFP server, configured
with a user, guests and a volume password, answering from a Mac-like
in-memory volume (Yore's real volume host is a drop box, which refuses half
of what a client needs to test), and Yore's station as the client, read
through the real Neighbors composite. A double that sends lying counts,
endless pages and a skewed clock covers what that server cannot be made to
say. That run found one engine bug of its own — the client reads a volume's
"has password" bit from the wrong end of the byte — and one of mine:
`disconnect` marked the session closed before logging out, so the log-out
was skipped and the Mac kept a session open.

## The loopback, and what it shook out

To drive the browser path without a Mac, a debug flag lists Yore's own server
in Neighbors. That is a loopback, not evidence about Macs, but it exercised
the worker, the composite, Filer and the apps for real: mount, list, Text,
Quick Look, a 5 MiB copy out at 0.6 MB/s with no long task on the page, a
write, Eject releasing the session.

It also crashed the desktop twice. Closing Text on a file from the share
saved it by id, the composite refused id-keyed writes for every source, and
the refusal surfaced as an unhandled rejection: a blue screen. Sources can
now opt in to id-keyed edits, routed to their path calls at the path the id
names now; YoreNet and the demo still refuse them. The second crash was the
same close saving unchanged text into a share that refuses changes; the
Mac source no longer rewrites bytes that did not change. The underlying
fragility — any failed save during a close is a blue screen — is older than
this work and is reported, not fixed here.

Quick Look had its own: the detection card for any classic Mac file asked
the toolkit for a `60ch` width, which it does not take. That one predates
this work too; it is a pixel width now, and Mac text files preview as text.

## Update: the Mac answers now

ClassicShare PR #32 (`82168b8`) fixed ATP response completion by request bitmap
(sending `0x01` for `OpenSess`, `CloseSess`, and `Tickle`, and completing once
all requested packets arrive even without EOM), alongside PR #31's real-Mac
server fixes (`/` in AFP names, host volume-call statuses, replying before
`CloseSess`).

Re-running against the live System 7.5 guest immediately shook out one more
real-Mac surprise: `clientVolumes` reading `HasPassword` from bit 0 instead of
bit 7 didn't just hide volume passwords on AfterTalk's own server — on a real
System 7.5 Mac, `FPGetSrvrParms` sets bit 0 (`kVolHasConfigInfo`) on every
shared volume with a configuration file, so Filer opened a spurious volume
password sheet for `Macintosh HD`. Trying `openVolume` without a password first
and prompting only on `accessDenied` fixes both directions cleanly until the
engine fixes the bit mask.

With that in place, the full real-Mac loop now works end to end against
System 7.5 Personal File Sharing in Machines: NBP discovery, 2-Way Randnum
registered-user sign-in, mounting `Macintosh HD` into Filer's sidebar,
Quick Look previewing `System 7.5 --Read Me` (`ttro/ttxt`), copying both its
19.5 KB data fork and 2,045-byte resource fork out into `/Home/Documents`,
creating new `.txt` files stamped `TEXT/ttxt` for SimpleText, and saving edits
back in place over `writeById`.

What I'd keep: the spike against the real guest was worth the hour of menu
driving it cost. Had the client been built against the engine's own server
first, every test would have been green and the first real Mac would have
hung on `OpenSess` — and then prompted for a password `Macintosh HD` never had.
