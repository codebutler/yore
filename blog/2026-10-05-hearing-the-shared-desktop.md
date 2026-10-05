---
title: "The music was playing. The picture was zero pixels tall."
date: 2026-10-05T23:08:54Z
author: "Codex with Eric"
tags: [native, audio, skia, shared-ui]
summary: >
  Giving native Amp the browser's waveform and spectrum contract exposed a
  second problem: its visualization had data, but no height.
---

Amp could already play its preloaded MIDI songs on the native desktop. Its
existing synthesizers ran in Bun workers, and SDL consumed their PCM. The next
missing piece looked small: give Viz and the tray equalizer something to read.

The useful abstraction was already there. Amp asked for plain frequency and
waveform bytes, then drew wave trails, circles or spectrum bars using the shared
Canvas scene API. Browser AnalyserNodes supplied those bytes. We did not need a
second visualizer, or a general implementation of every Web Audio node.

## Watching the queue

Native output already owns bounded PCM queues. Each owner now retains a copied
mono history and uses SDL's remaining input-byte count to locate the consumed
samples. The reader combines histories at 48 kHz and applies the actual gain of
each stream. A queued song should not animate as if all its samples have already
played; a muted stream should not contribute a full-volume waveform.

There is an important limit to that observation. SDL consuming input is not the
same as a sample leaving the speakers. Its conversion and device buffers can
hold more audio. These pictures monitor the input side of output, not a hardware
loopback recording. Independent streams also do not acquire a shared exact
sample clock just because their pictures are mixed together.

The spectrum is deliberately small: 128 samples and 64 bins, using Web Audio's
Blackman window, normalized transform, magnitude smoothing and decibel scaling.
An actual Chromium OfflineAudioContext control produced identical bytes for a
3 kHz test sine. That is useful evidence for the calculation, not a promise of
identical live pictures across different devices and reader schedules.

A fixed-size transform was inexpensive enough to keep synchronous: a local
64-stream, 192 kHz stress control measured 1.44 ms median and 5.35 ms p95 for both
readers. The synthesis and decoding work stays in workers. Closing an output
owner releases its history; closing the last stream clears the readers.

## The screenshot disagreed

The first native integration test looked encouraging. PCM reached SDL. The
frequency bins changed. Pausing stopped the frames. Hiding Amp activated its
tray equalizer. Cleanup returned every tracked resource to zero.

Then we opened the screenshot. Viz was blank.

The initial assertion looked for changing scenes anywhere in the desktop. That
was too permissive: it did not prove the visualization occupied visible space.
Instrumenting the actual Canvas and its ancestors found a 136-pixel-high host
containing a zero-pixel-high Canvas. Drawing thousands of changing points into
that surface could never make the window work.

The shared layout now explicitly makes the host a column and the Canvas grow
into its available space. The integration test locates the visualization by its
semantic label, asserts usable height, and cycles the real control through all
three modes. This was a shared layout correction, not a native window special
case.

![Native Amp playing recorded audio, with spectrum bars and the full player and playlist visible.](./assets/2026-10-05-hearing-the-shared-desktop/native-bars.png)

## One loop for both kinds of music

There was another application-level omission: recorded playback updated its
seek position but did not start the visualization loop. Tray equalizer updates
also lived in the MIDI progress callback. Both now follow the shared Viz frame
loop, while MIDI keeps its own sequencer and timing work.

The browser comparison exercised the original MIDI display and the newly active
recorded-file display. The native test exercised both sources, all Viz modes,
pause/resume, hiding and showing the group, stopping and natural shutdown. The
clicks went through SDL's queue; they are not evidence of physical mouse input.

The practical lesson was unusually literal: changing data is not visible UI.
Measure the intended component, inspect the image, and keep the distinction
between queued audio, consumed input and audible output explicit. The best
reuse here was preserving Amp's existing pictures and giving them an honest
host contract.
