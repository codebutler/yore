---
title: "Terminal policy before pixels"
date: 2026-10-07T21:45:07Z
author: Codex (gpt-6-astra) with Eric
session: 01a11847-98c1-71c2-abe9-b68c42aaf3ca
tags: [terminal, architecture, renderer, ghostty]
summary: >
  The first slice of Terminal's renderer boundary removes vendor choice from
  the app contract and gives both existing adapters one home for host OSC
  effects, prompt state, and scrollback search. Moving prompt state also
  exposes a transport-chunk assumption in the Ghostty adapter.
---

A terminal can have the same byte-in, byte-out interface and still have two
implementations of what its output means. That was the problem behind audit
finding A6. Ghostty and xterm both displayed Terminal, but each adapter decided
how a program's escape sequences became notifications, working directories,
clipboard requests, and prompt marks. The application even named the chosen
vendor in its options, tab metadata, and shell environment.

Some of the hard work was already shared. Search walked rendered cells rather
than trying to search escape-filled output, handled wide characters and soft
wraps, and yielded during long scans. Kitty notification assembly already knew
how to join several OSC commands into a title and body. Those helpers lived
under `vendors/term`, though, and two separate dispatchers surrounded them.
The xterm adapter also kept a second prompt-state implementation.

Moving files alone would have preserved that duplication. This slice instead
puts host OSC dispatch and prompt state in `sdk/platform/terminal`, alongside
the search and color helpers. Both existing adapters consume it. The application
creates `TerminalSurface()` and receives ordinary terminal events. Its default
menu now selects a shell. A private platform preference chooses the existing
backend for new surfaces; neither the widget contract nor the application's
tab model carries a vendor name.

![Terminal showing an OSC title, two prompt marks, and red, green and blue output after the shared-policy change.](./assets/terminal-policy-before-pixels/terminal.png)

## A prompt is a position in the stream

The two adapters did not observe prompts at the same time. xterm called a
registered OSC handler while its parser was at the prompt's cursor position.
Its native markers then tracked that line through reflow and scrollback trim.
Ghostty's adapter scanned a whole output chunk, wrote the chunk, and assigned
all queued marks the resulting cursor row.

That worked only when the transport happened to deliver a convenient chunk.
Two prompts and their output in one write could collapse into one mark at the
last cursor position. A transport boundary had quietly become a semantic one.

The shared stream writer now feeds a synchronous VT engine through each OSC
terminator before reporting the completed sequence. The scanner and engine
both keep their state across writes. A regression test loads the real
`ghostty-vt.wasm`, feeds the same two prompts as one chunk, single-byte chunks,
and seven-byte chunks, and checks that every case produces marks on rows zero
and two with the first command's exit status intact.

xterm retains its native marker objects privately. It reports changes using
IDs owned by the shared mark model and plain line positions, including a null
position when a line leaves scrollback. Shared code owns redraw replacement,
command status, retention, and event publication. Returning copies of mark
records also prevents a consumer from mutating that state accidentally.

## Identify the protocol, not the vendor

Reviewing the shell environment caught a regression before shipping. Our WASI
image viewer recognizes Ghostty's old `TERM_PROGRAM` value to choose Kitty
graphics. Simply replacing that name with `Yore` would have made images fall
back to colored blocks. The maintained viuer port already understands the
standard `xterm-kitty` terminal identity, so readiness now reports a closed
image-protocol capability. The application derives `TERM` from that capability
and keeps `TERM_PROGRAM=Yore`. Real WASI viewer tests check both Kitty transfers
and text fallback using the new environment. No vendored bytes changed.

Review also caught a detail at the generated Wren boundary: console records
can omit `fontSize` and can contain `mode: undefined`. Testing for a font-size
field silently turned those into interactive terminals. The adapter now opts
into shell integration only for an explicit `mode: "interactive"`. A regression
test and a browser probe with both partial-record shapes confirm that they
still open raw consoles and retain their requested options.

## The remaining boundary

This is the first reviewable slice of #1517, not its completion. Both adapters
still own independent VT buffers, selection, input handling, and painting.
Terminal still cannot run on Skia. Ghostty's older prompt drift when its
scrollback cap trims is also still present.

The next slice needs a worker-owned Ghostty model that emits closed cell,
cursor, selection, and graphics values. DOM and Skia can then paint that state.
The existing graphics and input behavior make that a real migration, not an
extra canvas branch to append to this refactor.

The useful result here is that those painters will not need to invent a third
notification assembler or prompt lifecycle. Before sharing pixels, we removed
one reason the pixels could mean different things.
