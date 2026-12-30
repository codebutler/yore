---
title: "Neighbors that need a knock"
date: 2026-11-13T02:22:15Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, faded-emu"
pr: https://github.com/codebutler/yore/pull/2422
tags: [neighbors, filer, appletalk, vfs, sign-in, yorenet]
summary: >
  Filer's Neighbors could only show computers that were always open. Before a
  classic Mac can appear there over AFP, a host needed a state, an explicit
  connect, volumes that mount for a session, a sign-in sheet, and a sidebar
  row that is a shortcut rather than a second copy. Proved first with YoreNet
  and a set of pretend Macs.
---

Every computer under **Neighbors** used to be a folder that was simply there.
A YoreNet peer has no session to open: list its folder and its shared folders
come back. A classic Mac running AppleShare does not work that way. You knock
first: pick the Mac, choose guest or registered user, type a password, then
choose which of its volumes to mount. The volumes stay mounted until you eject
them or the Mac drops you.

The AFP client is the next piece of work. This session built the shape it plugs
into, so that when it arrives it only has to answer questions.

## What was wrong before any Mac showed up

The first surprise was in code that already shipped. Filer's places sidebar
decides whether a folder gets a disclosure triangle by listing the folder's
children. For `/Neighbors` that meant expanding the sidebar entry listed every
peer's shared folders, one network request per peer, and listed them all again
whenever the roster changed. For a host that needs a session it would be worse:
a listing that cannot answer, or a listing that dials.

The fix is a rule, not a cache. Nothing below `/Neighbors` is listed to draw a
triangle (`probesForChildren` in `places-tree.ts`). Hosts and their folders
always show one, and expanding one lists it. A test with five fake peers pins
it: expanding Neighbors lists `/Neighbors` and nothing else, where it used to
list five more folders.

The second surprise was a swallowed error. YoreNet's listing caught every
failure and returned an empty array, so a peer that timed out after eight
seconds looked exactly like a peer sharing nothing. Now the source records the
failure as the host's `error` state with a reason ("It is not online right
now."), and Filer draws a panel with the reason and **Try Again** in place of
an empty folder. YoreNet's records did not change: a frozen characterization
test, `netfs.test.ts`, still passes byte for byte. So the state is kept beside
the records rather than stamped on them.

## The model: connect, volumes, mounted volume

A host now has a state: available, connecting, needs sign-in, connected, or
error. Only one call opens a connection, the composite's `connect`. It is made
only from an explicit action: opening the host, Try Again, or the context
menu. Listing, stat, reads, id lookups and the tree never connect. One test
calls all of them on a host, a volume and a file, with a spy on the source's
`connect`, and checks that the spy never fired.

A connected host lists **volumes**. Their records carry `volume: true` and
`mounted`, so the UI never has to guess from a path's depth. Opening a volume
mounts it; its files are reachable only while it is mounted.

One decision took longer than the code. A mounted volume should appear in two
places: inside its host under Neighbors, and in the sidebar's list of volumes
next to discs and host folders. The obvious way is a real VFS mount at
`/Neighbors/<host>/<volume>`. That brings Eject, `listMounts` and the shell's
`mount` command with it. It also brings trouble:

- the mount table refuses nested mounts;
- `backendFor` takes the first prefix match, so the parent wins;
- ids are routed by prefix, so the parent and the nested mount would both own them;
- the tree hides any folder that is the parent of a promoted mount, which would hide the host itself.

Worse, YoreNet's shared folders would have stayed composite-routed, so there
would be two mechanisms for the same idea. Mounted volumes live in the
composite instead. A `mountedVolumes` signal feeds the sidebar, and a
`neighbor` entry in the mounter catalog routes Eject, `umount` and `mount`'s
list. The sidebar row is an entry point: choosing it navigates to the one
canonical path. There is one set of files, one path and one id.

## Signing in

The sign-in sheet is Yore's own: the host's glyph, **Guest / Registered
User** (only the ways the host offers), a name, a masked password, the
source's notice ("Quadra 650 sends passwords unencrypted."), and the refusal
shown inline with the name kept. The Neighbors service stays headless: it asks
through a prompt function the shell binds at boot, and a caller with no prompt
gets `{ needs: "sign-in" }` back. The terminal's `mount` is such a caller.

Guest goes first, silently, when the host offers it and nothing was given. A
guest session that shows no volume is closed again if the host also takes
passwords, and the sheet explains why it is asking. Credentials stay in memory
for the session only, are never logged (a test spies on every console method),
and are forgotten on disconnect.

To exercise all of this without a Mac, a flag-gated demo source supplies a
small office of them: a guest-only Front Desk SE30, a password-only Quadra 650
with a volume of its own password, a Lab 7100 where guests see nothing, a
Basement LC that never answers, and a Classroom Classic that hangs up after
twenty seconds.

## Things the browser caught that the tests did not

- **Dimmed meant disabled.** Unmounted volumes used the grid's `dimmed` flag,
  which also makes a tile unselectable, so double-clicking Payroll did nothing.
  They now use plain opacity.
- **The lock glyph never arrived.** The VFS normalizes record icons to
  `{ base, inside }` and drops `overlay`, so the read-only lock now goes on
  when the folder view draws the tile.
- **The picker vanished.** Opened from the file picker, the sign-in sheet
  replaced the picker: the dialog system allows one screen modal at a time.
  The picker now gives the views inside it its own window as the parent for
  their sheets. The same fix covers a parentless picker and one hung on an app
  window.
- **Enter skipped the connect.** Filer's own Enter key navigated directly and
  bypassed the folder view's open. The folder view now exposes `open(entry)`.
- **A link landed on nothing.** A recent item naming a volume of a host that
  was not connected did not stat, so nothing opened. Such a path now stats as
  an unmounted volume and lands on the host's panel. It never prompts.

One more came from a test rather than the browser. The native scriptc slice
runs without a network, and its build-graph test forbids the YoreNet fabric.
The places tree started asking `sdk/system/neighbors.ts` for host state, and
that module registers YoreNet, so the fabric arrived with it. The service now
lives in `neighbors/internal/service.ts`, which imports no source, and the
file chrome and the mounter catalog read it from there.

A review pass before the last commit found a few more: a sidebar click (select
plus expand) could open two sheets; Sign In As… disconnected before asking, so
Cancel left you signed out; and the sidebar stayed empty after a connect until
something listed the host. Each now has a test.

## Reads that stream

A Mac's data fork should not travel as a body inside a record. Sources may
now implement `readBlob` and a ranged `openReadSource`, and the composite
forwards them per source. The catch was in the VFS: it chooses the
byte-reading path by whether a backend *has* `readBlob` at all, so adding it
to the composite would have sent YoreNet's reads, `data:` URLs included,
down a different path. Backends can now answer `readsBytes(sub)` per path. The
VFS consults it in all four places that branch on `readBlob`, and a VFS test
pins that a path the backend does not serve reads exactly as before.

## Lessons

- **"Is there anything inside?" is a request, not a free question.** It is
  easy to probe a folder just to draw one triangle, and on a network that
  probe is the cost.
- **Freeze the old behaviour before reshaping it.** The frozen YoreNet test
  decided several design questions on its own: where state lives, and how an
  unlisted host's writability is answered.
- **Put a second appearance on an entry point, not on a second path.** A copy
  of the path brings duplicate ids, watchers and checks for "is this the same
  file".
- **Real clicks find modal-stacking bugs.** Unit tests had no way to notice
  that a second dialog replaced the first.
