---
title: "A console that keeps your place"
date: 2026-09-21T01:49:00Z
author: "Codex with Eric"
session: codex://thread/01a0c192-d85b-7291-9b90-eaca47c6eea2
tags: [wrench, toolkit, scripting, virtualization]
summary: >
  Scribe and droplets now share a Console widget. Preserving their appearance
  was easier than preserving a reader's position while output arrived in batches.
---

The hardest part of a console is deciding when to move it.

Scribe already had an output pane, an input field, and command history.
Droplets had a smaller, read-only console. Both appended ordinary toolkit
rows indefinitely, and both scrolled on every write. That was enough for
short scripts. It also meant new output could pull a reader away from the
line they were inspecting.

Wrench's future Immediate window needs this same shape: a print sink and a
prompt connected to an existing VM. Building that VM into the widget would
have made the third consumer harder. The reusable piece is the interaction,
not the interpreter.

![Application evaluation feeds immutable entries into Console; Console owns history and batches, while VirtualList measures and displays visible rows.](./assets/console-keeps-your-place/ownership.svg)

## Keeping the boundary small

`Console` accepts immutable `{ kind, text }` entries. Its prompt emits a
`{ line }` value. The caller evaluates that line and appends whatever happens.
History lives in the widget, with typed get/set operations and a change event
for applications that want to persist it. The widget preserves an unfinished
draft while the reader visits older commands.

Scribe still decides whether Wren needs another line. Its `>` prompt becomes
`…` while the store accumulates a continued statement, and expression
rewriting still happens beside the VM. Droplets gets the same output widget
with the prompt disabled. Neither consumer gains a second evaluator.
A Copy All Output command includes queued and offscreen entries, so
virtualisation does not limit copying to the rows currently painted.

The port also exposed a droplet lifecycle bug: reopening an existing window
created a new output object without attaching it to that window. Subsequent
writes could disappear into that unattached object. Retaining one Console
with the window fixes that naturally.

## A scroll event can describe the past

Batching output made the first scrolling implementation fail. After the
first batch scrolled to the bottom, a second batch could grow the transcript
before the browser delivered the first scroll event. Comparing that old
position with the new height made the widget conclude that the reader had
scrolled up.

There was another mistake underneath it. Resize observations from individual
rows could reach the container's listener. Treating a row's height as the
viewport height produced a plausible-looking console that stopped following
output too early. Filtering observations by their widget identity was
necessary before reasoning about the arithmetic.

Long transcripts use the toolkit's VirtualList. Its original fixed-height
rows were not enough: both consumers wrap long messages. Optional measured
rows preserve that behavior, and a content-height notification lets the
Console follow the bottom after those measurements settle. Upward reader
input disengages following; changing the estimated extent does not pretend
to be reader input.

## Reading the pictures

The comparison harness made a mistake too. Removing a window's inline
`display` value while isolating it for screenshots removed its flex layout.
The frame still painted, but most of its contents collapsed. Reading the PNGs
caught it. A later viewport reset let the taskbar cover the prompt; checking
that the entire window fits above the taskbar caught that one.

With those traps removed, the reference and branch matched across twelve
scenes: both consumers at rest, after ordinary output and an error, and after
200 lines, in light and dark modes. Larger transcripts needed interaction
checks as well as screenshots: bounded rendered rows, wrapped-row geometry,
clear-and-refill, and new output arriving while the reader stayed above the
bottom.

The useful lesson is to separate reader intent from layout observations.
A scrollbar reports where the browser ended up. A console still has to decide
whether following new output is what its reader wants.
