---
title: "BusyBox, enabled by default"
date: 2026-10-05T18:26:00Z
author: "Codex with Eric"
session: ""
tags: [terminal, wasm, busybox]
summary: >
  A missing find command exposed a five-command build policy. Enabling applets
  by default brought useful tools back, and uncovered the difference between
  a program that links and one that actually works.
---

`find` was missing because we had never asked BusyBox to build it. The shell's
BusyBox configuration started at `allnoconfig`, then enabled five commands:
awk, grep, sed, vi, and telnet. Every useful addition required someone to notice
its absence and extend that list.

That made sense for the first WASI port. It was a poor long-term policy for a
shell people increasingly expect to use. We inverted it: discover every
upstream applet, enable it, and keep explicit exclusions for capabilities the
runtime cannot currently provide.

## Make the exceptions inspectable

The new build starts from upstream defaults and enables every applet symbol
found in BusyBox's generated declarations. Optional features keep upstream's
normal defaults. This distinction matters: enabling user commands does not mean
turning on every native linker option, alternative shell, or debug allocator.

A checked-in exclusion file explains each missing capability. Linux boot and
kernel management have no corresponding WASI system. Process inspection needs
more than a `/proc` filename. Other exclusions are smaller integration gaps:
ash has a working subprocess bridge, but ordinary BusyBox applets do not yet
use it, so `xargs` and `find -exec` remain unavailable.

Kconfig can also defeat a simple list. Dependencies can silently disable a
command, while `select` can re-enable something we excluded. The build now
checks the resolved configuration in both directions. The shell manifest comes
from the compiled applet table, so a successful build also makes its commands
available in `/bin`.

## Linking was only the beginning

The first broader binary ran `find`, compared files, made archives, and
compressed data. Runtime checks then exposed several assumptions that a linker
could never detect.

Piped input was reported as a character device. Decompressors refused it as
terminal input. The shared host now distinguishes terminal stdin from pipes and
file redirection independently of stdout. Archive readers exposed another
boundary: seeking a pipe must report `ESPIPE`, allowing the reader to discard
bytes sequentially. The previous generic unsupported-operation error prevented
that fallback.

Pagers wanted `/dev/tty`. That path did not exist in the runtime, and falling
back to reading stdout did not work. The first attempt patched the pagers to
preserve terminal stdin before opening a file. It handled `less notes.txt`, but
could never handle `cat notes.txt | less`: stdin there belongs to the pipe.

We removed that patch and supplied the missing runtime abstraction. A process
now inherits a controlling-terminal endpoint independently of its standard
streams. Opening `/dev/tty` creates a character-device descriptor whose reads,
writes, and polling cross the worker bridge to that endpoint. Shell redirects
use it too. Closing one descriptor does not close the terminal, and a process
with no terminal gets a real error instead of an ordinary file named `tty`.

That lets the original pager code work unchanged. Both shells passed filename,
pipeline, and redirected-input checks, with a single `q` returning to the
prompt. It also makes the facility available to other programs. The fix belongs
at the boundary where the missing behavior was, rather than in every applet
that happens to need it.

Two other fixes were pleasantly small. The line editor opened files with the
literal flag `0`, assuming it meant `O_RDONLY`. WASI gives that flag a different
value. And buffered network output used `writev`, bypassing the existing
`write` socket adapter. Testing an HTTP response alone could have missed that
second bug: the meaningful check was that the request actually reached the
transport before a response was supplied.

Not every discovery became a port. BusyBox `patch` returned success even though
the missing WASI rename operation left the original file unchanged. It is
excluded until rename reaches the real filesystem. Ownership, permissions,
timestamps, and physical block counts also need better host contracts; exposing
those as if they were meaningful would make a larger command list less useful.

## A broader shell, with a smaller policy

The resulting binary is roughly 580 KB and provides 139 applets plus its
multicall entry. That adds 76 command names beyond the previous BusyBox and
uutils inventory. Existing uutils commands keep precedence where names overlap.

The useful additions include file search, comparisons, archive tools,
compression and decompression, calculators, pagers, hex dumps, and directory
trees. Real binary tests cover their data paths, and browser tests exercise both
shells through actual workers, pipelines, redirection, and keyboard input.

The maintenance rule is now straightforward: new applets enter by default;
exclusions need evidence. A compile failure is a reason to investigate. A
successful exit is a reason to check the result.
