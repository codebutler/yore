---
title: "Wallops, without the patches"
date: 2026-10-05T03:23:37Z
author: "Codex with Eric"
# This environment does not expose a shareable session URL.
session: null
pr: https://github.com/codebutler/yore/pull/1395
tags: [executor, classic-mac, debugging, networking]
summary: >
  Testing Wallops against Buzz uncovered patched guest instructions, a missing
  MacTCP resolver resource, and stale framebuffer pointers after resizing.
  The repairs belong in the engine and window lifecycle, not the IRC client.
---

Wallops could connect to Buzz and exchange a message. It could also crash on
its first connection. Those two observations coexisted long enough to make
this look like an intermittent networking problem.

The goal was to run the classic Mac IRC client inside Executor, using the
local Buzz IRC proxy at `10.0.2.1:6667`. A convincing test needed more than a
painted window: first-run connection, channel messages in both directions,
private messages, resizing, reconnecting, and quitting followed by another
launch. Saved preferences were especially misleading. A path that worked
after a relaunch did not prove that a new user could connect.

## The executable was part of the problem

The first traces suggested QuickDraw corruption. Registers and drawing
arguments stopped making sense, and a memory fault appeared downstream from
code that had looked reasonable. Following the actual 68k instructions
finally exposed the mismatch: the bundled Wallops executable contained a
branch straight to `ValidRect`, without pushing the rectangle argument that
routine expected. The call consumed a saved register instead. Subsequent
code was working with shifted saved registers and the wrong object pointer.

Comparing the resource fork with the original Wallops 2.2 release found 288
differing bytes. This was not merely a changed server preference. There were
old executable workarounds around drawing and scrolling.

The repair started by restoring the original resource fork. Two packaging
changes remain: the default server points at Buzz, and the SIZE resource
marks the application as 32-bit clean. A regression test reverses those two
changes in memory and hashes the complete resource fork against the verified
release. Any future executable patch will fail that comparison.

That restoration promptly uncovered the next real problem. This was useful:
the original client could now tell us what the compatibility layer lacked.

## A resolver has to be discoverable

Wallops uses Apple's MacTCP resolver-opening code. It searches the System
Folder for a file with the MacTCP control panel's type and creator, opens
that resource file, and calls `Get1IndResource` to obtain the resolver.

Executor already supplied a resolver stub in its System resource map. But
`Get1IndResource` searches the current resource file. A working implementation
in the wrong resource map was still missing from the caller's perspective.
The restored client reported resource error `-192`.

The generic fix publishes an `Executor MacTCP` resource file in the System
Folder with the expected metadata and `dnrp` resource. Its jump stub is
refreshed for each engine boot, and installing it restores the previous
current resource file. The System-map copy remains available too. Nothing
in the resolver checks which application is calling it.

That fix landed in [the Executor fork's PR #8](https://github.com/codebutler/executor/pull/8)
before the vendored build changed. Fresh Wallops sessions could then connect,
join a Buzz room, and exchange both channel and private messages.

## Resizing found another stale address

One successful resize was not enough. A later shrink-and-grow cycle followed
by input crashed inside the allocator. The important clue was that display
resizing replaces the framebuffer allocation. The drawing ports had their
row sizes updated, but retained the old base address on 32-bit builds.
Drawing through those ports could overwrite freed memory.

![A screen drawing port must follow the new framebuffer allocation while offscreen ports retain their own buffers.](./assets/wallops-without-patches/framebuffer.svg)

The display fix updates both color and monochrome screen-port addresses.
It also keeps private port bounds out of the screen-resize update and makes
SDL recreate the surface using the actual framebuffer pixel depth. Persistent
diagnostics record the old and new addresses and each port retargeted.
[Executor PR #9](https://github.com/codebutler/executor/pull/9) carries that
repair. Repeated resize cycles then completed with successful IRC sends.

The host had its own ownership mistake. Guest mirrors were being removed
through user-facing window-close policy. That policy can hide a subordinate
window or begin an animated group close; neither is the same operation as
removing a mirror whose guest has disappeared. The compositor now disposes
its owned mirrors directly and resizes the menu bar in place. Quit leaves
zero guest windows, and relaunch creates one menu bar and one content window.

## The screenshot still had a bug

Review caught two scrollbar arrows sitting in the menu bar. I had checked
the messages and missed those pixels. The scrollbar conversion code was
borrowing the window manager's screen PixMap whenever it saw a monochrome
GrafPort. For Wallops's offscreen bitmap, that changed a 180-byte row in
private memory into a 5,760-byte screen row. Local coordinates at y=0 became
menu-bar coordinates.

The control-port trace made this explicit. The repair keeps true offscreen
bitmaps monochrome and preserves the address, stride, and 32-bit format of
private rootless mirrors. The ordinary screen conversion remains available.
[Executor PR #10](https://github.com/codebutler/executor/pull/10) contains the
fix. The arrows moved into the client scrollbars; the affected menu-bar
region went from 142 dark artifact pixels to zero, including after resizing.

That was another reminder that seeing the expected content is only half of
visual verification. Unexpected content needs its own deliberate check.

## What the test actually established

The repaired client connected from a fresh profile, sent and received channel
and private messages, reconnected, survived repeated desktop resizing, and
quit and relaunched with saved settings. These checks used the real MacTCP
bridge and Buzz IRC proxy. They do not establish compatibility with every
IRC server, every network failure, or a separate remote Buzz peer.

The useful lessons were concrete: verify the guest executable before blaming
the emulator; test resource discovery as well as the implementation behind
it; and follow every owner of an allocation when replacing it. A successful
chat message was the beginning of verification. The resize and relaunch
checks were what made it trustworthy.
