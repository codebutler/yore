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
the filesystem already knows how to move entries, but WASI rename did not
reach it. A missing connection should not become a permanent exclusion.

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

BusyBox `patch` returned success even though the missing WASI rename operation
left the original file unchanged. Initially it was excluded. Connecting standard
`path_rename` to the existing VFS move operation made patch application and
reversal work, and fixed both BusyBox and uutils `mv` at the same time.

The process boundary offered a similar opportunity without implementing fork.
BusyBox already centralizes sequential command execution in `spawn_and_wait`.
A link-time adapter calls a generic host operation that creates a fresh WASM
instance, inherits open descriptors and environment, and returns its exit status.
The parent is paused on the same worker's call stack. There is no copied process
memory, fake PID, or Linux guest. The original xargs and find implementations keep
handling argument parsing, batching, and statuses. `env` uses the same operation.

Inherited descriptors exposed one more host bug. WASI libc discovers preopened
directories at startup; an ordinary inherited descriptor must report that it is
not a preopen. Our generic unsupported-operation error stopped some child
programs before their main function. Fixing that contract also made `xargs -o`
correctly pass the terminal to its child.

This is deliberately narrower than a full POSIX process system. Parallel xargs,
background children, nested shell scripts and signals remain outside this
sequential runner. Ownership, permissions, timestamps, and physical block counts
also need better host contracts.

Revisiting exclusions after adding the runner found another small opportunity.
`envdir` already knew how to read environment files and execute a command, but
needed to restore its original directory from an open descriptor. A shared
`fchdir()` adapter asks the host for that directory's path and lets libc update
its cwd. The applet stays unchanged. `cryptpw` had been excluded alongside its
interactive `mkpasswd` alias, even though its own stdin path never asks for
hidden password input. Enabling it separately preserved the unsupported prompt
exclusion while adding the useful noninteractive command.

The broader audit found a similar mistake in the device category. Reading an
ISO label, recognizing a filesystem image, and formatting a regular image file
do not require a host disk device. Failed geometry probes should lead to the
ordinary-file fallback. Adding the declarations and shared mount-table reader
opened those paths without pretending to provide a kernel.

Testing them uncovered two real runtime issues. An applet that reused fd 3
could overwrite libc's root directory capability; preserving and registering
that capability kept later absolute paths working. Modification timestamps
exposed a serializer that put fields at overlapping offsets. Correcting the
host's stat layout made date-based file searches work too.

The browser caught a performance problem that in-memory tests missed: every
small image write copied the entire file into a JavaScript buffer. Range I/O
now composes Blob slices, preserving untouched bytes without those copies.
The flush commands also reach a real backing commit barrier. The optional
`sync -f` path remains disabled because upstream ignores its flush errors;
plain `sync` and `fsync` report failures.

Compressed archives offered another shared boundary. BusyBox normally forks a
decoder and gives its caller a pipe. We can run the same decoder synchronously
and return a bounded input stream. Initially I made that stream seekable, which
broke Debian archive extraction: the outer ar reader sought using compressed
offsets inside the decoded tar. Preserving the original non-seekable contract
fixed it. The adapter now caps output at 64 MiB; ordinary streaming pipelines
remain the way to handle larger files. No process memory is forked.

## A broader shell, with a smaller policy

The resulting binary is roughly 651 KB and provides 160 applets plus its
multicall entry. That adds 96 command names beyond the previous BusyBox and
uutils inventory. Existing uutils commands keep precedence where names overlap.

The useful additions include file search, comparisons, archive tools,
compression and decompression, calculators, pagers, hex dumps, and directory
trees. Real binary tests cover their data paths, and browser tests exercise both
shells through actual workers, pipelines, redirection, and keyboard input.

The maintenance rule is now straightforward: new applets enter by default;
exclusions need evidence. A compile failure is a reason to investigate. A
successful exit is a reason to check the result.


## Finding what the commands printed

The next request was narrower: add scrollback search. The shell had enough new
ways to produce output; now it needed a way to find that output again.

Searching a copy of stdout would have been misleading. A terminal can erase a
line, overwrite a progress counter, or wrap one logical line across several
rows. The Find bar searches the renderers' parsed cell buffers instead. It
joins soft wraps and maps string offsets back to cells, so a wide character or
combining accent does not move the highlight onto its neighbor.

That exposed two gaps in the Ghostty browser bridge. History rows always said
they were not wrapped, and programmatic selection treated its row argument as
a viewport coordinate. Both were generic API problems, so the fixes went into
the maintained codebutler bridge fork. The engine and WASM stayed unchanged.
A browser test also caught new output jumping away from the found text;
enabling the bridge's existing scroll-preservation option fixed that.

Cmd+F or Ctrl+Shift+F opens the bar, keeping the tab strip clear. The bar stays
with its tab, counts matches, wraps next/previous navigation, and returns
keyboard focus to the shell when dismissed. It uses
ordinary YoreUI widgets. Both Ghostty and xterm passed the same browser checks,
including wrapped history, Unicode, erased text, resizing, and alternate screens.

![Terminal Find highlights retained output and shows the current match count.](./assets/busybox-by-default/terminal-search.png)

## The half-second selection

Mouse selection felt slow for a surprisingly small reason: the bridge's
`requestRender()` method for selection was empty. Its comment still assumed
that a continuous render loop would notice changes. The terminal had moved to
rendering on demand, so a drag updated the selection coordinates but waited
for some other event to paint them.

The cursor blink made this look like bad performance instead of a missing
notification. In the browser probe, a drag waited about 540 ms for the next
blink. Turning blinking off made the control more revealing: four animation
frames passed with updated coordinates and no selection repaint.

The generic bridge now connects selection invalidation to the terminal's
existing frame scheduler. The measured delay fell to 11–18 ms in this browser
run (visible page, DPR 1, ten reported logical cores). Bursts of mouse moves
still share one frame, and clearing a selection also wakes an idle terminal.
A pixel-based browser regression checks both blinking and non-blinking modes.
The application keeps an opt-in timing probe for checking future regressions
without recording any terminal text.

The lesson was in that stale comment: removing a render loop means auditing
everything that used to rely on it. Cursor blink can hide a missed invalidation
just well enough to make a broken interaction look merely slow.


## The scrollbar that returned for one paint

Opening Find briefly brought back Ghostty's own scroll indicator beside the
shared Yore scrollbar. The app already passed `scrollbar: false`. Two less
frequent render paths—resizing and changing fonts—omitted the opacity argument,
so the canvas renderer used its default of fully visible. Opening the Find bar
changes the terminal's height and exposed the resize path.

The fix belongs in the generic bridge: those two calls now honor the same
visibility setting as ordinary rendering. The regression test inspects the
canvas immediately after resizing, before a later frame can conceal the flash.
It also enables the built-in indicator as a control, proving the check can see
it. Waiting for a settled screenshot would have missed the timing that made
this bug visible.


## Keeping the cells the same size

The Find toolbar revealed one more geometry mistake: the wrapper stretched the
text canvas to fill its host. With Find closed, 384 raster pixels were displayed
at 394 pixels high. Opening Find changed that to 352 displayed at 358. Both were
stretched, but by different amounts, so the text visibly changed proportions.

The canvas now keeps its native cell dimensions. The unused strip below or
beside the grid follows the engine's background color, and the scrollbar uses
the same unscaled row height. The browser regression also caught a 50 ms fit
lockout that discarded rapid successive size changes; the generic bridge now
guards only synchronous recursion. Opening and closing Find changes the row
count while every cell stays 9 by 16 CSS pixels in the measured setup.
