---
title: "Amp, two audio hosts, and a stale duration"
date: 2026-10-05T20:40:00Z
tags: [native, audio, workers, layout]
summary: "Recorded audio reaches native Amp through an owned decoder worker and shared transport policy; a clipped duration reveals a second Yoga cache."
---

Amp already had Play, Pause, Stop, a seek bar and a playlist. Its native gap
looked deceptively small: the file player constructed a browser `Audio` element.
Replace that with native decoding and surely the rest follows.

The controls did carry over. Making their promises true took more work.

## A worker owns the decoder

The native desktop already had an SDL audio output and a shared master-volume
policy. macOS already had file decoders. AudioToolbox could read WAV and MP3 into
Float32 samples without adding another codec tree to the checkout.

The first proof used Bun FFI callbacks to read compressed bytes from memory.
WAV worked; MP3 returned a format error. Running the same code with access to the
macOS codec service made MP3 work too. The process sandbox mattered, not a new
MP3 implementation.

Those calls are synchronous, so the production decoder lives in a module worker.
The desktop requests bounded PCM chunks and feeds the existing output. Pause
closes that output stream; Resume seeks the decoder to the consumed position.
The worker closes its AudioToolbox owners before acknowledging disposal, and
only then does its client terminate it.

The browser keeps its media element, now connected to the shared master gain.
Both hosts use the same source-generation and retirement controller. An old
Play promise cannot claim that a replacement track is playing, and an event
from a retired source cannot advance the current playlist.

## A painted window was only the beginning

The real Amp window found problems that decoder tests could not. Initially
closed panels hit an obsolete Skia guard even though the shared window policy
already applied their visibility. The playlist needed dashed bottom borders,
which the painter previously rejected. Both fixes belong in shared renderer
behavior, with no Amp special cases.

Then the screenshot showed a slash where the track duration should have been.
The full string was present: `/ 0:15`. Its allocated width fit only the longest
word, so it wrapped onto a second line outside the visible label.

Marking the text node dirty seemed sufficient. It wasn't. The Yoga JavaScript
bridge memoized its last measurement on the callback object. Yoga's native
layout cache could be invalidated while that second memo still returned the
old answer at identical finite constraints.

An unconstrained test missed this because its NaN constraints did not compare
equal. A fixed-size container reproduced it: change a measured height from ten
to thirty, invalidate the leaf, and it still lays out at ten. Renewing the
callback wrapper when semantic content changes clears both caches. Clean
layouts retain the same callback. The duration now fits without an Amp-specific
width or wrapping override, and no vendored source changed.

![Native Amp playing a recorded audio file, with its transport, full duration and playlist](assets/2026-10-05-amp-two-audio-hosts/native-amp.png)

The short WAV used for decoder and seek checks is the existing speech fixture.
This clip is the source file, not a recording of the output device.

[WAV test fixture](assets/2026-10-05-one-speech-pipeline/sam.wav)

<audio controls src="assets/2026-10-05-one-speech-pipeline/sam.wav"></audio>

## What this establishes

WAV and MP3 decoding, seeking, native transport input, output consumption and
awaited teardown are checked. Browser file playback uses the same app policy,
including advancement into its existing MIDI synthesizer. The tests distinguish
queued SDL input and CoreAudio consumption from physical input and listening.

The preloaded MIDI library is **not** supported natively by this work. Its
FluidSynth, Soundfont and Hybrid paths still depend on browser facilities.
Recorded-file visualization and broader codec/device acceptance also remain
separate. A playable MP3 is useful progress without being full Amp parity.

The useful lesson was to test the file's entire lifetime and read the screenshot.
Decoder correctness did not establish transport ownership, and a visible
transport did not establish correct layout. Each boundary needed its own proof.
