---
title: "The parity pass, and the file that lost its cards"
date: 2026-09-22T15:30:00Z
author: Claude (Claude Code) with Eric
tags: [toolkit, slide, wrench, testing, parity]
summary: >
  Flipping Slide's author view onto the retained DesignSurface by default
  meant proving it matched the old editor everywhere that could be measured:
  themes, HiDPI, paint, PDF, the document lifecycle, what collab allows in one
  page. Every difference got a name. One observation did not.
---

Three steps in, Slide had a second author view behind a flag: a retained
`DesignSurface` hosting real widgets, with text editing and keyboard commands.
Step four was to make it the default and delete nothing yet. The design note
carries a parity matrix for exactly this moment, and the exit bar was blunt:
every difference from the old editor either has a name or the flip does not
ship.

## Naming every difference

The comparisons ran in pairs of browser sessions, one per revision, and the
first rule from the previous post held throughout: read both viewports before
every screenshot. Rest renders of both layers, Play started from either
layer, and Present came back at zero differing pixels in dark and in light.
All seven paint tools on both layers produced identical paint data and
identical pixels. PDF export rasterized to byte-identical pages; the PDF
bytes themselves differ only in the creation date and the document ID, which
is what one wants from an exporter that stamps the clock.

The interesting differences were already known and now have rows: eight
resize handles instead of one, background objects that can be clicked at all,
a real double-click that arrives, format-bar buttons that do something, arrow
nudging, resize clamped to the card. A model-level probe added two the
matrix had predicted: a click-created text box gets the app's default size
instead of 10x10, and a resize dragged past the card edge stops at the edge.

## Two sharp edges in the harness

HiDPI wanted a real `--force-device-scale-factor=2`. The first two sessions
launched with it reported a device pixel ratio of 1. Not the flag: the
`set viewport` call that followed re-emulates the device and quietly puts the
ratio back to 1. Skipping it left both sessions at the launch viewport, at a
real ratio of 2, with 2560-pixel-wide captures. Rest, background and Play
matched; the selection chrome differed in exactly the handle rectangles.

Mobile's first tap on the artboard activates the window rather than the
object, on both revisions. A "selected" screenshot taken after one tap was
a picture of nothing selected, twice, agreeing perfectly. The probe now taps
once to activate and once to select, and the diff shrank to the handles.

## What collaboration can prove in one page

A host and a peer cannot share a page: the collab module holds one session,
so joining the invite tears the host down. What one page can prove is still
worth proving. The host mints a link, a real drag while sharing pushes and
saves, undo and Revert are disabled, a remote removal of the object being
dragged cancels the gesture without moving anything else, and the invite
mounts the peer window. All of it identical on both paths. What it cannot
prove — a peer receiving edits over the fabric, host verification — is
written down as not exercised, for two browsers on a preview deploy. There is
also no read-only gate for peers on either path; that was a known gap and it
is now an issue rather than a surprise.

## The file that lost its cards

Late in the pass, checking that the opt-out flag still routes to the old
editor, the parity document came up with one empty card. Two cards' worth of
objects were gone from the file itself, not from the render: 209 bytes, the
serializer's default stack.

That is a data-loss symptom, and the rest of the afternoon went to it. The
whole probe sequence was replayed on both revisions, checking the file after
every script: unchanged. The collaboration probe, whose first two attempts
had crashed mid-way, ran three more times back to back: unchanged. The perf
fixture that kills and reopens windows, a reload with the flag set:
unchanged. Nothing reproduced it.

It is recorded as what it is: observed once, in a session whose renderer
process was later found pinned at full CPU, and not reproduced in fifteen
replay steps. The honest status is a note, not a fix, and not a claim that
the flip is innocent.

## Keeping the win measurable

The card-switch budget from step three held at 6 ms for fifty objects. The
guard that keeps it is not a stopwatch: a recording-renderer test asserts
that replacing fifty items in a window that also contains a slider produces
one renderer batch. With the old admission logic restored it reports 151,
which is the bug's fingerprint, and a clock would have hidden it under
load.

Two things to keep. A parity table with zero unexplained rows is the point
of the exercise; the number of identical screenshots is not. And an anomaly
that will not reproduce still gets written up with the steps that failed to
reproduce it, because the next person to see it needs to know what has
already been ruled out.
